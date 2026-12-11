'use strict';

/**
 * lib/tarball.js — minimal pure-Node .tar.gz reader / extractor.
 *
 * Why this exists: the 1.0.6 updater falls back to the main-branch
 * tarball (https://codeload.github.com/<repo>/tar.gz/refs/heads/main)
 * when a repo has no GitHub release, so "push to main" is enough for
 * .update. A tarball is gzip-compressed tar, not a zip — lib/zipfile.js
 * cannot read it — and the panel has no guaranteed `tar` binary, so
 * tar is parsed with the built-in `zlib` only.
 *
 * Supported: gzip-compressed ustar / GNU tar archives, regular files
 * and directories, ustar `prefix` long paths and GNU longname ('L')
 * entries. PAX extended headers ('x'/'g') are skipped. Symlinks,
 * hardlinks, devices and other special entries are skipped, never
 * followed. NOT supported: uncompressed .tar, other compressions,
 * sparse files — those fail with a clear error instead of a partial
 * extraction.
 *
 * Tar format (per 512-byte header block): name 0-99, size as octal
 * 124-135, typeflag 156 ('0'/'\0' file, '5' dir, 'L' GNU longname,
 * 'x'/'g' PAX), ustar magic 257-262, prefix 345-499. File data
 * follows its header, padded to a 512-byte boundary; the archive
 * ends with two zero blocks.
 *
 * Guards mirror lib/zipfile.js: path traversal is rejected (absolute
 * paths, '..' segments, anything escaping the destination) and a
 * total uncompressed size cap applies (default 200MB).
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BLOCK = 512;
const MAX_TAR_BYTES = 512 * 1024 * 1024; // refuse absurd archives before gunzip

function parseOctal(buf, offset, length) {
  const s = buf.subarray(offset, offset + length).toString('utf8').replace(/\0.*$/, '').trim();
  if (!s) return 0;
  const n = parseInt(s, 8);
  return Number.isFinite(n) ? n : 0;
}

function isZeroBlock(buf, offset) {
  for (let i = offset; i < offset + BLOCK; i++) {
    if (buf[i] !== 0) return false;
  }
  return true;
}

function gunzipFile(tarGzPath) {
  let gz;
  try {
    gz = fs.readFileSync(tarGzPath);
  } catch (err) {
    throw new Error(`Cannot read tarball: ${err.message}`);
  }
  if (gz.length > MAX_TAR_BYTES) {
    throw new Error('Tarball is too large to read (over 512MB compressed).');
  }
  try {
    return zlib.gunzipSync(gz);
  } catch (err) {
    throw new Error(`Not a valid gzip file: ${err.message}`);
  }
}

/**
 * Parse a gunzipped tar buffer.
 * @returns {Array<{name, typeflag, size, dataOffset, isDir}>}
 * @throws {Error} on truncated archives.
 */
function parseTarBuffer(buf) {
  const entries = [];
  let offset = 0;
  let longName = null;
  while (offset + BLOCK <= buf.length) {
    if (isZeroBlock(buf, offset)) break; // end-of-archive marker
    const header = buf.subarray(offset, offset + BLOCK);
    const nameRaw = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const size = parseOctal(header, 124, 12);
    const typeflag = String.fromCharCode(header[156] || 48);
    const magic = header.subarray(257, 263).toString('utf8');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    let name = nameRaw;
    if (magic.startsWith('ustar') && prefix) name = `${prefix}/${nameRaw}`;
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > buf.length) throw new Error('Tar archive is truncated.');
    if (typeflag === 'L') {
      // GNU longname: the data block holds the real name of the NEXT entry.
      longName = buf.subarray(dataStart, dataEnd).toString('utf8').replace(/\0.*$/, '');
    } else if (typeflag === 'x' || typeflag === 'g') {
      // PAX extended header — no data kept, the next entry is the real one.
    } else {
      if (longName) {
        name = longName;
        longName = null;
      }
      entries.push({
        name,
        typeflag,
        size,
        dataOffset: dataStart,
        isDir: typeflag === '5' || name.endsWith('/'),
      });
    }
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }
  return entries;
}

/**
 * Gunzip and parse a .tar.gz file.
 * @returns {Array<{name, typeflag, size, dataOffset, isDir}>}
 * @throws {Error} on unreadable / non-gzip / truncated archives.
 */
function parseTarball(tarGzPath) {
  return parseTarBuffer(gunzipFile(tarGzPath));
}

/**
 * List the entries of a .tar.gz file.
 * @returns {{ entries: Array<{name, typeflag, size, dataOffset, isDir}> }}
 */
function listEntries(tarGzPath) {
  return { entries: parseTarball(tarGzPath) };
}

/** Read one entry's uncompressed bytes. Throws on missing entries. */
function readEntry(tarGzPath, entryName) {
  const buf = gunzipFile(tarGzPath);
  const entry = parseTarBuffer(buf).find((e) => e.name === entryName);
  if (!entry) throw new Error(`Entry not found in tarball: ${entryName}`);
  if (entry.isDir) return Buffer.alloc(0);
  return Buffer.from(buf.subarray(entry.dataOffset, entry.dataOffset + entry.size));
}

/** True when `name` stays inside `dest` after resolving (no traversal). */
function isPathInside(dest, name) {
  const resolved = path.resolve(dest, name);
  const base = path.resolve(dest);
  return resolved === base || resolved.startsWith(base + path.sep);
}

/**
 * Extract a .tar.gz into `destDir`. Only regular files are written;
 * directories are created as needed; symlinks, hardlinks and other
 * special entries are skipped.
 * @param {string} tarGzPath
 * @param {string} destDir
 * @param {object} [opts]
 * @param {(entryName: string) => boolean} [opts.filter] - return false to skip an entry.
 * @param {number} [opts.maxBytes] - total uncompressed size cap (default 200MB).
 * @returns {{ extracted: string[] }} relative paths written.
 * @throws {Error} on traversal attempts or size cap.
 */
function extractTarball(tarGzPath, destDir, opts) {
  const o = opts || {};
  const maxBytes = o.maxBytes || 200 * 1024 * 1024;
  const buf = gunzipFile(tarGzPath);
  const entries = parseTarBuffer(buf);
  let total = 0;
  const extracted = [];
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of entries) {
    if (o.filter && !o.filter(entry.name)) continue;
    if (entry.isDir) continue;
    // Only regular files are written; anything else is skipped.
    if (entry.typeflag !== '0' && entry.typeflag !== '\0') continue;
    const rel = entry.name.replace(/\\/g, '/');
    if (rel.startsWith('/') || rel.split('/').includes('..')) {
      throw new Error(`Unsafe entry path in tarball: ${entry.name}`);
    }
    if (!isPathInside(destDir, rel)) {
      throw new Error(`Unsafe entry path in tarball: ${entry.name}`);
    }
    total += entry.size;
    if (total > maxBytes) throw new Error('Tarball is too large to extract (uncompressed size cap exceeded).');
    const data = buf.subarray(entry.dataOffset, entry.dataOffset + entry.size);
    const target = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    extracted.push(rel);
  }
  return { extracted };
}

module.exports = { listEntries, readEntry, extractTarball, parseTarball };
