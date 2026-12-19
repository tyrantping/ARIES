'use strict';
/**
 * lib/labResponses.js — ARIES MD 1.0.22 Phase 1 lab: tap-back proof +
 * group-history recorder (owner tools, in memory only).
 *
 * Two small jobs, nothing else:
 *   1. When the owner runs .sheettest / .loctest / .addresstest, that
 *      chat is ARMED for 10 minutes. If a selection / location /
 *      interactive answer then arrives in that chat, one plain text
 *      message in the same chat says exactly what came back — that
 *      round trip is the proof the sheet/button really works. Not
 *      armed = complete no-op. fromMe is NOT dropped: the owner taps
 *      on their own phone, so the answer is usually their own message.
 *   2. A lean in-memory ring recorder of GROUP messages seen since
 *      boot (cap 120 per group), because Baileys has no store and
 *      lib/messageStore.js only keeps text descriptors — WhatsApp's
 *      sendGroupHistory needs the full WAMessage objects. View-once,
 *      protocol and reaction messages are never recorded. Nothing is
 *      written to disk; a restart empties it, which .sharehistory
 *      says honestly instead of pretending to have history.
 *
 * observe() never throws.
 */

const ARM_MS = 10 * 60 * 1000;
const MAX_PER_GROUP = 120;
const MAX_GROUPS = 40;
const REPORT_COOLDOWN_MS = 2000;

const armed = new Map(); // `${chatId}|${kind}` -> { chatId, kind, expires, messageId }
const groups = new Map(); // groupJid -> [WAMessage] oldest first
const reportedIds = new Set();
const lastReportAt = new Map(); // chatId -> ts

function arm(chatId, kind, meta) {
  if (!chatId || !kind) return null;
  const entry = {
    chatId, kind,
    expires: Date.now() + ARM_MS,
    messageId: (meta && meta.messageId) || null,
  };
  armed.set(`${chatId}|${kind}`, entry);
  return entry;
}

function armedFor(chatId, kind) {
  const e = armed.get(`${chatId}|${kind}`);
  if (!e) return null;
  if (e.expires <= Date.now()) { armed.delete(`${chatId}|${kind}`); return null; }
  return e;
}

function isArmed(chatId, kind) { return !!armedFor(chatId, kind); }

/* --------------------------- group recorder --------------------------- */

const VIEW_ONCE_KEYS = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];

function contentOf(msg) {
  let m = (msg && msg.message) || {};
  for (let i = 0; i < 6; i++) {
    const w = ['ephemeralMessage', 'deviceSentMessage', 'documentWithCaptionMessage']
      .find((k) => m && m[k] && m[k].message);
    if (!w) break;
    m = m[w].message;
  }
  return m || {};
}

function recordable(msg) {
  const key = (msg && msg.key) || {};
  if (!key.id || !String(key.remoteJid || '').endsWith('@g.us')) return false;
  if (!msg.message) return false;
  const c = contentOf(msg);
  if (VIEW_ONCE_KEYS.some((k) => c[k] || (msg.message && msg.message[k]))) return false;
  if (c.protocolMessage || c.reactionMessage) return false;
  for (const k of ['imageMessage', 'videoMessage', 'audioMessage']) {
    if (c[k] && c[k].viewOnce) return false;
  }
  return true;
}

function record(msg) {
  if (!recordable(msg)) return false;
  const jid = msg.key.remoteJid;
  let list = groups.get(jid);
  if (!list) {
    if (groups.size >= MAX_GROUPS) groups.delete(groups.keys().next().value);
    list = [];
    groups.set(jid, list);
  }
  if (list.some((m) => m.key && m.key.id === msg.key.id)) return false;
  // Baileys' history selection drops messages with no / future
  // timestamp. A live message should carry one; if it does not, the
  // moment we saw it is the honest fallback (copy, never mutate).
  const stored = msg.messageTimestamp
    ? msg
    : { ...msg, messageTimestamp: Math.floor(Date.now() / 1000) };
  list.push(stored);
  if (list.length > MAX_PER_GROUP) list.splice(0, list.length - MAX_PER_GROUP);
  return true;
}

function groupMessages(jid) { return [...(groups.get(jid) || [])]; }
function groupCount(jid) { return (groups.get(jid) || []).length; }

/* ---------------------------- tap-back proof --------------------------- */

function interactiveResponse(msg) {
  try {
    const { getInteractiveResponse } = require('@whiskeysockets/baileys');
    if (typeof getInteractiveResponse === 'function') return getInteractiveResponse(msg) || null;
  } catch { /* fall through */ }
  return null;
}

