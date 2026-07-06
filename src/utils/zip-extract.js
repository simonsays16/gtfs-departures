import { open } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { createInflateRaw } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';

import { ensureDir } from './fs-helpers.js';

// Pure-JS, streaming ZIP extractor — no native modules, no whole-entry buffers.
//
// Why not a library: adm-zip materializes each entry as one Buffer, so a
// national feed's 1 GB+ stop_times.txt becomes a 1 GB allocation before a
// single byte is parsed. Here every entry is decompressed as a stream
// (fd range read -> inflateRaw -> file), so peak memory is a few 64 KB chunks
// regardless of feed size.
//
// Format notes (ZIP appnote): we locate the End Of Central Directory record by
// scanning the file tail for its signature, walk the central directory (the
// authoritative entry list), and for each file entry jump to its local header
// to find where the data actually starts (local extra-field length can differ
// from the central one). Supported methods: 0 (stored) and 8 (deflate) — the
// only ones GTFS zips use in practice. ZIP64 archives (>4 GB) are rejected
// with a clear message rather than mis-read.

const EOCD_SIG = 0x06054b50;
const CDFH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const MAX_EOCD_SCAN = 65557; // EOCD size (22) + max comment length (65535)

/**
 * Extract a ZIP archive to a directory, streaming each entry.
 * Paths inside the zip are flattened to their basename — GTFS is a flat set of
 * .txt files, and some agencies wrap them in a folder; flattening handles that
 * uniformly and forecloses zip-slip path tricks at the same time.
 *
 * @param {string} zipPath
 * @param {string} destDir
 * @returns {Promise<string[]>} extracted file names (basenames)
 */
export async function extractZip(zipPath, destDir) {
  await ensureDir(destDir);
  const fh = await open(zipPath, 'r');
  try {
    const { size } = await fh.stat();
    if (size < 22) throw new Error('file too small to be a zip');

    const eocd = await findEocd(fh, size);
    if (eocd.totalEntries === 0xffff || eocd.cdOffset === 0xffffffff) {
      throw new Error('ZIP64 archives (>4 GB) are not supported');
    }

    const cd = Buffer.alloc(eocd.cdSize);
    await fh.read(cd, 0, eocd.cdSize, eocd.cdOffset);

    const written = [];
    let p = 0;
    for (let i = 0; i < eocd.totalEntries; i++) {
      if (cd.readUInt32LE(p) !== CDFH_SIG) throw new Error('corrupt central directory');
      const method = cd.readUInt16LE(p + 10);
      const compressedSize = cd.readUInt32LE(p + 20);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const localOffset = cd.readUInt32LE(p + 42);
      const rawName = cd.toString('utf8', p + 46, p + 46 + nameLen);
      p += 46 + nameLen + extraLen + commentLen;

      if (rawName.endsWith('/')) continue; // directory entry
      if (compressedSize === 0xffffffff) throw new Error('ZIP64 entry sizes are not supported');
      if (method !== 0 && method !== 8) {
        throw new Error(`unsupported zip compression method ${method} for ${rawName}`);
      }

      // Local header tells us where the data really starts.
      const lfh = Buffer.alloc(30);
      await fh.read(lfh, 0, 30, localOffset);
      if (lfh.readUInt32LE(0) !== LFH_SIG) throw new Error(`corrupt local header for ${rawName}`);
      const dataStart = localOffset + 30 + lfh.readUInt16LE(26) + lfh.readUInt16LE(28);

      const base = path.basename(rawName);
      if (base === '') continue;
      const outPath = path.join(destDir, base);

      const source = createReadStream(zipPath, {
        start: dataStart,
        end: dataStart + compressedSize - 1,
        highWaterMark: 256 * 1024,
      });
      const sink = createWriteStream(outPath);
      if (method === 8) await pipeline(source, createInflateRaw(), sink);
      else await pipeline(source, sink);
      written.push(base);
    }
    return written;
  } finally {
    await fh.close();
  }
}

// Scan the file tail for the EOCD signature (last occurrence wins per spec).
async function findEocd(fh, size) {
  const scanLen = Math.min(size, MAX_EOCD_SCAN);
  const tail = Buffer.alloc(scanLen);
  await fh.read(tail, 0, scanLen, size - scanLen);
  for (let i = scanLen - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIG) {
      return {
        totalEntries: tail.readUInt16LE(i + 10),
        cdSize: tail.readUInt32LE(i + 12),
        cdOffset: tail.readUInt32LE(i + 16),
      };
    }
  }
  throw new Error('not a zip file (no end-of-central-directory record found)');
}
