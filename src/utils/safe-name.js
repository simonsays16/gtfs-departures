import { createHash } from 'node:crypto';

// Safe shard filenames.
//
// A GTFS id (stop_id, shape_id, derived pattern_id) can contain ":", "/",
// spaces, accents — anything. The old approach (encodeURIComponent) was a
// trap: it writes "%3A" INTO the on-disk filename, and when a browser later
// requests "stops/IDFM%3A472782.json", the HTTP server percent-DECODES the
// path and looks for "IDFM:472782.json" — which doesn't exist → 404. Real
// case: Île-de-France Mobilités ids like "IDFM:monomodalStopPlace:47884".
//
// So filenames must contain no '%' and nothing a URL layer, a filesystem or an
// OS will reinterpret. Scheme:
//
//   1. base  = id with every char outside [A-Za-z0-9._-] replaced by '-',
//              runs collapsed, leading dots/hyphens stripped, trailing
//              dots/spaces stripped (Windows), truncated to 64 chars.
//   2. hash  = sha1(original id), first 8 hex chars — appended as "-<hash>"
//              whenever the base lost information (any replacement/truncation),
//              is empty, or is a Windows-reserved device name (CON, NUL, …).
//   3. collision pass — candidate names are compared case-insensitively
//              (macOS/Windows filesystems are case-insensitive); any group
//              that collides gets the hash suffix, which is unique per id.
//
// The result is deterministic for a given id set, readable when ids are tame
// ("RA.json"), and unambiguous when they aren't
// ("IDFM-472782-1f0c73aa.json"). Consumers never rebuild these names — every
// index.json stores the real relative path in its "file" field.

const WINDOWS_RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
]);

const MAX_BASE = 64;

function hash8(id) {
  return createHash('sha1').update(String(id)).digest('hex').slice(0, 8);
}

function sanitizeBase(id) {
  const original = String(id);
  let base = original
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[.\-]+/, '')
    .replace(/[.\- ]+$/, '');
  let lossy = base !== original;
  if (base.length > MAX_BASE) {
    base = base.slice(0, MAX_BASE).replace(/[.\-]+$/, '');
    lossy = true;
  }
  if (base === '') {
    base = 'id';
    lossy = true;
  }
  // "CON.json" is still the CON device on Windows — the stem is what matters.
  if (WINDOWS_RESERVED.has(base.toLowerCase())) lossy = true;
  return { base, lossy };
}

/**
 * Build the id -> relative-path map for one shard directory, collision-free.
 * Deterministic for a given id set regardless of input order.
 *
 * @param {Iterable<string>} ids all ids that will be sharded into `dir`
 * @param {string} dir shard directory, e.g. "stops"
 * @returns {Map<string, string>} id -> "dir/name.json"
 */
export function buildShardNames(ids, dir) {
  const entries = [...new Set([...ids].map(String))].map((id) => {
    const { base, lossy } = sanitizeBase(id);
    return { id, base, name: lossy ? `${base}-${hash8(id)}` : base };
  });

  // Case-insensitive collision pass: force the hash on every member of a
  // colliding group (hashes are unique per id, so this always resolves).
  const groups = new Map();
  for (const e of entries) {
    const key = e.name.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const e of group) e.name = `${e.base}-${hash8(e.id)}`;
  }

  const map = new Map();
  for (const e of entries) map.set(e.id, `${dir}/${e.name}.json`);
  return map;
}