function shortJson(v) {
  if (v === undefined || v === null) return '(none)';
  let s;
  try { s = typeof v === 'string' ? v : JSON.stringify(v); } catch { s = String(v); }
  if (!s) return '(empty)';
  return s.length > 500 ? `${s.slice(0, 500)}…<${s.length} chars>` : s;
}

function mayReport(chatId, id) {
  if (id && reportedIds.has(id)) return false;
  const last = lastReportAt.get(chatId) || 0;
  if (Date.now() - last < REPORT_COOLDOWN_MS) return false;
  if (id) {
    reportedIds.add(id);
    if (reportedIds.size > 300) reportedIds.delete(reportedIds.values().next().value);
  }
  lastReportAt.set(chatId, Date.now());
  return true;
}

/**
 * Observe one upsert message. Records group messages always (in
 * memory, capped); reports a tap-back only when that chat+kind is
 * armed and the upsert is live ('notify' when the type is known).
 * Returns a short tag of what it did, for tests. Never throws.
 */
async function observe(sock, msg, opts) {
  try {
    opts = opts || {};
    if (!msg || typeof msg !== 'object' || !msg.key) return null;
    record(msg);
    if (opts.type && opts.type !== 'notify') return null;
    const chatId = msg.key.remoteJid;
    if (!chatId || chatId === 'status@broadcast') return null;
    const sheet = armedFor(chatId, 'sheet');
    const location = armedFor(chatId, 'location');
    const address = armedFor(chatId, 'address');
    if (!sheet && !location && !address) return null;
    if (!sock || typeof sock.sendMessage !== 'function') return null;

    const content = contentOf(msg);
    const loc = content.locationMessage || content.liveLocationMessage;
    if (location && loc && (loc.degreesLatitude !== undefined || loc.degreesLongitude !== undefined)) {
      if (!mayReport(chatId, msg.key.id)) return null;
      const lat = Number(loc.degreesLatitude);
      const lon = Number(loc.degreesLongitude);
      await sock.sendMessage(chatId, {
        text: '🧪✅ Location received — the Send location button round trip works.\n'
          + `Pin: ${Number.isFinite(lat) ? lat.toFixed(5) : loc.degreesLatitude}, ${Number.isFinite(lon) ? lon.toFixed(5) : loc.degreesLongitude}`
          + `${loc.name ? `\nName: ${loc.name}` : ''}${loc.address ? `\nAddress: ${loc.address}` : ''}\n`
          + `From: ${msg.key.fromMe ? 'your own phone' : (msg.key.participant || chatId)} · live: ${content.liveLocationMessage ? 'yes' : 'no'}\n`
          + '📸 Screenshot this together with the pin above it.',
      });
      return 'location';
    }

    if (sheet || address) {
      const res = interactiveResponse(msg);
      if (!res) return null;
      if (!mayReport(chatId, msg.key.id)) return null;
      // Do not hard-assert the flow name: WhatsApp may name the answer
      // differently than the request. Print what really came back.
      const picked = res.id || res.title || res.text || '(no id/text — see params)';
      await sock.sendMessage(chatId, {
        text: `🧪✅ Tap received — the ${sheet ? 'sheet / list' : 'address'} round trip works.\n`
          + `You picked: ${picked}\n`
          + `Type: ${res.type || '(none)'} · name: ${res.name || '(none)'} · id: ${res.id || '(none)'}\n`
          + `Text: ${res.text || res.title || '(none)'}${res.description ? `\nDescription: ${res.description}` : ''}\n`
          + `Params: ${shortJson(res.params !== undefined ? res.params : res.paramsJson)}\n`
          + `Answering message: ${res.quotedId || '(not quoted)'} · from: ${msg.key.fromMe ? 'your own phone' : (msg.key.participant || chatId)}\n`
          + '📸 Screenshot this — the id above is what a real tappable menu would act on.',
      });
      return sheet ? 'sheet' : 'address';
    }
    return null;
  } catch {
    return null; // a lab observer must never take the bot down
  }
}

function _resetForTests() {
  armed.clear(); groups.clear(); reportedIds.clear(); lastReportAt.clear();
}

module.exports = {
  arm, isArmed, observe, record, groupMessages, groupCount,
  ARM_MS, MAX_PER_GROUP, REPORT_COOLDOWN_MS, _resetForTests,
};
