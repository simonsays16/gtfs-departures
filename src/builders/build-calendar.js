// calendar.json — the resolved service calendar, keyed by service_id.
//
// Merging calendar.txt (weekly pattern) with calendar_dates.txt (per-date
// exceptions) is the single most error-prone part of GTFS, so we resolve it
// here once. The curated views reference service_id; this file is how a
// consumer learns which days each service actually runs.
//
// Edge case handled: some feeds (common in Europe) ship no calendar.txt at all
// and define every service purely through calendar_dates.txt. For those the
// weekly flags are simply absent — we still emit service_id + added/removed and
// record a warning, instead of crashing.

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/**
 * @param {object} feed openFeed() handle
 * @param {string[]} warnings collected human-readable warnings (mutated)
 * @returns {Promise<Record<string, object>>}
 */
export async function buildCalendar(feed, warnings) {
  const calendars = await feed.loadTable('calendar');
  const exceptions = await feed.loadTable('calendar_dates');
  exceptions.sort((a, b) => String(a.date).localeCompare(String(b.date)));

  // Group exceptions by service_id. exception_type 1 = added, 2 = removed.
  const added = new Map();
  const removed = new Map();
  for (const ex of exceptions) {
    if (ex.service_id == null || ex.date == null) continue;
    const bucket = Number(ex.exception_type) === 2 ? removed : added;
    let list = bucket.get(ex.service_id);
    if (!list) {
      list = [];
      bucket.set(ex.service_id, list);
    }
    list.push(String(ex.date));
  }

  const result = {};

  for (const cal of calendars) {
    if (cal.service_id == null) continue;
    const entry = { service_id: cal.service_id };
    for (const d of DAYS) entry[d] = Number(cal[d] ?? 0);
    entry.start_date = cal.start_date != null ? String(cal.start_date) : null;
    entry.end_date = cal.end_date != null ? String(cal.end_date) : null;
    entry.added_dates = added.get(cal.service_id) ?? [];
    entry.removed_dates = removed.get(cal.service_id) ?? [];
    result[cal.service_id] = entry;
  }

  // Services defined only in calendar_dates.txt (no weekly row).
  let datesOnly = 0;
  for (const serviceId of new Set([...added.keys(), ...removed.keys()])) {
    if (result[serviceId]) continue;
    datesOnly++;
    result[serviceId] = {
      service_id: serviceId,
      added_dates: added.get(serviceId) ?? [],
      removed_dates: removed.get(serviceId) ?? [],
    };
  }

  if (calendars.length === 0 && datesOnly > 0) {
    warnings.push(
      'Feed has no calendar.txt; service days are defined only by calendar_dates.txt (weekly flags omitted).',
    );
  }

  // Deterministic key order.
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
