// GTFS time handling.
//
// The one rule here: do NOT mangle GTFS times. arrival_time / departure_time
// can legally exceed 24:00:00 (e.g. "25:30:00" means 01:30 on the next service
// day, for a trip that started before midnight). Parsing these into Date
// objects or wrapping them at 24h corrupts late-night service, so we keep them
// as the original zero-padded "HH:MM:SS" strings everywhere.
//
// Because the strings are zero-padded and fixed-width, plain lexicographic
// comparison already orders them correctly: "09:05:00" < "23:00:00" < "25:30:00".
// That's the whole reason we can sort departures without any parsing.

/**
 * Comparator for sorting GTFS time strings ascending.
 * Treats missing times as sorting last, so a stop_time with no departure_time
 * never jumps to the top of a board.
 * @param {string | null | undefined} a
 * @param {string | null | undefined} b
 * @returns {number}
 */
export function compareGtfsTimeAsc(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  // Lexicographic compare is correct for zero-padded HH:MM:SS, including >24h.
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Zero-pad a GTFS time to fixed-width "HH:MM:SS". The spec allows "H:MM:SS"
 * ("7:30:00"), which breaks lexicographic sorting ("7:…" > "10:…") and any
 * fixed-width assumption downstream. Idempotent; null-safe; leaves values it
 * can't parse untouched rather than corrupting them.
 * @param {string | null | undefined} t
 * @returns {string | null}
 */
export function padGtfsTime(t) {
  if (t == null) return null;
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(String(t).trim());
  if (!m) return t;
  return `${m[1].padStart(2, '0')}:${m[2]}:${m[3]}`;
}

/**
 * "HH:MM:SS" (possibly >24h) -> seconds since service-day start, or null.
 */
export function gtfsTimeToSeconds(t) {
  if (t == null) return null;
  const m = /^(\d{1,3}):(\d{2}):(\d{2})$/.exec(String(t).trim());
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/**
 * Seconds since service-day start -> zero-padded "HH:MM:SS" (hours may exceed
 * 24, as GTFS allows).
 */
export function secondsToGtfsTime(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
