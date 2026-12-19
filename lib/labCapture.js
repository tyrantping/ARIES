'use strict';
/**
 * lib/labCapture.js — ARIES MD 1.0.14 LAB shape capture (owner tool).
 *
 * Purpose: learn the REAL incoming shape of things Baileys 7.2.0 can tag
 * but does not fully build (status polls, status questions, Add Yours,
 * group statuses, albums, image polls…) instead of guessing a child
 * shape and shipping a fake.
 *
 * Safety rules, deliberately strict:
 *   - OFF by default, in memory only, nothing is ever written to disk.
 *     A restart clears it. `.labcapture off|clear` stops / empties it.
 *   - Only "interesting" messages are kept (status broadcast, group
 *     status, a message association, or a poll/event/album/interactive/
 *     question-style key). Ordinary chats are counted, never stored.
 *   - Secrets are redacted by key name (messageSecret, mediaKey, hashes
 *     that unlock media, urls/directPaths), every Buffer/Uint8Array
 *     becomes "<Nb>", long strings are truncated, depth/size are capped.
 *   - observe() never throws and does no I/O, so it can sit first in the
 *     messages.upsert chain without being able to break the bot.
 */

const MAX_ENTRIES = 30;
const MAX_DEPTH = 7;
const MAX_KEYS = 40;
const MAX_STR = 180;

const REDACT_KEYS = new Set([
  'messagesecret', 'mediakey', 'fileencsha256', 'fileencsha256b64',
  'thumbnailencsha256', 'url', 'directpath', 'thumbnaildirectpath',
  'originalthumbnailurl', 'mediakeytimestamp', 'encpayload', 'enciv',
  'sharedsecret', 'privatekey', 'publickey', 'signature', 'token',
]);

// Top-level (or one wrapper deep) keys that make a message worth keeping.
const INTERESTING = /poll|event|album|interactive|groupStatus|question|addYours|status|carousel|nativeFlow|buttons|listMessage|template|product|scheduled|comment|pinInChat|albumMessage/i;

let enabled = false;
let entries = [];
let seen = 0;
let kept = 0;
let armedAt = null;

function sanitise(value, depth) {
  depth = depth || 0;
  if (value === null || value === undefined) return value;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return `<${value.length}b>`;
  if (typeof value === 'string') {
    return value.length > MAX_STR ? value.slice(0, MAX_STR) + `…<${value.length} chars>` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return String(value);
  if (depth >= MAX_DEPTH) return '<depth cap>';
  if (Array.isArray(value)) {
    const out = value.slice(0, 12).map((v) => sanitise(v, depth + 1));
    if (value.length > 12) out.push(`<+${value.length - 12} more>`);
    return out;
  }
  if (typeof value === 'object') {
    // protobuf Long-like { low, high, unsigned }
    if ('low' in value && 'high' in value && Object.keys(value).length <= 3) {
      try { return Number(BigInt(value.high >>> 0) * 4294967296n + BigInt(value.low >>> 0)); } catch { return '<long>'; }
    }
    const out = {};
    const keys = Object.keys(value);
    for (const k of keys.slice(0, MAX_KEYS)) {
      if (REDACT_KEYS.has(k.toLowerCase())) { out[k] = '<redacted>'; continue; }
      const v = value[k];
      if (v === undefined || typeof v === 'function') continue;
      out[k] = sanitise(v, depth + 1);
    }
    if (keys.length > MAX_KEYS) out['<more keys>'] = keys.length - MAX_KEYS;
    return out;
  }
  return String(value);
}

/** All message keys, including one level inside known wrappers. */
function collectKeys(message) {
  const keys = [];
  if (!message || typeof message !== 'object') return keys;
  for (const k of Object.keys(message)) {
    keys.push(k);
    const v = message[k];
    if (v && typeof v === 'object' && v.message && typeof v.message === 'object') {
      for (const inner of Object.keys(v.message)) keys.push(`${k}.message.${inner}`);
    }
  }
  return keys;
}

function findContextInfos(message) {
  const out = {};
  if (!message || typeof message !== 'object') return out;
  for (const [k, v] of Object.entries(message)) {
    if (v && typeof v === 'object' && v.contextInfo) out[k] = v.contextInfo;
    if (v && typeof v === 'object' && v.message && typeof v.message === 'object') {
      for (const [ik, iv] of Object.entries(v.message)) {
        if (iv && typeof iv === 'object' && iv.contextInfo) out[`${k}.${ik}`] = iv.contextInfo;
      }
    }
  }
  return out;
}

function isInteresting(msg, keys) {
  const key = (msg && msg.key) || {};
  if (key.remoteJid === 'status@broadcast') return true;
  if (msg && (msg.isGroupStatus || msg.statusKind)) return true;
  const m = (msg && msg.message) || {};
  if (m.messageContextInfo && m.messageContextInfo.messageAssociation) return true;
  if (keys.some((k) => INTERESTING.test(k))) return true;
  // e.g. a question carried as plain text + contextInfo.isQuestion
  return Object.values(findContextInfos(m))
    .some((c) => c && Object.keys(c).some((k) => /question|addYours|status|poll/i.test(k)));
}

/**
 * Observe one raw upsert message. `type` is the upsert type
 * ('notify' | 'append' | …) when the caller has it. Never throws.
 * Returns true when an entry was kept.
 */
function observe(msg, type) {
  try {
    if (!enabled || !msg || typeof msg !== 'object') return false;
    seen += 1;
    const message = msg.message || null;
    const keys = collectKeys(message);
    if (!isInteresting(msg, keys)) return false;
    const ctxInfo = (message && message.messageContextInfo) || null;
    const entry = {
      at: new Date().toISOString(),
      upsertType: type || null,
      key: sanitise(msg.key || {}, 0),
      statusKind: msg.statusKind || null,
      isGroupStatus: !!msg.isGroupStatus,
      messageTimestamp: sanitise(msg.messageTimestamp, 0),
      topKeys: keys,
      messageAssociation: ctxInfo && ctxInfo.messageAssociation
        ? sanitise(ctxInfo.messageAssociation, 0) : null,
      messageContextInfoKeys: ctxInfo ? Object.keys(ctxInfo) : [],
      contextInfo: sanitise(findContextInfos(message), 0),
      // The whole sanitised message: this is the point of the tool — the
      // real child shape, with secrets/buffers already stripped above.
      message: sanitise(message, 0),
    };
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
    kept += 1;
    return true;
  } catch {
    return false; // a diagnostic must never take the bot down
  }
}

function setEnabled(on) {
  enabled = !!on;
  armedAt = enabled ? Date.now() : null;
  return enabled;
}
function isEnabled() { return enabled; }
function clear() { entries = []; seen = 0; kept = 0; }
function status() {
  return { enabled, armedAt, seen, kept, stored: entries.length, max: MAX_ENTRIES };
}
function list(n) {
  const count = Math.max(1, Math.min(MAX_ENTRIES, Number(n) || 3));
  return entries.slice(-count);
}

module.exports = { observe, setEnabled, isEnabled, clear, status, list, sanitise, MAX_ENTRIES };
