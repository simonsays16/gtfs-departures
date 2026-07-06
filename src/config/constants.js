import { readFileSync } from 'node:fs';

// Project-wide defaults. Tool name/version are read from package.json so there
// is a single source of truth (the manifest reports the version that ran).

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

export const TOOL_NAME = pkg.name;
export const TOOL_VERSION = pkg.version;

// Suffix appended to the agency slug for the output folder, e.g. "<slug>-gtfs-json".
export const OUTPUT_SUFFIX = '-gtfs-departures';

// Fallback colors for routes that omit them, kept as 6-char hex without '#'
// to match GTFS. We default to a neutral grey on white and record a warning.
export const DEFAULT_ROUTE_COLOR = '777777';
export const DEFAULT_ROUTE_TEXT_COLOR = 'FFFFFF';
