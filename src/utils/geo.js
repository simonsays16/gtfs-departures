// Small geometry helpers. GTFS stores stop_lon / stop_lat (and shape points)
// as separate numbers; GeoJSON wants [longitude, latitude] in that order
// (RFC 7946 §3.1.1). Getting this order wrong silently puts everything in the
// ocean off west Africa, so the swap lives in one place.

/**
 * Build a GeoJSON position from GTFS-style separate lon/lat numbers.
 * @returns {[number, number]} [lon, lat]
 */
export function toLonLat(lon, lat) {
  return [Number(lon), Number(lat)];
}

/**
 * Compute a bounding box from an iterable of [lon, lat] positions.
 * @param {Array<[number, number]>} positions
 * @returns {[number, number, number, number] | null} [minLon, minLat, maxLon, maxLat], or null if empty
 */
export function bboxFromPositions(positions) {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  let seen = false;

  for (const [lon, lat] of positions) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    seen = true;
    if (lon < minLon) minLon = lon;
    if (lat < minLat) minLat = lat;
    if (lon > maxLon) maxLon = lon;
    if (lat > maxLat) maxLat = lat;
  }

  return seen ? [minLon, minLat, maxLon, maxLat] : null;
}

/**
 * Great-circle distance in metres between two [lon, lat] positions (haversine).
 * At city scale the spherical
 * approximation is far more than accurate enough.
 * @param {[number, number]} a [lon, lat]
 * @param {[number, number]} b [lon, lat]
 * @returns {number} distance in metres
 */
export function haversineMetres(a, b) {
  const R = 6371000; // mean Earth radius, metres
  const toRad = (d) => (d * Math.PI) / 180;
  const [lon1, lat1] = a;
  const [lon2, lat2] = b;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}
