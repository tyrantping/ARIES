'use strict';
/**
 * lib/voAutoTest.js — ARIES 1.0.29 VOTEST (TEST ONLY, removable).
 *
 * Official Baileys only. No identity spoofing, no fork, no placeholder
 * resend. On DM arrival of a view-once image/video/audio:
 *   - payload really delivered (non-empty mediaKey + url/directPath,
 *     no view_once_unavailable stub) -> downloadMediaMessage + forward
 *     to owner DM with prefix;
 *   - withheld / empty key / stub -> one owner DM: open on your phone.
 * DM only (groups/status/newsletter ignored), own messages ignored,
 * dedupe by chat+message id, media never stored (buffer is transient),
 * fail-soft: never throws into message handling.
 * Remove: redeploy the 1.0.26 zip (session/data preserved by updater).
 */
const logger = require('./logger');

const WRAPPERS = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];
const MEDIA = ['imageMessage', 'videoMessage', 'audioMessage'];
const seen = new Map(); // chat|id -> outcome, bounded
const SEEN_MAX = 500;
const counts = { seen: 0, delivered: 0, withheld: 0, forwarded: 0, failed: 0, duplicates: 0, ignored: 0, replyAttempts: 0, rawDms: 0 };
const lastEvents = []; // {at,type,outcome,from} — no media, no caption
const LAST_MAX = 10;
const rawEvents = []; // last 10 incoming DM shapes — keys/stub names only, NO content/captions/keys/media

const OUTER_WRAPPERS = ['ephemeralMessage', 'deviceSentMessage', 'documentWithCaptionMessage'];
function unwrapOuter(m, depth) {
  let cur = m;
  for (let i = 0; i < (depth || 4) && cur; i++) {
    const w = OUTER_WRAPPERS.find((k) => cur[k] && cur[k].message);
    if (!w) break;
    cur = cur[w].message;
  }
  return cur;
}
const VO_STUB_PARAMS = ['view_once_unavailable', 'view_once_unavailable_fanout', 'view_once'];
function stubParams(msg) {
  const stub = (msg && msg.messageStubParameters) || [];
  return Array.isArray(stub) ? stub.map(String) : [];
}
function isStubOnlyViewOnce(msg) {
  // 1.0.29 ROOT CAUSE: Baileys 7.2.4 decode-wa-message.js — a view-once
  // WhatsApp withholds from this linked device arrives as a stanza with
  // <unavailable type="view_once"> and NO <enc>, so fullMessage.message
  // stays undefined and only key.isViewOnce=true is set (explicitly no
  // CIPHERTEXT stub). 1.0.27/1.0.28 required msg.message, so Seen could
  // never move for a withheld view-once. This is that shape.
  if (!msg || msg.message) return false;
  if (msg.key && msg.key.isViewOnce) return true;
  return stubParams(msg).some((x) => VO_STUB_PARAMS.includes(x));
}
function extract(msg) {
  try {
    if (isStubOnlyViewOnce(msg)) {
      return { wrapperKey: null, wrapper: null, inner: null, media: null, type: 'media', mimetype: null, stubOnly: true };
    }
    // 1.0.28: view-once can arrive nested inside ephemeralMessage
    // (disappearing-messages chats) etc. 1.0.27 only checked the top
    // level, so such arrivals were invisible to counters/forwarding
    // while the quoted-reply path still recognised them.
    const m = unwrapOuter(msg && msg.message);
    if (!m) return null;
    for (const w of WRAPPERS) {
      if (!m[w]) continue;
      const inner = unwrapOuter(m[w].message || m[w]);
      for (const t of MEDIA) {
        if (inner && inner[t]) {
          return { wrapperKey: w, wrapper: m[w], inner, media: inner[t], type: t.replace('Message', ''), mimetype: inner[t].mimetype || null };
        }
      }
      return { wrapperKey: w, wrapper: m[w], inner, media: null, type: 'image', mimetype: null };
    }
    // Bare media node explicitly flagged viewOnce (older shape).
    for (const t of MEDIA) {
      if (m[t] && m[t].viewOnce) {
        return { wrapperKey: null, wrapper: m, inner: m, media: m[t], type: t.replace('Message', ''), mimetype: m[t].mimetype || null };
      }
    }
    return null;
  } catch { return null; }
}

function hasBytes(v) {
  if (!v) return false;
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return v.length > 0;
  if (typeof v === 'string') return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return false;
}

/** 'delivered' only when WhatsApp actually sent key + locator. */
function classify(msg, found) {
  const stub = (msg && msg.messageStubParameters) || [];
  if (stubParams(msg).some((x) => VO_STUB_PARAMS.includes(x))) return 'withheld';
  if (found && found.stubOnly) return 'withheld';
  const media = found && found.media;
  if (!media) return 'withheld';
  if (!hasBytes(media.mediaKey)) return 'withheld';
  if (!media.url && !media.directPath) return 'withheld';
  return 'delivered';
}

