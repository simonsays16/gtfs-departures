import { TOOL_NAME, TOOL_VERSION } from '../config/constants.js';

// manifest.json — the single entry point a frontend loads first. It advertises
// where the resources live (always the index files, never individual shards),
// the source provenance, a global bounding box, top-line counts, which raw
// tables were included, and any warnings raised during the build.

/**
 * @param {object} params
 * @param {object[]} params.agencies rows of agency.txt
 * @param {{ feed_url: string, downloaded_at: string, feed_sha1: string }} params.source
 * @param {[number, number, number, number] | null} params.bbox
 * @param {{ stops: number, routes: number, trips: number, patterns: number, shapes: number }} params.counts
 * @param {string[]} params.includedRaw raw tables emitted via --include
 * @param {string[]} params.warnings
 * @returns {object}
 */
export function buildManifest({
  agencies,
  source,
  bbox,
  counts,
  includedRaw,
  warnings,
}) {
  const agencyList = agencies.map((a) => ({
    agency_id: a.agency_id ?? null,
    agency_name: a.agency_name,
    agency_url: a.agency_url,
    agency_timezone: a.agency_timezone,
    agency_lang: a.agency_lang ?? null,
  }));

  if (!bbox) {
    warnings.push('No stop coordinates found; bounding_box is null.');
  }

  const manifest = {
    tool: { name: TOOL_NAME, version: TOOL_VERSION },
    generated_at: new Date().toISOString(),
    source,
    agencies: agencyList,
    bounding_box: bbox,
    counts,
    resources: {
      calendar: 'calendar.json',
      routes: 'routes.json',
      stops_index: 'stops/index.json',
      patterns_index: 'patterns/index.json',
      shapes_index: 'shapes/index.json',
    },
    included_raw: includedRaw,
    warnings,
  };


  return manifest;
}
