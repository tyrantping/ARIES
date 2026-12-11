'use strict';

/**
 * lib/antiGuard.js — anti-delete / anti-edit reporting.
 *
 * Mechanism (modelled on RIOT MD's Anti-Guard, reimplemented here in
 * ARIES's own modules):
 *   - Every incoming non-status message is recorded first by
 *     lib/messageStore.js (text + media descriptor, never view-once
 *     payloads) — see observeUpsertMessage(), which index.js calls from
 *     messages.upsert before command handling.
 *   - A deletion can arrive three ways and all three are handled:
 *       1. a protocolMessage REVOKE inside messages.upsert,
 *       2. Baileys' messages.delete event (handleDeleteEvent),
 *       3. a REVOKE stub (messageStubType 1) inside messages.update
 *          (handleUpdateEvent).
 *   - An edit can arrive two ways:
 *       1. a protocolMessage MESSAGE_EDIT inside messages.upsert,
 *       2. an editedMessage envelope inside messages.update
 *          (handleUpdateEvent).
 *   - When the original was cached, the report goes to the owner DM for
 *     a private chat, or to the same chat for a group, with the original
 *     text (and the media re-sent when small media bytes were cached)
 *     and who deleted/edited it. When the original was never cached,
 *     the report says plainly that it cannot be recovered — content is
 *     never invented.
 *   - The same delete/edit event arriving twice (Baileys can deliver a
 *     revoke through both upsert and messages.delete) is reported once.
 *
 * Toggle names (exact, owned by plugins/settings/antidelete.js and
 * plugins/settings/antiedit.js): 'antidelete' / 'antiedit', both
 * default OFF. No owner number is hardcoded anywhere: the owner DM is
 * resolved with auth/owner.resolveEffectiveOwnerJid (env OWNER_NUMBER
 * wins, else the auto-detected linked account).
 */

const { resolveEffectiveOwnerJid } = require('../auth/owner');
const { unwrapMessage, describeMessageContent, extractText } = require('./messageStore');

const IS_REVOKE = (t) => t === 0 || t === 'REVOKE';
const IS_EDIT = (t) => t === 14 || t === 'MESSAGE_EDIT';

// One-shot guards so the same event arriving through two Baileys paths is reported once.
const _reportedDelete = new Set(); // message id
const _reportedEdit = new Set(); // `${id}:${JSON.stringify([kind, newText])}`
const _groupNames = new Map(); // group JID -> { name, exp }

function _resetForTests() {
  _reportedDelete.clear();
  _reportedEdit.clear();
  _groupNames.clear();
}