function isDm(jid) {
  return typeof jid === 'string' && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'));
}
function label(jid) {
  const d = String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
  if (!d) return String(jid || 'unknown');
  return String(jid).endsWith('@lid') ? `LID ${d}` : `+${d}`;
}
function record(type, outcome, from) {
  lastEvents.unshift({ at: new Date().toISOString(), type, outcome, from: label(from) });
  if (lastEvents.length > LAST_MAX) lastEvents.length = LAST_MAX;
}
function remember(key, outcome) {
  seen.set(key, outcome);
  if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value);
}
function hasSeen(chatId, id) {
  if (!id) return false;
  if (chatId && seen.has(`${chatId}|${id}`)) return true;
  for (const k of seen.keys()) if (k.endsWith(`|${id}`)) return true;
  return false;
}
function isOn(db) {
  try { return !db || typeof db.getToggle !== 'function' ? true : db.getToggle('voauto', true) !== false; }
  catch { return true; }
}

function jidType(jid) {
  const j = String(jid || '');
  if (j.endsWith('@lid')) return 'lid';
  if (j.endsWith('@s.whatsapp.net')) return 'pn';
  if (j.endsWith('@g.us')) return 'group';
  if (j === 'status@broadcast') return 'status';
  if (j.endsWith('@newsletter')) return 'newsletter';
  return 'other';
}
const STUB_TYPE_NAMES = { 0: 'UNKNOWN', 1: 'REVOKE', 2: 'CIPHERTEXT', 3: 'FUTUREPROOF' };
function wrapperKeys(msg) {
  const out = [];
  let cur = msg && msg.message;
  for (let i = 0; i < 5 && cur && typeof cur === 'object'; i++) {
    const w = [...OUTER_WRAPPERS, ...WRAPPERS].find((k) => cur[k]);
    if (!w) break;
    out.push(w);
    cur = cur[w] && cur[w].message;
  }
  return out;
}
/** 1.0.29 diagnostic: record the SHAPE of every incoming DM (no content). */
function observeRaw(msg) {
  try {
    if (!msg || !msg.key || !isDm(msg.key.remoteJid)) return null;
    counts.rawDms += 1;
    const ev = {
      at: new Date().toISOString(),
      jidType: jidType(msg.key.remoteJid),
      fromMe: !!msg.key.fromMe,
      isViewOnce: !!(msg.key && msg.key.isViewOnce),
      keys: msg.message && typeof msg.message === 'object' ? Object.keys(msg.message).slice(0, 6) : ['(no message body)'],
      wrappers: wrapperKeys(msg),
      stubType: msg.messageStubType == null ? null
        : (STUB_TYPE_NAMES[msg.messageStubType] || String(msg.messageStubType)),
      // Names only: known tokens pass, anything else (error text etc.) redacted.
      stubParams: stubParams(msg).map((x) => (/^[a-z][a-z0-9_]{2,40}$/.test(x) ? x : '(redacted)')),
    };
    rawEvents.unshift(ev);
    if (rawEvents.length > LAST_MAX) rawEvents.length = LAST_MAX;
    return ev;
  } catch { return null; }
}

