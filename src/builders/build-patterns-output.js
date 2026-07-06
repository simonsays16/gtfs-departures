import path from 'node:path';

import { ensureDir, writeJson } from '../utils/fs-helpers.js';
import { buildShardNames } from '../utils/safe-name.js';
import { compareGtfsTimeAsc } from '../utils/gtfs-time.js';

// Curated resource #2 — one shard per pattern: its ordered stop sequence and
// every trip's full stop_times (the complete timetable for that variant).
//
// Memory-bounded: derivePatterns re-partitioned stop_times by pattern_id, so
// this builder loads one pattern-hash bucket at a time; a bucket holds a
// bounded slice of the feed no matter how big stop_times is. All rows of a
// given pattern always share one bucket, so each pattern is assembled whole.

/**
 * @param {object} params
 * @param {object} params.model derivePatterns result (catalog, patternBuckets, …)
 * @param {string} params.outputDir
 * @returns {Promise<{ shardCount: number }>}
 */
export async function buildPatternsOutput({ model, outputDir }) {
  await ensureDir(path.join(outputDir, 'patterns'));

  const patternIds = [...model.catalog.keys()].sort();
  const shardNames = buildShardNames(patternIds, 'patterns');

  const index = {};
  let shardCount = 0;

  const { patternBuckets } = model;
  for (let b = 0; b < patternBuckets.count; b++) {
    // pattern_id -> trip_id -> rows
    const byPattern = new Map();
    for await (const [patternId, tripId, seq, stopId, arr, dep] of patternBuckets.read(b)) {
      let trips = byPattern.get(patternId);
      if (!trips) {
        trips = new Map();
        byPattern.set(patternId, trips);
      }
      let rows = trips.get(tripId);
      if (!rows) {
        rows = [];
        trips.set(tripId, rows);
      }
      rows.push({ seq, stopId, arr, dep });
    }

    for (const [patternId, trips] of byPattern) {
      const meta = model.catalog.get(patternId);
      if (!meta) continue;
      for (const rows of trips.values()) rows.sort((a, c) => a.seq - c.seq);

      const record = buildPatternRecord(meta, trips, model);
      const file = shardNames.get(patternId);
      await writeJson(path.join(outputDir, file), record);
      shardCount++;

      index[patternId] = {
        pattern_id: record.pattern_id,
        route_id: record.route_id,
        route_short_name: record.route_short_name,
        direction_id: record.direction_id,
        headsigns: record.headsigns,
        representative_shape_id: record.representative_shape_id,
        num_stops: record.stop_sequence.length,
        num_trips: record.trips.length,
        file,
      };
    }
    byPattern.clear();
  }

  const sortedIndex = Object.fromEntries(
    Object.entries(index).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  await writeJson(path.join(outputDir, 'patterns', 'index.json'), sortedIndex);
  return { shardCount };
}

function buildPatternRecord(meta, trips, model) {
  // Order trips by first departure, then trip_id — a readable, deterministic
  // timetable order.
  const tripIdsSorted = [...trips.keys()].sort((a, b) => {
    const byTime = compareGtfsTimeAsc(firstDeparture(trips.get(a)), firstDeparture(trips.get(b)));
    return byTime !== 0 ? byTime : a < b ? -1 : a > b ? 1 : 0;
  });

  return {
    pattern_id: meta.pattern_id,
    route_id: meta.route_id,
    route_short_name: meta.route_short_name,
    route_long_name: meta.route_long_name,
    direction_id: meta.direction_id,
    headsigns: [...meta.headsigns].sort(),
    representative_shape_id: meta.representative_shape_id,
    stop_sequence: meta.repStops.map((s) => ({
      stop_id: s.stop_id,
      stop_name: model.stopNames.get(s.stop_id) ?? null,
      stop_sequence: s.stop_sequence,
    })),
    trips: tripIdsSorted.map((tripId) => {
      const trip = model.tripsById.get(tripId);
      const rows = trips.get(tripId) ?? [];
      return {
        trip_id: tripId,
        service_id: trip?.service_id ?? null,
        shape_id: trip?.shape_id ?? null,
        trip_headsign: trip?.trip_headsign ?? null,
        stop_times: rows.map((r) => ({
          stop_id: r.stopId,
          arrival_time: r.arr,
          departure_time: r.dep,
          stop_sequence: r.seq,
        })),
      };
    }),
  };
}

function firstDeparture(rows) {
  if (!rows || rows.length === 0) return null;
  return rows[0].dep ?? rows[0].arr ?? null;
}
