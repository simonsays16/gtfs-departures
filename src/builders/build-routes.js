import { DEFAULT_ROUTE_COLOR, DEFAULT_ROUTE_TEXT_COLOR } from '../config/constants.js';

// routes.json — a normalized array of route metadata.
//
// The one transformation here is filling in missing colors with neutral
// defaults (recording a warning when we do), since a map frontend needs *some*
// color to draw with. Colors stay 6-char hex without '#', matching GTFS.

/**
 * @param {object[]} routesRaw rows of routes.txt (strings/nulls)
 * @param {Map<string, string[]>} patternIdsByRoute route_id -> its pattern ids
 * @param {string[]} warnings collected human-readable warnings (mutated)
 * @returns {object[]}
 */
export function buildRoutes(routesRaw, patternIdsByRoute, warnings) {
  const routes = [...routesRaw].sort((a, b) =>
    a.route_id < b.route_id ? -1 : a.route_id > b.route_id ? 1 : 0,
  );

  let defaultedColor = 0;
  let defaultedTextColor = 0;

  const normalized = routes.map((route) => {
    const route_color = normalizeHex(route.route_color);
    const route_text_color = normalizeHex(route.route_text_color);

    if (!route_color) defaultedColor++;
    if (!route_text_color) defaultedTextColor++;

    return {
      route_id: route.route_id,
      agency_id: route.agency_id ?? null,
      route_short_name: route.route_short_name ?? null,
      route_long_name: route.route_long_name ?? null,
      route_desc: route.route_desc ?? null,
      route_type: route.route_type != null ? Number(route.route_type) : null,
      route_color: route_color ?? DEFAULT_ROUTE_COLOR,
      route_text_color: route_text_color ?? DEFAULT_ROUTE_TEXT_COLOR,
      pattern_ids: patternIdsByRoute.get(route.route_id) ?? [],
    };
  });

  if (defaultedColor > 0) {
    warnings.push(
      `${defaultedColor} route(s) had no route_color; defaulted to ${DEFAULT_ROUTE_COLOR}.`,
    );
  }
  if (defaultedTextColor > 0) {
    warnings.push(
      `${defaultedTextColor} route(s) had no route_text_color; defaulted to ${DEFAULT_ROUTE_TEXT_COLOR}.`,
    );
  }

  return normalized;
}

// Return a clean 6-hex-digit color (no '#'), or null if the value is absent/unusable.
function normalizeHex(value) {
  if (value == null) return null;
  const hex = String(value).trim().replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(hex) ? hex.toUpperCase() : null;
}
