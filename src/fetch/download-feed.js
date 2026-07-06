import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';

import { ensureDir } from '../utils/fs-helpers.js';
import { extractZip } from '../utils/zip-extract.js';

/**
 * Download a GTFS zip, streaming it straight to disk while hashing.
 *
 * The zip is never held in memory as one buffer — a national feed can be
 * hundreds of MB, and the whole pipeline is designed to stay memory-flat. The
 * SHA-1 of the exact bytes goes into the manifest so a bundle records which
 * feed version it came from. Built-in global fetch (Node 22+), no HTTP client
 * dependency.
 *
 * @param {string} url direct URL to a GTFS .zip
 * @param {string} tempDir writable temp directory
 * @returns {Promise<{ zipPath: string, bytes: number, sha1: string, downloadedAt: string }>}
 */
export async function downloadFeed(url, tempDir) {
  await ensureDir(tempDir);
  const zipPath = path.join(tempDir, 'feed.zip');

  let response;
  try {
    response = await fetch(url);
  } catch (cause) {
    throw new Error(`Could not reach the feed URL (${url}): ${cause.message}`);
  }
  if (!response.ok) {
    throw new Error(
      `Feed download failed: server returned ${response.status} ${response.statusText} for ${url}`,
    );
  }
  if (!response.body) {
    throw new Error(`Feed download returned no body for ${url}`);
  }

  const hash = createHash('sha1');
  let bytes = 0;
  const counter = async function* (source) {
    for await (const chunk of source) {
      hash.update(chunk);
      bytes += chunk.length;
      yield chunk;
    }
  };

  await pipeline(Readable.fromWeb(response.body), counter, createWriteStream(zipPath));

  if (bytes === 0) throw new Error(`Feed download was empty (0 bytes) for ${url}`);
  return { zipPath, bytes, sha1: hash.digest('hex'), downloadedAt: new Date().toISOString() };
}

/**
 * Extract the downloaded zip (streaming, pure JS — see zip-extract.js).
 * Entry paths are flattened, so feeds that wrap the .txt files in a folder
 * land flat in feedDir like any other.
 *
 * @param {string} zipPath
 * @param {string} tempDir
 * @returns {Promise<{ feedDir: string }>}
 */
export async function extractFeed(zipPath, tempDir) {
  const feedDir = path.join(tempDir, 'unzipped');
  try {
    await extractZip(zipPath, feedDir);
  } catch (cause) {
    throw new Error(`Could not unzip the feed (is it a valid GTFS zip?): ${cause.message}`);
  }
  return { feedDir };
}
