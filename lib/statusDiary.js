'use strict';
/** 1.0.23 Phase 2: in-memory own-status + channel diary since boot.
 * Only events WhatsApp actually delivers: status receipts, status
 * reactions, DM replies quoting status, newsletter view/reaction.
 * Read-receipts-off viewers stay hidden — never claimed otherwise.
 * Nothing on disk; restart clears. Never throws. */
const bootAt = Date.now();
let views = [], reactions = [], replies = [], channel = {};
const cap = (a) => { if (a.length > 500) a.splice(0, a.length - 500); };
function observeReceipts(list) { try { for (const u of list || []) {
  if (!u || !u.key || u.key.remoteJid !== 'status@broadcast') continue;
  const r = u.receipt || {};
  views.push({ id: u.key.id || '?', user: r.userJid || r.user || u.key.participant || 'unknown',
    at: Number(r.receiptTimestamp || r.readTimestamp || 0) * 1000 || Date.now() });
 } cap(views); } catch {} }
function observeReactions(list) { try { for (const x of list || []) {
  const key = x.key || (x.reaction && x.reaction.key) || {};
  if (key.remoteJid !== 'status@broadcast') continue;
  reactions.push({ id: key.id || '?', user: key.participant || x.participant || 'unknown',
    text: (x.reaction && x.reaction.text) || '', at: Date.now() });
 } cap(reactions); } catch {} }
function observeMessage(msg) { try {
  const m = (msg && msg.message) || {};
  for (const v of Object.values(m)) {
    const c = v && v.contextInfo;
    if (c && (c.remoteJid === 'status@broadcast' || c.statusAttributionType != null)) {
      replies.push({ user: (msg.key && (msg.key.participant || msg.key.remoteJid)) || 'unknown', at: Date.now() });
      cap(replies); return;
    }
  }
} catch {} }
function observeNewsletter(kind, e) { try { if (!e || !e.id) return;
  const c = channel[e.id] = channel[e.id] || { views: {}, reactions: {} };
  if (kind === 'view') c.views[e.server_id] = e.count;
  else if (e.reaction) c.reactions[`${e.server_id}:${e.reaction.code || ''}`] = e.reaction.removed ? 0 : (e.reaction.count || 0);
} catch {} }
module.exports = { observeReceipts, observeReactions, observeMessage, observeNewsletter,
  snapshot: () => ({ bootAt, views: [...views], reactions: [...reactions], replies: [...replies], channel }),
  _reset: () => { views = []; reactions = []; replies = []; channel = {}; } };
