import { padGtfsTime, gtfsTimeToSeconds } from '../utils/gtfs-time.js';

// frequencies.txt → { windowsByTrip, tripIds }. A frequency-defined trip's
// stop_times are a template; the departures builder expands them per headway.
// Malformed rows are skipped, never fatal.

export async function loadFrequencies(feed, warnings) {
  const windowsByTrip = new Map();
  let skipped = 0;

  for await (const row of feed.rows('frequencies')) {
    const startSec = gtfsTimeToSeconds(padGtfsTime(row.start_time));
    const endSec = gtfsTimeToSeconds(padGtfsTime(row.end_time));
    const headwaySecs = Number(row.headway_secs);
    if (
      row.trip_id == null ||
      startSec == null || endSec == null ||
      !Number.isFinite(headwaySecs) || headwaySecs <= 0 || endSec <= startSec
    ) {
      skipped++;
      continue;
    }
    let list = windowsByTrip.get(row.trip_id);
    if (!list) {
      list = [];
      windowsByTrip.set(row.trip_id, list);
    }
    list.push({ startSec, endSec, headwaySecs, exactTimes: Number(row.exact_times) === 1 ? 1 : 0 });
  }

  if (windowsByTrip.size > 0) {
    warnings.push(
      `frequencies.txt: expanded ${windowsByTrip.size} frequency-defined trip(s) into per-headway departures` +
        (skipped ? ` (${skipped} malformed row(s) skipped)` : '') + '.',
    );
  }
  return { windowsByTrip, tripIds: new Set(windowsByTrip.keys()) };
}
