'use strict';
/**
 * ARIES MD — .viewoncewatch on|off
 *
 * HONEST view-once handling. There is no code that can force WhatsApp to
 * hand over view-once media it has chosen to withhold: since late 2026
 * WhatsApp withholds view-once media from web-class linked devices, and
 * the media payload simply never arrives. This plugin does not pretend
 * otherwise.
 *
 * What it does when ON: index.js watches for the OWNER replying to, or
 * reacting to, a view-once message (the dual trigger) and calls
 * handleViewOnceEvent(ctx, event) below. That helper then:
 *   - if the media payload WAS provided with the event, forwards it to
 *     the owner; or
 *   - if the media was unavailable, notifies the owner plainly:
 *     "the media payload was unavailable — WhatsApp withholds view-once
 *     media from web-class linked devices and it cannot be recovered
 *     by code" — plus a second-chance hint to try .vv on the quoted
 *     message, which sometimes works when WhatsApp still has the
 *     payload.
 *
 * Dedupe (1.0.7, RIOT's once(key) reimplemented): the "could not be
 * recovered" notification is sent AT MOST ONCE per view-once message
 * id, no matter how many times the owner replies/reacts to it or how
 * many times Baileys re-delivers the same trigger. Repeat triggers
 * only log. The outcome of each id is recorded (see getOutcome), so
 * an explicit .vv for the same id can answer with one short line
 * instead of the full lecture.
 *
 * event shape: { chatId, sender, messageId, source?: 'reply'|'reaction'|'arrival',
 *   mediaBuffer?, mimetype?, mediaType?: 'image'|'video'|'audio', caption? }
 */

const logger = require('../../lib/logger');

// messageId -> { outcome: 'forwarded'|'unavailable', source, chatId, at }
// Bounded: only the most recent 500 ids are kept.
const notified = new Map();
const NOTIFIED_MAX = 500;

/** Outcome record for one view-once message id, or null if never notified. */
function getOutcome(messageId) {
  if (!messageId) return null;
  return notified.get(String(messageId)) || null;
}

function recordOutcome(messageId, outcome, source, chatId) {
  if (!messageId) return;
  notified.set(String(messageId), { outcome, source: source || 'unknown', chatId: chatId || null, at: Date.now() });
  if (notified.size > NOTIFIED_MAX) {
    const first = notified.keys().next().value;
    notified.delete(first);
  }
}

/** Test helper: clear the dedupe/outcome record. */
function _resetForTests() {
  notified.clear();
}

async function getToggle(ctx, name, def) {
  try {
    if (ctx.db && typeof ctx.db.getToggle === 'function') return !!(await ctx.db.getToggle(name, def));
  } catch (_) {}
  return def;
}
async function setToggle(ctx, name, val) {
  try {
    if (ctx.db && typeof ctx.db.setToggle === 'function') { await ctx.db.setToggle(name, val); return true; }
  } catch (_) {}
  return false;
}