function digitsOf(jid) {
  return String(jid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

function clock(ts) {
  try {
    return new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

async function getToggle(db, name, def) {
  try {
    if (db && typeof db.getToggle === 'function') return !!(await db.getToggle(name, def));
  } catch { /* fall through */ }
  return def;
}

function ownerJid(ctx) {
  try {
    return resolveEffectiveOwnerJid(ctx.config || {}, ctx.db) || null;
  } catch {
    return null;
  }
}

async function whereLabel(sock, chatId) {
  if (!chatId || !String(chatId).endsWith('@g.us')) return 'Private chat';
  const hit = _groupNames.get(chatId);
  if (hit && hit.exp > Date.now()) return `Group: ${hit.name}`;
  if (sock && typeof sock.groupMetadata === 'function') {
    try {
      const md = await Promise.race([
        sock.groupMetadata(chatId),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 2500)),
      ]);
      const name = md?.subject || 'Group';
      _groupNames.set(chatId, { name, exp: Date.now() + 600000 });
      return `Group: ${name}`;
    } catch { /* fall through */ }
  }
  return 'Group';
}

/**
 * Report destination: the owner DM for a private chat, the same chat
 * for a group. Returns null when no destination can be resolved
 * (private chat with no known owner).
 */
function resolveReportDest(ctx, chatId) {
  if (String(chatId || '').endsWith('@g.us')) return chatId;
  return ownerJid(ctx);
}

function whoLabel(rec) {
  const pn = digitsOf(rec.sender);
  const name = rec.senderName || 'Unknown';
  return pn ? `${name} (+${pn})` : name;
}

function getCached(store, id) {
  if (!store || !id) return null;
  try {
    if (typeof store.get === 'function') return store.get(id) || null;
  } catch { /* fall through */ }
  return null;
}

async function sendText(sock, dest, text) {
  if (!sock || typeof sock.sendMessage !== 'function' || !dest) return false;
  await sock.sendMessage(dest, { text });
  return true;
}

/** Re-send a cached record to dest under a header, or fall back to text when no media bytes were kept. */
async function deliver(sock, dest, rec, header) {
  if (rec.mediaBuffer && rec.media) {
    const caption = [header, rec.text ? `\n${rec.text}` : ''].join('');
    const mime = rec.media.mimetype || undefined;
    try {
      switch (rec.media.kind) {
        case 'image':
          await sock.sendMessage(dest, { image: rec.mediaBuffer, caption });
          return true;
        case 'video':
          await sock.sendMessage(dest, { video: rec.mediaBuffer, caption, ...(mime ? { mimetype: mime } : {}) });
          return true;
        case 'audio':
          await sock.sendMessage(dest, { text: header });
          await sock.sendMessage(dest, { audio: rec.mediaBuffer, ...(mime ? { mimetype: mime } : {}), ptt: false });
          return true;
        case 'sticker':
          await sock.sendMessage(dest, { text: header });
          await sock.sendMessage(dest, { sticker: rec.mediaBuffer });
          return true;
        case 'document':
          await sock.sendMessage(dest, { document: rec.mediaBuffer, ...(mime ? { mimetype: mime } : { mimetype: 'application/octet-stream' }), fileName: rec.media.fileName || 'file', caption });
          return true;
        default:
          break;
      }
    } catch { /* fall through to the text report below */ }
  }
  const body = rec.media
    ? `${header}\n\n[${rec.media.kind}${rec.media.fileName ? `: ${rec.media.fileName}` : ''}]${rec.text ? `\n${rec.text}` : ''}\n(⚠️ the ${rec.media.kind} itself was not kept, only its description)`
    : `${header}\n\n${rec.text || '[empty]'}`;
  return sendText(sock, dest, body);
}

async function reportDelete(ctx, store, id, chatId) {
  const dest = resolveReportDest(ctx, chatId);
  if (!dest) return false;
  const dedupeKey = `del:${id}`;
  if (_reportedDelete.has(dedupeKey)) return false;
  _reportedDelete.add(dedupeKey);
  const rec = getCached(store, id);
  const place = await whereLabel(ctx.sock, chatId);
  if (!rec) {
    return sendText(ctx.sock, dest,
      `🗑️ *Anti-delete:* a message was deleted in ${place}.\n` +
      'The original was never seen by the bot, so I cannot show what it said.');
  }
  const header = `🗑️ *Anti-delete*\n👤 ${whoLabel(rec)}\n📍 ${place}\n🕒 Sent ${clock(rec.ts)} · deleted ${clock(Date.now())}`;
  return deliver(ctx.sock, dest, rec, header);
}

async function reportEdit(ctx, store, id, chatId, newText, newKind) {
  const dest = resolveReportDest(ctx, chatId);
  if (!dest) return false;
  const rec = getCached(store, id);
  const place = await whereLabel(ctx.sock, chatId);
  if (!rec) {
    const key = `edit:${id}:${JSON.stringify([newKind || 'text', newText || ''])}`;
    if (_reportedEdit.has(key)) return false;
    _reportedEdit.add(key);
    return sendText(ctx.sock, dest,
      `✏️ *Anti-edit:* a message was edited in ${place}.\n` +
      'The original was never seen by the bot, so I cannot show what it said before.');
  }
  const original = rec.text || (rec.media ? `[${rec.media.kind} — caption was empty]` : '[non-text message]');
  const next = newText || '';
  if (next === (rec.text || '')) return false; // no visible change
  const key = `edit:${id}:${JSON.stringify([newKind || rec.kind, next])}`;
  if (_reportedEdit.has(key)) return false;
  _reportedEdit.add(key);
  const snapshot = { ...rec };
  rec.text = next; // reserve the chain BEFORE any await: a second edit compares against this one
  const out = `✏️ *Anti-edit*\n👤 ${whoLabel(snapshot)}\n📍 ${place}\n🕒 Sent ${clock(snapshot.ts)} · edited ${clock(Date.now())}\n\n*Original:*\n${original}\n\n*Edited to:*\n${next || '[empty]'}`;
  if (snapshot.media) {
    return deliver(ctx.sock, dest, { ...snapshot, text: '' }, out);
  }
  return sendText(ctx.sock, dest, out);
}

/**
 * Handle Baileys' messages.delete event.
 * `event` = { keys: [...] } or a single key, or { key, messageId, chatId, sender }.
 * Returns true when a report was sent.
 */
async function handleDeleteEvent(ctx, event, store) {
  try {
    if (!(await getToggle(ctx.db, 'antidelete', false))) return false;
    const keys = Array.isArray(event?.keys) ? event.keys
      : Array.isArray(event) ? event
      : event?.key ? [event.key]
      : event?.messageId ? [{ id: event.messageId, remoteJid: event.chatId, participant: event.sender }]
      : [];
    let sent = false;
    for (const key of keys) {
      if (!key?.id || key.remoteJid === 'status@broadcast' || key.fromMe) continue;
      const chatId = event?.chatId || key.remoteJid || '';
      if (await reportDelete(ctx, store, key.id, chatId)) sent = true;
    }
    return sent;
  } catch {
    return false;
  }
}

/** Normalise an edit event from either shape: a plain { messageId, newText } or a messages.update entry. */
function normalizeEdit(event) {
  if (!event) return null;
  // Plain shape (plugin callers): { messageId, chatId, sender, newText }.
  if (event.messageId || event.newText !== undefined) {
    return {
      id: event.messageId || (event.key && event.key.id) || '',
      chatId: event.chatId || (event.key && event.key.remoteJid) || '',
      sender: event.sender || '',
      newText: event.newText || '',
      newKind: 'text',
    };
  }
  // messages.update shape: { key, update: { message: { editedMessage: { message } } } }
  // or { key, update: { message: { protocolMessage: { editedMessage } } } }.
  const key = event.key || {};
  const updMsg = event.update?.message || {};
  const edited = updMsg.editedMessage?.message || updMsg.protocolMessage?.editedMessage || updMsg;
  if (!edited || typeof edited !== 'object') return null;
  const { content } = unwrapMessage(edited);
  const d = describeMessageContent(content);
  return {
    id: key.id || '',
    chatId: key.remoteJid || '',
    sender: key.participant || key.remoteJid || '',
    newText: d.text || extractText(content),
    newKind: d.kind || 'text',
  };
}

/**
 * Handle a message-edit event (plain shape or messages.update entry).
 * Returns true when a report was sent.
 */
async function handleEditEvent(ctx, event, store) {
  try {
    if (!(await getToggle(ctx.db, 'antiedit', false))) return false;
    const norm = normalizeEdit(event);
    if (!norm || !norm.id) return false;
    if (norm.chatId === 'status@broadcast') return false;
    return reportEdit(ctx, store, norm.id, norm.chatId, norm.newText, norm.newKind);
  } catch {
    return false;
  }
}

/**
 * Handle Baileys' messages.update events: REVOKE stubs are deletions,
 * editedMessage envelopes are edits. Safe to call alongside
 * observeUpsertMessage(); duplicates are suppressed.
 * Returns true when at least one report was sent.
 */
async function handleUpdateEvent(ctx, updates, store) {
  let sent = false;
  for (const u of Array.isArray(updates) ? updates : []) {
    try {
      const key = u?.key || {};
      if (!key.id || key.remoteJid === 'status@broadcast' || key.fromMe) continue;
      const upd = u.update || {};
      if (upd.messageStubType === 1 || upd.messageStubType === 'REVOKE') {
        if (await handleDeleteEvent(ctx, { key }, store)) sent = true;
        continue;
      }
      const edited = upd.message?.editedMessage?.message || upd.message?.protocolMessage?.editedMessage;
      if (edited) {
        if (await handleEditEvent(ctx, u, store)) sent = true;
      }
    } catch { /* one bad update never blocks the rest */ }
  }
  return sent;
}

/**
 * Observe one messages.upsert message for anti-delete / anti-edit.
 * Protocol messages (revoke / edit) are handled here and return true;
 * every other incoming message is recorded in the store (when either
 * toggle is on) and this returns false. Call from messages.upsert
 * BEFORE command handling, for every message including the owner's own
 * (protocol messages from the owner still count — they are how WhatsApp
 * delivers someone else's revoke to this device).
 */
async function observeUpsertMessage(ctx, msg, store) {
  if (!msg?.message || !msg.key?.id) return false;
  if ((msg.key.remoteJid || '') === 'status@broadcast') return false;
  const { content } = unwrapMessage(msg.message);
  const pm = content.protocolMessage;
  if (pm && pm.key?.id) {
    if (IS_REVOKE(pm.type)) {
      if (await getToggle(ctx.db, 'antidelete', false)) {
        await reportDelete(ctx, store, pm.key.id, pm.key.remoteJid || msg.key.remoteJid || '');
      }
      return true;
    }
    if (IS_EDIT(pm.type) && pm.editedMessage) {
      if (await getToggle(ctx.db, 'antiedit', false)) {
        const { content: edited } = unwrapMessage(pm.editedMessage);
        const d = describeMessageContent(edited);
        await reportEdit(ctx, store, pm.key.id, pm.key.remoteJid || msg.key.remoteJid || '', d.text || extractText(edited), d.kind);
      }
      return true;
    }
    return true; // some other protocol message: inspected, not content
  }

  // Remember incoming messages from other people for later delete/edit reports.
  if (msg.key.fromMe) return false;
  if (!(await getToggle(ctx.db, 'antidelete', false)) && !(await getToggle(ctx.db, 'antiedit', false))) return false;
  if (store && typeof store.cacheIncomingMessage === 'function') {
    store.cacheIncomingMessage(msg);
  }
  return false;
}

module.exports = {
  handleDeleteEvent,
  handleEditEvent,
  handleUpdateEvent,
  observeUpsertMessage,
  resolveReportDest,
  _resetForTests,
};
