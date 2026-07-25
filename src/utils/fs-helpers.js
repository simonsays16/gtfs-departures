import { mkdir, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';

// Filesystem helpers shared by the builders.
//
// Formatting is a build-wide switch, set once by buildBundle():
//   - pretty (default): 2-space indent and a trailing newline, so the bundle
//     stays diff-able in git and readable in a browser's raw view.
//   - minified (--minify): every byte of optional whitespace removed. Parsed
//     values are identical in both modes — only whitespace differs.
//
// Two kinds of writer:
//   - writeJson: builds the whole string in memory. Fine for bounded files
//     (manifest, routes, calendar, indexes, per-shard files).
//   - the *Stream writers: serialize one item at a time straight to disk, never
//     holding the whole string. Required for outputs whose size scales with the
//     feed (raw tables, monolithic departures/patterns, geojson) — a national
//     feed can otherwise exceed V8's ~536M-char string limit ("Invalid string
//     length"). The streamed output is byte-for-byte identical to what
//     JSON.stringify(value, replacer) + newline would have produced.

// Module-level because every builder writes through these helpers and threading
// a format option through each signature would be noise. One build per process
// (the CLI); concurrent buildBundle() calls in the same process would share it.
let MINIFY = false;

/**
 * Set the JSON output format for subsequent writes.
 * @param {boolean} enabled true = minified, false = pretty (default)
 */
export function setJsonMinify(enabled) {
  MINIFY = Boolean(enabled);
}

/** @returns {boolean} whether writes are currently minified */
export function isJsonMinified() {
  return MINIFY;
}

/**
 * Create a directory (and parents) if it does not already exist.
 * @param {string} dir
 */
export async function ensureDir(dir) {
  await mkdir(dir, { recursive: true });
}

/**
 * Write a value as UTF-8 JSON in the current format.
 * @param {string} filePath
 * @param {unknown} value
 */
export async function writeJson(filePath, value) {
  const text = MINIFY ? JSON.stringify(value) : JSON.stringify(value, null, 2) + '\n';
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
    const key_ = JSON.stringify(key);
    await write(
      stream,
      MINIFY
        ? `${first ? '' : ','}${key_}:${JSON.stringify(value)}`
        : `${first ? '\n' : ',\n'}  ${key_}: ${reindent(value, 2)}`,
    );
    first = false;
  }
  await write(stream, MINIFY ? '}' : first ? '}\n' : '\n}\n');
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
    await write(
      stream,
      MINIFY
        ? `${first ? '' : ','}${JSON.stringify(item)}`
        : `${first ? '\n' : ',\n'}  ${reindent(item, 2)}`,
    );
    first = false;
  }
  await write(stream, MINIFY ? ']' : first ? ']\n' : '\n]\n');
  await end(stream);
}

/**
 * Stream a GeoJSON FeatureCollection, serializing each feature separately.
 * @param {string} filePath
 * @param {Iterable<unknown>} features
 */
export async function writeFeatureCollectionStream(filePath, features) {
  const stream = createWriteStream(filePath, 'utf8');
  await write(
    stream,
    MINIFY ? '{"type":"FeatureCollection","features":[' : '{\n  "type": "FeatureCollection",\n  "features": [',
  );
  let first = true;
  for (const feature of features) {
    await write(
      stream,
      MINIFY
        ? `${first ? '' : ','}${JSON.stringify(feature)}`
        : `${first ? '\n' : ',\n'}    ${reindent(feature, 4)}`,
    );
    first = false;
  }
  await write(stream, MINIFY ? ']}' : first ? ']\n}\n' : '\n  ]\n}\n');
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
