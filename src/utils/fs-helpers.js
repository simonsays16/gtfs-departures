import { mkdir, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';

// Filesystem helpers shared by the builders. Everything is pretty-printed with a
// 2-space indent and a trailing newline so the bundle stays diff-able in git.
//
// Two kinds of writer:
//   - writeJson: builds the whole string in memory. Fine for bounded files
//     (manifest, routes, calendar, indexes, per-shard files).
//   - the *Stream writers: serialize one item at a time straight to disk, never
//     holding the whole string. Required for outputs whose size scales with the
//     feed (raw tables, monolithic departures/patterns, geojson) — a national
//     feed can otherwise exceed V8's ~536M-char string limit ("Invalid string
//     length"). The streamed output is byte-for-byte identical to what
//     JSON.stringify(value, null, 2) + "\n" would have produced.

/**
 * Create a directory (and parents) if it does not already exist.
 * @param {string} dir
 */
export async function ensureDir(dir) {
  await mkdir(dir, { recursive: true });
}

/**
 * Write a value as pretty-printed UTF-8 JSON (2-space indent, trailing newline).
 * @param {string} filePath
 * @param {unknown} value
 */
export async function writeJson(filePath, value) {
  const text = JSON.stringify(value, null, 2) + '\n';
  await writeFile(filePath, text, 'utf8');
}

/**
 * Stream a JSON object `{ "key": value, … }`, serializing each value separately.
 * @param {string} filePath
 * @param {Iterable<[string, unknown]>} entries [key, value] pairs
 */
export async function writeJsonObjectStream(filePath, entries) {
  const stream = createWriteStream(filePath, 'utf8');
  await write(stream, '{');
  let first = true;
  for (const [key, value] of entries) {
    await write(stream, `${first ? '\n' : ',\n'}  ${JSON.stringify(key)}: ${reindent(value, 2)}`);
    first = false;
  }
  await write(stream, first ? '}\n' : '\n}\n');
  await end(stream);
}

/**
 * Stream a JSON array `[ item, … ]`, serializing each item separately. Accepts
 * sync or async iterables (the raw mirror feeds an async CSV generator here).
 * @param {string} filePath
 * @param {Iterable<unknown> | AsyncIterable<unknown>} items
 */
export async function writeJsonArrayStream(filePath, items) {
  const stream = createWriteStream(filePath, 'utf8');
  await write(stream, '[');
  let first = true;
  for await (const item of items) {
    await write(stream, `${first ? '\n' : ',\n'}  ${reindent(item, 2)}`);
    first = false;
  }
  await write(stream, first ? ']\n' : '\n]\n');
  await end(stream);
}

/**
 * Stream a GeoJSON FeatureCollection, serializing each feature separately.
 * @param {string} filePath
 * @param {Iterable<unknown>} features
 */
export async function writeFeatureCollectionStream(filePath, features) {
  const stream = createWriteStream(filePath, 'utf8');
  await write(stream, '{\n  "type": "FeatureCollection",\n  "features": [');
  let first = true;
  for (const feature of features) {
    await write(stream, `${first ? '\n' : ',\n'}    ${reindent(feature, 4)}`);
    first = false;
  }
  await write(stream, first ? ']\n}\n' : '\n  ]\n}\n');
  await end(stream);
}

// Serialize a value at 2-space indent, then shift every line after the first by
// `baseSpaces` so it nests correctly under its key / array position.
function reindent(value, baseSpaces) {
  const pad = ' '.repeat(baseSpaces);
  return JSON.stringify(value, null, 2).split('\n').join('\n' + pad);
}

async function write(stream, chunk) {
  if (!stream.write(chunk)) await once(stream, 'drain'); // respect backpressure
}

async function end(stream) {
  stream.end();
  await once(stream, 'finish');
}