function ownerJid(ctx) {
  // Effective owner: env OWNER_NUMBER wins, else the auto-detected
  // linked account stored in the DB.
  try {
    const { resolveEffectiveOwnerJid } = require('../../auth/owner');
    const jid = resolveEffectiveOwnerJid(ctx.config || {}, ctx.db);
    if (jid) return jid;
  } catch (_) {}
  const cfg = ctx.config || {};
  const num = String(cfg.OWNER_NUMBER || process.env.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
  return num ? num + '@s.whatsapp.net' : null;
}

const UNAVAILABLE_LINE =
  'The media payload was unavailable — WhatsApp withholds view-once media from web-class linked devices and it cannot be recovered by code.';

// Second chance: .vv downloads directly from the quoted message and
// sometimes works when WhatsApp still has the payload (a chance, not a
// guarantee — the honest limit above still applies).
const VV_HINT =
  'Try replying .vv to the view-once message — it downloads directly from the quoted message and sometimes works when WhatsApp still has the payload.';

/**
 * Called by index.js when the owner replies/reacts to a view-once message.
 * Forwards the media when it was actually provided; otherwise tells the
 * owner plainly that it was unavailable. Returns 'forwarded',
 * 'unavailable', 'duplicate' (already notified for this message id —
 * log only, no repeat message), 'off' or 'error'.
 * Every notification (and every deduped repeat) logs its trigger
 * source + message id, so the console shows exactly why it fired.
 */
async function handleViewOnceEvent(ctx, event) {
  try {
    if (!(await getToggle(ctx, 'viewoncewatch', true))) return 'off';
    const owner = ownerJid(ctx);
    if (!owner) return 'error';
    const chatId = (event && event.chatId) || ctx.chatId;
    const messageId = (event && (event.messageId || event.stanzaId || event.id)) || null;
    const source = (event && event.source) || 'unknown';
    const buf = event && event.mediaBuffer;
    if (buf && Buffer.isBuffer(buf) && buf.length > 0) {
      const type = (event && event.mediaType) || 'image';
      const caption = '👁️ View-once media (via watch): ' + ((event && event.caption) || '');
      if (type === 'video') {
        await ctx.sock.sendMessage(owner, { video: buf, mimetype: (event && event.mimetype) || 'video/mp4', caption });
      } else if (type === 'audio') {
        await ctx.sock.sendMessage(owner, { audio: buf, mimetype: (event && event.mimetype) || 'audio/mpeg' });
      } else {
        await ctx.sock.sendMessage(owner, { image: buf, caption });
      }
      if (messageId) recordOutcome(messageId, 'forwarded', source, chatId);
      try { logger.info('viewonce', `notify source=${source} id=${messageId || '?'} outcome=forwarded chat=${chatId || '?'}`); } catch (_) {}
      if (chatId && chatId !== owner) {
        try { await ctx.sock.sendMessage(chatId, { text: '✅ View-once media forwarded to the owner.' }); } catch (_) {}
      }
      return 'forwarded';
    }
    // Dedupe: this id was already answered once — never send the
    // lecture again, whatever the trigger (repeat reply, reaction
    // after a reply, or a re-delivered trigger). Log only.
    if (messageId && notified.has(String(messageId))) {
      try { logger.info('viewonce', `notify skipped (duplicate) source=${source} id=${messageId} outcome=${notified.get(String(messageId)).outcome}`); } catch (_) {}
      return 'duplicate';
    }
    await ctx.sock.sendMessage(owner, {
      text:
        '👁️ *View-once watch:* you replied/reacted to a view-once message in ' + (chatId || 'a chat') + ', but it could not be recovered.\n\n' + UNAVAILABLE_LINE + '\n\n' + VV_HINT,
    });
    if (messageId) recordOutcome(messageId, 'unavailable', source, chatId);
    try { logger.info('viewonce', `notify source=${source} id=${messageId || '?'} outcome=unavailable chat=${chatId || '?'}`); } catch (_) {}
    return 'unavailable';
  } catch (_) {
    return 'error';
  }
}

const plugin = {
  name: 'viewoncewatch',
  category: 'settings',
  commands: ['viewoncewatch'],
  aliases: {},
  description: 'Watch for your reply/reaction to a view-once message and report whether its media was recoverable. Usage: .viewoncewatch on|off',
  execute: async (ctx) => {
    try {
      const arg = ((ctx.args && ctx.args[0]) || '').toLowerCase();
      if (arg !== 'on' && arg !== 'off') {
        const cur = await getToggle(ctx, 'viewoncewatch', true);
        await ctx.reply(
          '👁️ *View-once watch:* ' + (cur ? 'ON' : 'OFF') + '\n\n' +
          'Usage: .viewoncewatch on|off\n\n' +
          'When ON, replying or reacting to a view-once message makes the bot report whether its media was recoverable. ' +
          'Honest limit: if WhatsApp withheld the media payload (as it does for web-class linked devices), no code can recover it — the bot will say so instead of faking a result. ' +
          'Use .vv (owner only) to try a direct quoted download.'
        );
        return;
      }
      await setToggle(ctx, 'viewoncewatch', arg === 'on');
      await ctx.reply(
        arg === 'on'
          ? '✅ View-once watch is now ON. Reply or react to a view-once message and I will report whether its media was recoverable.\n\nNote: if WhatsApp withheld the media, I will tell you plainly — it cannot be recovered by code.'
          : '❌ View-once watch is now OFF.'
      );
    } catch (err) {
      try { await ctx.reply('❌ Could not change the view-once watch setting.'); } catch (_) {}
    }
  },
};

plugin.handleViewOnceEvent = handleViewOnceEvent;
plugin.getOutcome = getOutcome;
plugin._resetForTests = _resetForTests;
module.exports = plugin;