async function handleArrival(sock, msg, deps) {
  try {
    const { config, db } = deps || {};
    if (!msg || !msg.key) return null; // 1.0.29: stub-only withheld VO has no msg.message
    const found = extract(msg);
    if (!found) return null;
    const chatId = msg.key.remoteJid;
    // DM only, never own/owner-DM echoes: fromMe covers bot-sent and
    // phone-sent own messages, so forwarded media cannot retrigger.
    if (msg.key.fromMe || !isDm(chatId)) { counts.ignored += 1; return 'ignored'; }
    if (!isOn(db)) return 'off';
    const id = msg.key.id || '';
    const dedupeKey = `${chatId}|${id}`;
    if (id && seen.has(dedupeKey)) { counts.duplicates += 1; return 'duplicate'; }
    if (id) remember(dedupeKey, 'pending');
    const sender = msg.key.participant || chatId;
    let ownerJid = null;
    try { ownerJid = require('../auth/owner').resolveEffectiveOwnerJid(config || {}, db); } catch { /* below */ }
    if (!ownerJid) { counts.seen += 1; counts.failed += 1; record(found.type, 'failed-no-owner', sender); return 'failed'; }
    if (chatId === ownerJid) { counts.ignored += 1; return 'ignored'; }
    counts.seen += 1;

    const verdict = classify(msg, found);
    if (verdict === 'withheld') {
      counts.withheld += 1;
      record(found.type, 'withheld', sender);
      if (id) remember(dedupeKey, 'withheld');
      try {
        await sock.sendMessage(ownerJid, { text:
          `👁️ *View-once watch (1.0.29 test):* view-once ${found.type} from ${label(sender)} — open it on your phone.\n\n` +
          'WhatsApp withheld the media from this linked device (empty payload), so there is nothing for the bot to download or forward. ' +
          'Official Baileys only — no identity spoofing. Check .vodiag for counts.' });
      } catch (err) { counts.failed += 1; logger.warn('voauto', `Withheld DM failed: ${err.message}`); }
      logger.info('voauto', `withheld type=${found.type} id=${id || '?'}`);
      return 'withheld';
    }

    counts.delivered += 1;
    let buf = null;
    try {
      if (!sock || typeof sock.downloadMediaMessage !== 'function') throw new Error('downloadMediaMessage unavailable');
      const out = await sock.downloadMediaMessage({ key: msg.key, message: msg.message }, 'buffer');
      if (Buffer.isBuffer(out) && out.length) buf = out;
      else if (out && out.length) buf = Buffer.from(out);
    } catch (err) {
      counts.failed += 1;
      record(found.type, 'failed-download', sender);
      if (id) remember(dedupeKey, 'failed');
      logger.warn('voauto', `Download failed: ${err.message}`);
      try { await sock.sendMessage(ownerJid, { text: `👁️ View-once ${found.type} from ${label(sender)} was delivered to the bot but the download failed (${err.message}). Open it on your phone. (.vodiag for counts)` }); } catch { /* fail soft */ }
      return 'failed';
    }
    if (!buf) {
      counts.failed += 1; record(found.type, 'failed-empty', sender);
      if (id) remember(dedupeKey, 'failed');
      return 'failed';
    }
    const caption = `[View Once Auto-Forward] ${found.type} from ${label(sender)}` +
      (found.media.caption ? `\n${found.media.caption}` : '');
    try {
      if (found.type === 'video') await sock.sendMessage(ownerJid, { video: buf, mimetype: found.mimetype || 'video/mp4', caption });
      else if (found.type === 'audio') await sock.sendMessage(ownerJid, { audio: buf, mimetype: found.mimetype || 'audio/ogg; codecs=opus', ptt: !!found.media.ptt });
      else await sock.sendMessage(ownerJid, { image: buf, caption });
    } catch (err) {
      counts.failed += 1; record(found.type, 'failed-forward', sender);
      if (id) remember(dedupeKey, 'failed');
      logger.warn('voauto', `Forward failed: ${err.message}`);
      return 'failed';
    } finally { buf = null; }
    counts.forwarded += 1;
    record(found.type, 'forwarded', sender);
    if (id) remember(dedupeKey, 'forwarded');
    logger.info('voauto', `forwarded type=${found.type} id=${id || '?'}`);
    return 'forwarded';
  } catch (err) {
    try { logger.error('voauto', `Arrival handling failed: ${err.message}`); } catch { /* never crash */ }
    return 'failed';
  }
}

/** 1.0.28: reply/react triggers counted separately from arrivals. */
function noteReplyAttempt(chatId, outcome) {
  counts.replyAttempts += 1;
  record('reply', outcome || 'attempt', chatId);
  return counts.replyAttempts;
}

function diagText(db) {
  const lines = [
    '👁️ *View-once auto-forward — 1.0.29 TEST*',
    `Status: ${isOn(db) ? 'ON' : 'OFF'}  (.voauto on|off)`,
    'Scope: DM only · official Baileys 7.2.4 · no media stored',
    '',
    `Seen: ${counts.seen}`,
    `Delivered to bot: ${counts.delivered}`,
    `Withheld by WhatsApp: ${counts.withheld}`,
    `Forwarded to owner: ${counts.forwarded}`,
    `Failed: ${counts.failed}`,
    `Duplicates skipped: ${counts.duplicates}`,
    `Ignored (own/group/status): ${counts.ignored}`,
    `Reply/react attempts (separate from arrivals): ${counts.replyAttempts}`,
    `Raw DMs seen this boot: ${counts.rawDms}`,
  ];
  if (lastEvents.length) {
    lines.push('', '*Last events:*');
    for (const e of lastEvents) lines.push(`• ${e.at.slice(11, 19)} UTC ${e.type} → ${e.outcome} (from ${e.from})`);
  } else lines.push('', 'No view-once seen yet this boot. Send one from another number (DM) to test.');
  if (rawEvents.length) {
    lines.push('', '*Raw DM arrivals (shape only, no content):*');
    for (const e of rawEvents) {
      lines.push(`• ${e.at.slice(11, 19)} UTC ${e.jidType} fromMe=${e.fromMe ? 1 : 0}${e.isViewOnce ? ' isViewOnce=1' : ''} keys=[${e.keys.join(',')}]` +
        (e.wrappers.length ? ` wrappers=[${e.wrappers.join('>')}]` : '') +
        (e.stubType ? ` stubType=${e.stubType}` : '') +
        (e.stubParams.length ? ` stubParams=[${e.stubParams.join(',')}]` : ''));
    }
  }
  lines.push('', 'Remove test: redeploy ARIES 1.0.26 FULL zip.');
  return lines.join('\n');
}

function _resetForTests() {
  seen.clear(); lastEvents.length = 0; rawEvents.length = 0;
  for (const k of Object.keys(counts)) counts[k] = 0;
}

module.exports = { extract, classify, handleArrival, diagText, hasSeen, isOn, counts, noteReplyAttempt, observeRaw, rawEvents, isStubOnlyViewOnce, _resetForTests };
