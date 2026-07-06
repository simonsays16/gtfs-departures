import { createHash } from 'node:crypto';
import path from 'node:path';

import { createBuckets } from '../utils/buckets.js';
import { gtfsTimeToSeconds } from '../utils/gtfs-time.js';
import { STOP_TIME_BUCKETS } from '../gtfs/partition-stop-times.js';

// Pattern derivation — the heart of the schedule model — memory-bounded.
//
// A GTFS route_id is not homogeneous: the same route has short-turns, branches,
// express vs all-stops variants. A *pattern* is one distinct ordered stop
// sequence for a given route_id + direction_id (the granularity OTP /
// Transitland use internally), and the right unit for a timetable.
//
// Scale: a national feed's stop_times can hold tens of millions of rows, so we
// never see them all at once. The partition pass already split them into
// per-trip-hash buckets; here each bucket is processed alone — grouped by
// trip, sorted by stop_sequence, folded into the pattern catalog — and each
// trip's rows are immediately re-appended to a *pattern-keyed* partition, so
// the pattern-shard builder can later load exactly one pattern-hash bucket at
// a time. Peak memory = one bucket, regardless of feed size.
//
// Pattern ids hash the stop sequence itself (route-dir-hash8), so they are
// deterministic and independent of processing order.

const SEQ_SEPARATOR = '>'; // joined between stop_ids before hashing; never valid inside a stop_id

/**
 * @param {object} params
 * @param {object} params.tripBuckets   from partitionStopTimes
 * @param {Map<string, object>} params.tripsById
 * @param {Map<string, object>} params.routesById
 * @param {Set<string>} params.frequencyTripIds trips defined via frequencies.txt
 * @param {string} params.workDir temp dir for the pattern partition
 * @param {(m: string) => void} [params.onProgress]
 * @returns {Promise<{
 *   catalog: Map<string, object>,
 *   patternByTrip: Map<string, string>,
 *   patternIdsByRoute: Map<string, string[]>,
 *   patternIdsByShape: Map<string, string[]>,
 *   tripStartSecByTrip: Map<string, number|null>,
 *   patternBuckets: object,
 *   patternCount: number,
 * }>}
 */
export async function derivePatterns({
  tripBuckets,
  tripsById,
  routesById,
  frequencyTripIds = new Set(),
  workDir,
  onProgress = () => {},
}) {
  const catalog = new Map();
  const patternByTrip = new Map();
  const patternIdsByRoute = new Map();
  const patternIdsByShape = new Map();
  const tripStartSecByTrip = new Map(); // only for frequency-defined trips

  const patternBuckets = await createBuckets(path.join(workDir, 'by-pattern'), STOP_TIME_BUCKETS);

  for (let b = 0; b < tripBuckets.count; b++) {
    // Group this bucket's rows by trip. One bucket ≈ rows/64 — bounded.
    const byTrip = new Map();
    for await (const [tripId, seq, stopId, arr, dep] of tripBuckets.read(b)) {
      let list = byTrip.get(tripId);
      if (!list) {
        list = [];
        byTrip.set(tripId, list);
      }
      list.push({ seq, stopId, arr, dep });
    }

    for (const [tripId, rows] of byTrip) {
      const trip = tripsById.get(tripId);
      if (!trip) continue; // stop_times referencing an unknown trip — skip

      rows.sort((a, c) => a.seq - c.seq);
      const patternId = addTripToCatalog(tripId, trip, rows);

      // First timepoint of a frequency template trip (offset base for expansion).
      if (frequencyTripIds.has(tripId)) {
        const first = rows.find((r) => r.dep != null || r.arr != null);
        tripStartSecByTrip.set(
          tripId,
          first ? gtfsTimeToSeconds(first.dep ?? first.arr) : null,
        );
      }

      // Re-partition by pattern for the shard builder.
      for (const r of rows) {
        const p = patternBuckets.add(patternId, [patternId, tripId, r.seq, r.stopId, r.arr, r.dep]);
        if (p) await p;
      }
    }
    byTrip.clear();
    onProgress(`patterns: processed trip bucket ${b + 1}/${tripBuckets.count} …`);
  }

  await patternBuckets.close();

  // Deterministic id ordering everywhere.
  for (const list of patternIdsByRoute.values()) list.sort();
  for (const list of patternIdsByShape.values()) list.sort();

  return {
    catalog,
    patternByTrip,
    patternIdsByRoute,
    patternIdsByShape,
    tripStartSecByTrip,
    patternBuckets,
    patternCount: catalog.size,
  };

  // ---- helpers (closures over the maps above) ----

  function addTripToCatalog(tripId, trip, rows) {
    const stopIds = rows.map((r) => r.stopId);
    const seqStr = stopIds.join(SEQ_SEPARATOR);
    const dirToken = trip.direction_id == null ? '' : String(trip.direction_id);
    const hash8 = createHash('sha1').update(seqStr).digest('hex').slice(0, 8);
    const patternId = `${trip.route_id}-${dirToken}-${hash8}`;

    const stops = rows.map((r) => ({ stop_id: r.stopId, stop_sequence: r.seq }));

    let entry = catalog.get(patternId);
    if (!entry) {
      const route = routesById.get(trip.route_id);
      entry = {
        pattern_id: patternId,
        route_id: trip.route_id,
        route_short_name: route?.route_short_name ?? null,
        route_long_name: route?.route_long_name ?? null,
        direction_id: trip.direction_id,
        headsigns: new Set(),
        representative_shape_id: trip.shape_id ?? null,
        repStops: stops, // longest trip's [{ stop_id, stop_sequence }]
        repLen: stops.length,
        repTripId: tripId,
        tripIds: [],
      };
      catalog.set(patternId, entry);
      addUnique(patternIdsByRoute, trip.route_id, patternId);
    } else if (
      stops.length > entry.repLen ||
      (stops.length === entry.repLen && tripId < entry.repTripId)
    ) {
      // Representative = longest trip; ties broken by smallest trip_id.
      // Order-independent, so bucket processing order never changes output.
      entry.repStops = stops;
      entry.repLen = stops.length;
      entry.repTripId = tripId;
      entry.representative_shape_id = trip.shape_id ?? null;
    }

    if (trip.trip_headsign != null && trip.trip_headsign !== '') {
      entry.headsigns.add(trip.trip_headsign);
    }
    entry.tripIds.push(tripId);
    patternByTrip.set(tripId, patternId);
    if (trip.shape_id) addUnique(patternIdsByShape, trip.shape_id, patternId);
    return patternId;
  }
}

function addUnique(map, key, value) {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  if (!list.includes(value)) list.push(value);
}
