import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { OUTPUT_SUFFIX } from './config/constants.js';
import { downloadFeed, extractFeed } from './fetch/download-feed.js';
import { openFeed } from './gtfs/feed.js';
import { partitionStopTimes } from './gtfs/partition-stop-times.js';
import { loadFrequencies } from './gtfs/frequencies.js';
import { derivePatterns } from './patterns/derive-patterns.js';
import { ensureDir, writeJson, setJsonMinify } from './utils/fs-helpers.js';
import { slugify } from './utils/slugify.js';

import { buildRoutes } from './builders/build-routes.js';
import { buildCalendar } from './builders/build-calendar.js';
import { buildDepartures, writeStopsIndex } from './builders/build-departures.js';
import { buildPatternsOutput } from './builders/build-patterns-output.js';
import { buildShapes } from './builders/build-shapes.js';
import { buildRawJson } from './builders/build-raw-json.js';
import { buildManifest } from './builders/build-manifest.js';
import { writeViewer } from './builders/write-viewer.js';

// The orchestrator — pure JS, zero dependencies, memory-flat by design:
//
//   download (streamed to disk) -> unzip (streamed, pure JS) -> load the small
//   tables into Maps -> ONE streaming pass over stop_times, hash-partitioned
//   to disk buckets -> patterns / departures / shapes each process one bucket
//   at a time -> manifest -> clean up.
//
// The huge tables (stop_times, shapes) are never resident in memory — neither
// as JS objects nor as an in-memory database. Peak heap is bounded by one
// bucket (~1/64 of stop_times) plus the small-table Maps, so a national feed
// builds comfortably inside a few hundred MB where it previously OOM'd at 4 GB.
// Temp artifacts (zip, unzipped .txt, bucket files) are always removed on the
// way out, including on error.

/**
 * @param {{ url: string, outDir?: string, include?: string[], minify?: boolean, onProgress?: (m: string) => void }} options
 * @returns {Promise<{ outputDir: string, minified: boolean, counts: object, shards: object, includedRaw: string[], warnings: string[] }>}
 */
