import { readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';

import { csvRecords } from '../utils/csv.js';
import { ensureDir, writeJsonArrayStream } from '../utils/fs-helpers.js';

// Optional raw mirror — only the tables named via --include are emitted, as a
// faithful 1:1 JSON mirror of the source CSV (verbatim columns, values as
// strings). This is off by default: a departures frontend doesn't need it, and
// on a national feed the raw stop_times alone is gigabytes. It exists for
// completeness/debugging when explicitly requested.
//
// Read and write are streamed (a row at a time), so even a huge table never
// builds a giant in-memory string.

// GTFS-Fares v1 + v2 table base names the `fares` alias expands to (those the
// feed actually contains).
const FARE_TABLES = [
  'fare_attributes',
  'fare_rules',
  'fare_media',
  'fare_products',
  'fare_leg_rules',
  'fare_leg_join_rules',
  'fare_transfer_rules',
  'rider_categories',
  'timeframes',
  'areas',
  'networks',
  'route_networks',
  'stop_areas',
];

/**
 * @param {string} feedDir directory of unzipped GTFS .txt files
 * @param {string} rawDir output directory for the raw/ mirror
 * @param {string[]} include table names requested via --include (may contain the `fares` alias)
 * @param {string[]} warnings collected warnings (mutated)
 * @param {(message: string) => void} [onProgress]
 * @returns {Promise<string[]>} the table names actually emitted, sorted
 */
export async function buildRawJson(feedDir, rawDir, include, warnings, onProgress = () => {}) {
  const present = new Set(
    (await readdir(feedDir, { withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.txt'))
      .map((e) => e.name.slice(0, -'.txt'.length)),
  );

  // Resolve the requested list (expanding the `fares` alias) into concrete,
  // present table names; warn about anything requested that the feed lacks.
  const requested = new Set();
  for (const raw of include) {
    const name = raw.trim();
    if (name === '') continue;
    if (name === 'fares') {
      const fareTablesHere = FARE_TABLES.filter((t) => present.has(t));
      if (fareTablesHere.length === 0) {
        warnings.push("--include fares: the feed contains no fare tables; nothing emitted for 'fares'.");
      }
      for (const t of fareTablesHere) requested.add(t);
    } else if (present.has(name)) {
      requested.add(name);
    } else {
      warnings.push(`--include ${name}: table not found in feed; skipped.`);
    }
  }

  const tables = [...requested].sort();
  if (tables.length === 0) return [];

  await ensureDir(rawDir);
  for (const table of tables) {
    onProgress(`  mirroring ${table}.txt -> raw/${table}.json`);
    const readable = createReadStream(path.join(feedDir, `${table}.txt`), { encoding: 'utf8' });
    await writeJsonArrayStream(path.join(rawDir, `${table}.json`), csvRecords(readable));
  }

  return tables;
}
