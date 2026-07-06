import path from 'node:path';

import { createBuckets } from '../utils/buckets.js';
import { padGtfsTime } from '../utils/gtfs-time.js';

// The single streaming pass over stop_times — the feed's dominant table.
// Each row is appended to two disk partitions and immediately forgotten:
//
//   tripBuckets  (key trip_id)  -> pattern derivation + pattern shards
//   stopBuckets  (key stop_id)  -> per-stop departure boards
//
// Nothing row-shaped survives this pass in memory; only the set of served
// stop_ids (needed to pre-compute shard filenames) and a row count.

export const STOP_TIME_BUCKETS = 64;

/**
 * @param {object} feed openFeed() handle
 * @param {string} workDir temp dir for the bucket files
 * @param {(m: string) => void} onProgress
 * @returns {Promise<{ tripBuckets, stopBuckets, servedStopIds: Set<string>, rowCount: number }>}
 */
export async function partitionStopTimes(feed, workDir, onProgress = () => {}) {
  const tripBuckets = await createBuckets(path.join(workDir, 'by-trip'), STOP_TIME_BUCKETS);
  const stopBuckets = await createBuckets(path.join(workDir, 'by-stop'), STOP_TIME_BUCKETS);

  const servedStopIds = new Set();
  let rowCount = 0;

  for await (const row of feed.rows('stop_times')) {
    const tripId = row.trip_id;
    const stopId = row.stop_id;
    if (tripId == null || stopId == null) continue; // malformed row — skip, never crash

    const seq = Number(row.stop_sequence);
    const arr = padGtfsTime(row.arrival_time);
    const dep = padGtfsTime(row.departure_time);

    const p1 = tripBuckets.add(tripId, [tripId, seq, stopId, arr, dep]);
    if (p1) await p1;
    if (dep != null || arr != null) {
      const p2 = stopBuckets.add(stopId, [stopId, tripId, seq, arr, dep]);
      if (p2) await p2;
      servedStopIds.add(stopId);
    }

    rowCount++;
    if (rowCount % 1_000_000 === 0) {
      onProgress(`streamed ${(rowCount / 1_000_000).toFixed(0)}M stop_times rows …`);
    }
  }

  await tripBuckets.close();
  await stopBuckets.close();
  return { tripBuckets, stopBuckets, servedStopIds, rowCount };
}
