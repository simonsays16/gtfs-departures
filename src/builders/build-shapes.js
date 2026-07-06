import path from 'node:path';

import { createBuckets } from '../utils/buckets.js';
import { toLonLat, bboxFromPositions } from '../utils/geo.js';
import { ensureDir, writeJson } from '../utils/fs-helpers.js';
import { buildShardNames } from '../utils/safe-name.js';

// Curated resource #3 — one GeoJSON LineString per shape_id.
//
// Memory-bounded like everything else: shapes.txt on a national feed can hold
// millions of points, so points are hash-partitioned to disk by shape_id in
// one streaming pass, then each bucket is grouped, sorted and written alone.
// Rows of one shape always share a bucket, so every LineString is complete.

const SHAPE_BUCKETS = 16;

/**
 * @param {object} params
 * @param {object} params.feed openFeed() handle
 * @param {Map<string, object>} params.tripsById
 * @param {Map<string, object>} params.routesById route_id -> { route_short_name, route_color }
 * @param {Map<string, string[]>} params.patternIdsByShape
 * @param {string} params.workDir temp dir for the shape partition
 * @param {string} params.outputDir
 * @param {string[]} params.warnings
 * @returns {Promise<{ shardCount: number }>}
 */
export async function buildShapes({
  feed,
  tripsById,
  routesById,
  patternIdsByShape,
  workDir,
  outputDir,
  warnings,
}) {
  const shapesDir = path.join(outputDir, 'shapes');
  await ensureDir(shapesDir);

  if (!feed.has('shapes')) {
    warnings.push('Feed has no shapes.txt; shapes output is empty.');
    await writeJson(path.join(shapesDir, 'index.json'), {});
    return { shardCount: 0 };
  }

  // Pass 1: stream points into shape-keyed buckets, collecting the id set.
  const buckets = await createBuckets(path.join(workDir, 'by-shape'), SHAPE_BUCKETS);
  const shapeIds = new Set();
  for await (const pt of feed.rows('shapes')) {
    if (pt.shape_id == null || pt.shape_pt_lat == null || pt.shape_pt_lon == null) continue;
    shapeIds.add(pt.shape_id);
    const p = buckets.add(pt.shape_id, [
      pt.shape_id,
      Number(pt.shape_pt_sequence),
      Number(pt.shape_pt_lat),
      Number(pt.shape_pt_lon),
    ]);
    if (p) await p;
  }
  await buckets.close();

  if (shapeIds.size === 0) {
    warnings.push('shapes.txt contained no usable points; shapes output is empty.');
    await writeJson(path.join(shapesDir, 'index.json'), {});
    await buckets.destroy();
    return { shardCount: 0 };
  }

  const shardNames = buildShardNames(shapeIds, 'shapes');
  const routeIdsByShape = buildRouteIdsByShape(tripsById);

  const index = {};
  let shardCount = 0;

  // Pass 2: one bucket at a time — group, sort, write.
  for (let b = 0; b < buckets.count; b++) {
    const byShape = new Map();
    for await (const [shapeId, seq, lat, lon] of buckets.read(b)) {
      let pts = byShape.get(shapeId);
      if (!pts) {
        pts = [];
        byShape.set(shapeId, pts);
      }
      pts.push({ seq, lat, lon });
    }

    for (const [shapeId, pts] of byShape) {
      pts.sort((a, c) => a.seq - c.seq);
      const coordinates = pts.map((p) => toLonLat(p.lon, p.lat));

      const routeInfo = routeIdsByShape.get(shapeId);
      const routeIds = routeInfo?.routeIds ?? [];
      const primary = routeInfo?.primaryRouteId ? routesById.get(routeInfo.primaryRouteId) : undefined;

      const properties = {
        shape_id: shapeId,
        route_ids: routeIds,
        pattern_ids: patternIdsByShape.get(shapeId) ?? [],
        route_short_name: primary?.route_short_name ?? null,
        route_color: primary?.route_color ?? null,
      };

      const featureCollection = {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties }],
      };

      const file = shardNames.get(shapeId);
      await writeJson(path.join(outputDir, file), featureCollection);
      shardCount++;

      index[shapeId] = {
        shape_id: shapeId,
        route_ids: routeIds,
        pattern_ids: properties.pattern_ids,
        route_short_name: properties.route_short_name,
        route_color: properties.route_color,
        bbox: bboxFromPositions(coordinates),
        file,
      };
    }
    byShape.clear();
  }
  await buckets.destroy();

  const sortedIndex = Object.fromEntries(
    Object.entries(index).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  await writeJson(path.join(shapesDir, 'index.json'), sortedIndex);
  return { shardCount };
}

// Map each shape_id to the routes using it (via trips.shape_id -> route_id)
// and the primary route = the one most trips on that shape belong to.
function buildRouteIdsByShape(tripsById) {
  const counts = new Map();
  for (const trip of tripsById.values()) {
    if (!trip.shape_id) continue;
    let routeCounts = counts.get(trip.shape_id);
    if (!routeCounts) {
      routeCounts = new Map();
      counts.set(trip.shape_id, routeCounts);
    }
    routeCounts.set(trip.route_id, (routeCounts.get(trip.route_id) ?? 0) + 1);
  }

  const result = new Map();
  for (const [shapeId, routeCounts] of counts) {
    const routeIds = [...routeCounts.keys()].sort();
    let primaryRouteId = null;
    let best = -1;
    for (const rid of routeIds) {
      const c = routeCounts.get(rid);
      if (c > best) {
        best = c;
        primaryRouteId = rid;
      }
    }
    result.set(shapeId, { routeIds, primaryRouteId });
  }
  return result;
}
