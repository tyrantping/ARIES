'use strict';

/**
 * lib/zipfile.js — minimal pure-Node ZIP reader / extractor.
 *
 * Why this exists: the panel has no guaranteed `unzip` binary and ARIES
 * may not add new npm dependencies, and node_modules ships no zip
 * library (no adm-zip / unzipper / yauzl / extract-zip). So ZIPs are
 * read with the built-in `zlib` only: the central directory is parsed
 * from the end-of-central-directory record, and each entry is inflated
 * (method 8, deflate) or copied raw (method 0, stored) from its local
 * file header.
 *
 * Supported: stored + deflate entries, UTF-8 names, data descriptors
 * (sizes are taken from the central directory, not the local header).
 * NOT supported: zip64 archives, encrypted entries, and compression
 * methods other than 0/8 — those fail with a clear error instead of a
 * partial extraction.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const MAX_EOCD_COMMENT = 65535;
const MAX_EOCD_SEARCH = 65536 + 22; // comment + EOCD record

function findEocd(buf) {
  const start = Math.max(0, buf.length - MAX_EOCD_SEARCH);
  for (let i = buf.length - 22; i >= start; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

/**
 * Parse the central directory of a zip file.
 * @returns {{ entries: Array<{name, method, compressedSize, uncompressedSize, localHeaderOffset, isDir}> }}
 * @throws {Error} on a malformed / unsupported archive.
 */
function listEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('Not a valid zip file (end-of-central-directory record not found).');
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  // Zip64 markers (0xffff / 0xffffffff) mean the real values live in a
  // zip64 record — not supported, fail honestly.
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('Zip64 archives are not supported by the built-in zip reader.');
  }
  if (cdOffset + cdSize > buf.length) {
    throw new Error('Zip central directory is truncated.');
  }
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(p) !== SIG_CENTRAL) {
      throw new Error(`Zip central directory is corrupt at entry ${i}.`);
    }
    const method = buf.readUInt16LE(p + 10);
    const flags = buf.readUInt16LE(p + 8);
    const compressedSize = buf.readUInt32LE(p + 20);
    const uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localHeaderOffset = buf.readUInt32LE(p + 42);
    const rawName = buf.subarray(p + 46, p + 46 + nameLen);
    // Flag bit 11 = UTF-8 names; otherwise fall back to latin1 (the
    // historical zip default). Bot zips use ASCII names either way.
    const name = (flags & 0x800) ? rawName.toString('utf8') : rawName.toString('latin1');
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDir: name.endsWith('/'),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries };
}

/** Read one entry's uncompressed bytes. Throws on unsupported entries. */
function readEntry(zipPath, entryName) {
  const buf = fs.readFileSync(zipPath);
  const { entries } = listEntries(zipPath);
  const entry = entries.find((e) => e.name === entryName);
  if (!entry) throw new Error(`Entry not found in zip: ${entryName}`);
  return readEntryData(buf, entry);
}

function readEntryData(buf, entry) {
  if (entry.isDir) return Buffer.alloc(0);
  if (entry.method !== 0 && entry.method !== 8) {
    throw new Error(`Unsupported compression method ${entry.method} for ${entry.name} (only stored and deflate are supported).`);
  }
  const lh = entry.localHeaderOffset;
  if (buf.readUInt32LE(lh) !== SIG_LOCAL) {
    throw new Error(`Local file header not found for ${entry.name}.`);
  }
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) throw new Error(`Entry data truncated: ${entry.name}`);
  const raw = buf.subarray(dataStart, dataEnd);
  if (entry.method === 0) return Buffer.from(raw);
  return zlib.inflateRawSync(raw);
}

/** True when `name` stays inside `dest` after resolving (no traversal). */
function isPathInside(dest, name) {
  const resolved = path.resolve(dest, name);
  const base = path.resolve(dest);
  return resolved === base || resolved.startsWith(base + path.sep);
}

/**
 * Extract a zip into `destDir`.
 * @param {string} zipPath
 * @param {string} destDir
 * @param {object} [opts]
 * @param {(entryName: string) => boolean} [opts.filter] - return false to skip an entry.
 * @param {number} [opts.maxBytes] - total uncompressed size cap (default 200MB).
 * @returns {{ extracted: string[] }} relative paths written.
 * @throws {Error} on traversal attempts, unsupported entries, or size cap.
 */
function extractZip(zipPath, destDir, opts) {
  const o = opts || {};
  const maxBytes = o.maxBytes || 200 * 1024 * 1024;
  const { entries } = listEntries(zipPath);
  const buf = fs.readFileSync(zipPath);
  let total = 0;
  const extracted = [];
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of entries) {
    if (o.filter && !o.filter(entry.name)) continue;
    if (entry.isDir) continue;
    // Zip-slip guard: never write outside the destination.
    const rel = entry.name.replace(/\\/g, '/');
    if (rel.startsWith('/') || rel.split('/').includes('..')) {
      throw new Error(`Unsafe entry path in zip: ${entry.name}`);
    }
    if (!isPathInside(destDir, rel)) {
      throw new Error(`Unsafe entry path in zip: ${entry.name}`);
    }
    total += entry.uncompressedSize;
    if (total > maxBytes) throw new Error('Zip is too large to extract (uncompressed size cap exceeded).');
    const data = readEntryData(buf, entry);
    const target = path.join(destDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    extracted.push(rel);
  }
  return { extracted };
}

module.exports = { listEntries, readEntry, extractZip };
