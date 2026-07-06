import { readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';

import { csvRecords } from '../utils/csv.js';

// Table access over an unzipped GTFS directory. This replaces node-gtfs +
// better-sqlite3 (a native module needing a C++ toolchain) with the two file
// primitives the pipeline actually needs:
//
//   rows(table)      — async generator, one row object at a time, streamed.
//                      For the huge tables (stop_times, shapes): the caller
//                      never holds more than one row.
//   loadTable(table) — the whole table as an array, for the small ones
//                      (agency, routes, stops, trips, calendar, …).
//
// CSV values arrive as strings; '' (empty field) is normalized to null so
// consumers can treat missing and empty alike, matching what SQLite gave us.

export async function openFeed(feedDir) {
  const files = await readdir(feedDir);
  const tables = new Map(); // 'stops' -> 'stops.txt' (exact on-disk name)
  for (const f of files) {
    if (f.toLowerCase().endsWith('.txt')) tables.set(f.slice(0, -4).toLowerCase(), f);
  }

  const filePath = (table) => {
    const name = tables.get(table.toLowerCase());
    return name ? path.join(feedDir, name) : null;
  };

  return {
    feedDir,

    has(table) {
      return tables.has(table.toLowerCase());
    },

    /** Stream a table's rows. Yields nothing if the table is absent. */
    async *rows(table) {
      const p = filePath(table);
      if (!p) return;
      const stream = createReadStream(p, { encoding: 'utf8', highWaterMark: 512 * 1024 });
      for await (const record of csvRecords(stream)) {
        for (const k of Object.keys(record)) if (record[k] === '') record[k] = null;
        yield record;
      }
    },

    /** Load a whole (small) table. Returns [] if absent. */
    async loadTable(table) {
      const out = [];
      for await (const row of this.rows(table)) out.push(row);
      return out;
    },
  };
}
