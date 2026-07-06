import { mkdir, rm } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import readline from 'node:readline';

// Disk-backed hash partitioning — the trick that keeps memory flat on huge
// feeds. A national stop_times.txt can hold tens of millions of rows; loading
// them (into JS objects OR into an in-memory SQLite) is exactly what OOM'd
// before. Instead, one streaming pass appends each row (as a JSON line) to one
// of N bucket files chosen by hash(key). Buckets are then processed ONE AT A
// TIME: each holds ~rows/N, so grouping a bucket in memory is bounded no
// matter how big the feed is. All rows for a given key land in the same
// bucket, so per-key grouping inside a bucket is complete.
//
// Backpressure is respected: when a bucket stream's buffer is full we await
// 'drain', so write buffering never balloons.

const FNV_OFFSET = 0x811c9dc5;

function bucketOf(key, count) {
  // FNV-1a — tiny, deterministic, good spread for id-like strings.
  let h = FNV_OFFSET;
  const s = String(key);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % count;
}

/**
 * Create a bucket set for one partitioning pass.
 * @param {string} dir directory for the bucket files (created)
 * @param {number} count number of buckets
 */
export async function createBuckets(dir, count) {
  await mkdir(dir, { recursive: true });
  const streams = Array.from({ length: count }, (_, i) =>
    createWriteStream(path.join(dir, `${i}.jsonl`), { highWaterMark: 1024 * 1024 }),
  );

  return {
    count,

    /**
     * Append one record (any JSON-serializable array/object) under a key.
     * Hot-path optimization: returns null when the stream buffered happily and
     * a promise ONLY when backpressure requires waiting for 'drain'. Callers do
     * `const p = buckets.add(…); if (p) await p;` — this avoids scheduling
     * millions of no-op microtasks (one per row) on national-scale feeds.
     */
    add(key, record) {
      const s = streams[bucketOf(key, count)];
      if (!s.write(JSON.stringify(record) + '\n')) {
        return once(s, 'drain');
      }
      return null;
    },

    /** Flush and close all bucket files. Call before reading. */
    async close() {
      await Promise.all(
        streams.map(
          (s) =>
            new Promise((resolve, reject) => {
              s.end((err) => (err ? reject(err) : resolve()));
            }),
        ),
      );
    },

    /**
     * Stream one bucket's records back (JSON-parsed, file order).
     * @param {number} i
     * @returns {AsyncGenerator<any>}
     */
    async *read(i) {
      const rl = readline.createInterface({
        input: createReadStream(path.join(dir, `${i}.jsonl`), {
          encoding: 'utf8',
          highWaterMark: 1024 * 1024,
        }),
        crlfDelay: Infinity,
      });
      for await (const line of rl) {
        if (line !== '') yield JSON.parse(line);
      }
    },

    /** Delete the bucket directory. */
    async destroy() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}
