import path from 'node:path';

import { compareGtfsTimeAsc, gtfsTimeToSeconds, secondsToGtfsTime } from '../utils/gtfs-time.js';
import { bboxFromPositions } from '../utils/geo.js';
import { ensureDir, writeJson } from '../utils/fs-helpers.js';
import { buildShardNames } from '../utils/safe-name.js';

// Curated resource #1 — departures aggregated by stop, always sharded so a
// station page fetches one small file. Each entry links to its pattern (and
// through it, the shape) by id — geometry is never inlined.
//
// Memory-bounded: the partition pass already split stop_times into per-stop-
// hash bucket files; this builder loads ONE bucket at a time, groups it by
// stop, writes those stops' boards, and drops the bucket. Peak memory is one
// bucket regardless of feed size — the exact failure mode that OOM'd national
// feeds before is structurally impossible here.
//
// Robustness carried in the emitted boards:
//  - time = departure_time, falling back to arrival_time (arrival-only
//    timepoints still belong on a board); both were zero-padded at partition
//    time, so "7:30:00"-style unpadded feeds sort correctly.
//  - frequencies.txt trips are expanded into real per-headway departures
//    (flagged frequency_based, with exact_times), instead of showing the
//    template's fictitious times.

/**
 * @param {object} params
 * @param {object} params.stopBuckets from partitionStopTimes
 * @param {Set<string>} params.servedStopIds
 * @param {object} params.model catalog maps from derivePatterns
 * @param {Map<string, object>} params.stopsById rows of stops.txt by stop_id
 * @param {Map<string, string|null>} params.routeShortNames
 * @param {{ windowsByTrip: Map }} params.frequencies
 * @param {string} params.outputDir
 * @returns {Promise<{ shardCount, bbox, index, servedStops }>}
 */
export async function buildDepartures({
  stopBuckets,
  servedStopIds,
  model,
  stopsById,
  routeShortNames,
  frequencies,
  outputDir,
}) {
  const shardNames = buildShardNames(servedStopIds, 'stops');
  await ensureDir(path.join(outputDir, 'stops'));

  const index = {};
  const positions = [];
  const servedStops = [];
  let shardCount = 0;

  for (let b = 0; b < stopBuckets.count; b++) {
    const byStop = new Map();
    for await (const [stopId, tripId, seq, arr, dep] of stopBuckets.read(b)) {
      let list = byStop.get(stopId);
      if (!list) {
        list = [];
        byStop.set(stopId, list);
      }
      list.push({ tripId, seq, time: dep ?? arr });
    }

    for (const [stopId, rows] of byStop) {
      const departures = buildBoard(rows, model, routeShortNames, frequencies);
      const file = shardNames.get(stopId);
      await writeJson(path.join(outputDir, file), departures);
      shardCount++;

      const routeIds = [...new Set(departures.map((d) => d.route_id))].sort();
      const routeShortNamesAtStop = [
        ...new Set(departures.map((d) => d.route_short_name).filter((n) => n != null && n !== '')),
      ].sort();

      const info = stopsById.get(stopId);
      const coordinates =
        info && info.stop_lon != null && info.stop_lat != null
          ? [Number(info.stop_lon), Number(info.stop_lat)]
          : null;
      if (coordinates) positions.push(coordinates);

      index[stopId] = {
        stop_id: stopId,
        stop_name: info?.stop_name ?? null,
        coordinates,
        location_type: info?.location_type != null ? Number(info.location_type) : 0,
        parent_station: info?.parent_station ?? null,
        route_ids: routeIds,
        route_short_names: routeShortNamesAtStop,
        file,
      };
      servedStops.push({
        stop_id: stopId,
        stop_name: info?.stop_name ?? null,
        coordinates,
        location_type: info?.location_type != null ? Number(info.location_type) : 0,
        parent_station: info?.parent_station || null,
      });
    }
    byStop.clear();
  }

  // Deterministic index / servedStops order (bucket order is hash order).
  const sortedIndex = Object.fromEntries(
    Object.entries(index).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  servedStops.sort((a, b) => (a.stop_id < b.stop_id ? -1 : a.stop_id > b.stop_id ? 1 : 0));

  return { shardCount, bbox: bboxFromPositions(positions), index: sortedIndex, servedStops };
}

/** Write stops/index.json. */
export async function writeStopsIndex(outputDir, index) {
  await writeJson(path.join(outputDir, 'stops', 'index.json'), index);
}

// One stop's board from its bucket rows.
function buildBoard(rows, model, routeShortNames, frequencies) {
  const departures = [];

  for (const row of rows) {
    if (row.time == null) continue;
    const trip = model.tripsById.get(row.tripId);
    if (!trip) continue;

    const base = {
      trip_id: row.tripId,
      route_id: trip.route_id,
      route_short_name: routeShortNames.get(trip.route_id) ?? null,
      trip_headsign: trip.trip_headsign ?? null,
      direction_id: trip.direction_id,
      departure_time: row.time,
      stop_sequence: row.seq,
      service_id: trip.service_id,
      pattern_id: model.patternByTrip.get(row.tripId) ?? null,
      shape_id: trip.shape_id ?? null,
    };

    const windows = frequencies?.windowsByTrip.get(row.tripId);
    if (!windows) {
      departures.push(base);
      continue;
    }

    // Frequency expansion. Offset of this stop within the template trip:
    const stopSec = gtfsTimeToSeconds(base.departure_time);
    const startSec = model.tripStartSecByTrip.get(row.tripId);
    if (stopSec == null || startSec == null) {
      departures.push(base); // unparsable template — emit verbatim, never drop
      continue;
    }
    const offset = stopSec - startSec;
    for (const w of windows) {
      // end_time is exclusive per spec: "service ends before end_time".
      for (let t = w.startSec; t < w.endSec; t += w.headwaySecs) {
        departures.push({
          ...base,
          departure_time: secondsToGtfsTime(t + offset),
          frequency_based: true,
          exact_times: w.exactTimes,
        });
      }
    }
  }

  departures.sort(
    (a, b) =>
      compareGtfsTimeAsc(a.departure_time, b.departure_time) ||
      (a.trip_id < b.trip_id ? -1 : a.trip_id > b.trip_id ? 1 : 0),
  );
  return departures;
}