export async function buildBundle({
  url,
  outDir = process.cwd(),
  include = [],
  minify = false,
  onProgress = () => {},
}) {
  // Set before any writer runs: every builder writes through fs-helpers.
  setJsonMinify(minify);
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'gtfs-departures-'));

  try {
    // 1. Download (streamed straight to disk, hashed on the way through).
    onProgress(`Downloading feed from ${url} …`);
    const { zipPath, bytes, sha1, downloadedAt } = await downloadFeed(url, tempDir);
    onProgress(`Downloaded ${formatMB(bytes)} (sha1 ${sha1.slice(0, 12)}…).`);

    // 2. Unzip (streamed, pure JS — no native modules, no whole-entry buffers).
    onProgress('Unzipping feed …');
    const { feedDir } = await extractFeed(zipPath, tempDir);
    const feed = await openFeed(feedDir);
    if (!feed.has('stop_times') || !feed.has('trips')) {
      throw new Error('Not a usable GTFS feed: stop_times.txt and trips.txt are required.');
    }

    const source = { feed_url: url, downloaded_at: downloadedAt, feed_sha1: sha1 };
    const warnings = [];

    // 3. Small tables into Maps (routes/stops/trips/calendar are modest even
    // on national feeds; stop_times and shapes are the giants, handled below).
    onProgress('Loading agency, routes, stops, trips …');
    const agencies = await feed.loadTable('agency');
    const routesRaw = await feed.loadTable('routes');
    const stopsById = new Map();
    for await (const s of feed.rows('stops')) stopsById.set(s.stop_id, s);
    const tripsById = new Map();
    for await (const t of feed.rows('trips')) {
      tripsById.set(t.trip_id, {
        trip_id: t.trip_id,
        route_id: t.route_id,
        direction_id: t.direction_id != null ? Number(t.direction_id) : null,
        shape_id: t.shape_id ?? null,
        trip_headsign: t.trip_headsign ?? null,
        service_id: t.service_id ?? null,
      });
    }
    const routesById = new Map(routesRaw.map((r) => [r.route_id, r]));
    const routeShortNames = new Map(routesRaw.map((r) => [r.route_id, r.route_short_name ?? null]));
    const stopNames = new Map();
    for (const [id, s] of stopsById) stopNames.set(id, s.stop_name ?? null);
    const frequencies = await loadFrequencies(feed, warnings);

    // 4. The single streaming pass over stop_times → disk partitions.
    onProgress('Streaming stop_times into disk partitions (memory-flat) …');
    const partsDir = path.join(tempDir, 'parts');
    const { tripBuckets, stopBuckets, servedStopIds, rowCount } = await partitionStopTimes(
      feed,
      partsDir,
      onProgress,
    );
    onProgress(`Partitioned ${rowCount.toLocaleString('en-US')} stop_times rows.`);

    // 5. Patterns (one trip-bucket at a time; re-partitions by pattern).
    onProgress('Deriving patterns from trips and stop times …');
    const patterns = await derivePatterns({
      tripBuckets,
      tripsById,
      routesById,
      frequencyTripIds: frequencies.tripIds,
      workDir: partsDir,
      onProgress: () => {}, // per-bucket chatter is too noisy by default
    });
    onProgress(`Derived ${patterns.patternCount} pattern(s).`);

    const model = {
      catalog: patterns.catalog,
      patternByTrip: patterns.patternByTrip,
      patternBuckets: patterns.patternBuckets,
      tripStartSecByTrip: patterns.tripStartSecByTrip,
      tripsById,
      stopNames,
    };

    // Output folder from the primary agency name.
    const primaryName = agencies[0]?.agency_name ?? 'gtfs';
    const outputDir = path.join(outDir, slugify(primaryName) + OUTPUT_SUFFIX);
    await ensureDir(outputDir);
    onProgress(`Writing bundle to ${outputDir} …`);

    // Flat resources.
    onProgress('Building routes and calendar …');
    const routes = buildRoutes(routesRaw, patterns.patternIdsByRoute, warnings);
    const calendar = await buildCalendar(feed, warnings);
    await writeJson(path.join(outputDir, 'routes.json'), routes);
    await writeJson(path.join(outputDir, 'calendar.json'), calendar);

    const routesLight = new Map(
      routes.map((r) => [r.route_id, { route_short_name: r.route_short_name, route_color: r.route_color }]),
    );

    // Sharded resources — each processes its partition one bucket at a time.
    onProgress('Writing shapes (one shard per shape) …');
    const shapesResult = await buildShapes({
      feed,
      tripsById,
      routesById: routesLight,
      patternIdsByShape: patterns.patternIdsByShape,
      workDir: partsDir,
      outputDir,
      warnings,
    });

    onProgress('Writing departures (one shard per stop) …');
    const departuresResult = await buildDepartures({
      stopBuckets,
      servedStopIds,
      model,
      stopsById,
      routeShortNames,
      frequencies,
      outputDir,
    });

    onProgress('Writing patterns (one shard per pattern) …');
    const patternsResult = await buildPatternsOutput({ model, outputDir });

    await writeStopsIndex(outputDir, departuresResult.index);

    // Optional raw mirror.
    let includedRaw = [];
    if (include.length > 0) {
      onProgress('Writing requested raw tables …');
      includedRaw = await buildRawJson(feedDir, path.join(outputDir, 'raw'), include, warnings, onProgress);
    }

    const counts = {
      stops: departuresResult.shardCount,
      routes: routes.length,
      trips: tripsById.size,
      patterns: patterns.patternCount,
      shapes: shapesResult.shardCount,
    };

    onProgress('Writing bundle viewer (view.html) …');
    await writeViewer(outputDir);

    const manifest = buildManifest({
      agencies,
      source,
      bbox: departuresResult.bbox,
      counts,
      includedRaw,
      warnings,
    });
    await writeJson(path.join(outputDir, 'manifest.json'), manifest);
    onProgress('Done. Cleaning up temporary files …');

    return {
      outputDir,
      minified: minify,
      counts,
      shards: {
        stops: departuresResult.shardCount,
        patterns: patternsResult.shardCount,
        shapes: shapesResult.shardCount,
      },
      includedRaw,
      warnings,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
