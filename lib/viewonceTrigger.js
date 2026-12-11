'use strict';

/**
 * lib/viewonceTrigger.js — view-once arrival + owner reply/reaction trigger.
 *
 * Extracted from index.js so it can be unit-tested without booting the bot.
 *   extractViewOnce(msg)        — unwrap a view-once message
 *   tryDownloadViewOnce(sock, wrapper) — download its media (Buffer|null)
 *   upsertViewOnce(sock, msg, deps)    — arrival auto-forward + reply trigger
 *   cache / cacheViewOnce       — recent view-once messages by id (reactions)
 *
 * Rules (honest by design):
 *   - A reply needs NO prefix and NO command: any text/emoji/sticker reply
 *     quoting a view-once message, from the effective owner, with the
 *     'viewoncewatch' toggle ON, triggers the attempt.
 *   - If WhatsApp withheld the payload, the owner is told plainly it was
 *     unavailable — never a fake file, never a guaranteed-recovery claim.
 *   - Arrival auto-forward only forwards when a payload is actually
 *     present; otherwise it only logs (no owner spam on every arrival).
 */

const logger = require('./logger');
const permissions = require('./permissions');
const commandHandler = require('./commandHandler');

const cache = new Map();
const CACHE_MAX = 50;
function cacheViewOnce(id, entry) {
  if (!id) return;
  cache.set(id, entry);
  if (cache.size > CACHE_MAX) {
    const first = cache.keys().next().value;
    cache.delete(first);
  }
}

/** Unwrap a view-once message: { wrapper, inner, media, type, mimetype } or null. */
function extractViewOnce(msg) {
  try {
    const m = msg && msg.message;
    if (!m) return null;
    const wrapper = m.viewOnceMessage || m.viewOnceMessageV2;
    if (!wrapper) return null;
    const inner = wrapper.message || wrapper;
    for (const t of ['imageMessage', 'videoMessage', 'audioMessage']) {
      if (inner && inner[t]) {
        return {
          wrapper,
          inner,
          media: inner[t],
          type: t.replace('Message', ''),
          mimetype: inner[t].mimetype || null,
        };
      }
    }
    return { wrapper, inner, media: null, type: 'image', mimetype: null };
  } catch {
    return null;
  }
}

/**
 * Extract a view-once message from a quoted message. The quoted message
 * may be:
 *   - the full view-once message ({ viewOnceMessage / viewOnceMessageV2 })
 *   - the wrapper itself ({ message: { imageMessage } }) — i.e. the
 *     viewOnceMessage object without its outer key
 *   - the inner media message itself ({ imageMessage } / { videoMessage })
 * Try each shape in turn; returns null when none matches.
 */
function extractQuotedViewOnce(quotedMessage) {
  if (!quotedMessage) return null;
  return (
    extractViewOnce({ message: quotedMessage }) ||
    extractViewOnce({ message: { viewOnceMessage: quotedMessage } }) ||
    extractViewOnce({ message: { viewOnceMessageV2: quotedMessage } }) ||
    extractViewOnce({ message: { viewOnceMessage: { message: quotedMessage } } }) ||
    extractViewOnce({ message: { viewOnceMessageV2: { message: quotedMessage } } })
  );
}
function messageContextInfo(msg) {
  const m = (msg && msg.message) || {};
  for (const t of ['extendedTextMessage', 'imageMessage', 'videoMessage', 'stickerMessage', 'documentMessage', 'audioMessage']) {
    if (m[t] && m[t].contextInfo) return m[t].contextInfo;
  }
  return null;
}

/** Try to download view-once media from its wrapper. Returns Buffer or null. Never throws. */
async function tryDownloadViewOnce(sock, wrapper) {
  if (!wrapper) return null;
  const inner = wrapper.message || wrapper;
  let media = null;
  let type = null;
  for (const t of ['imageMessage', 'videoMessage', 'audioMessage']) {
    if (inner && inner[t]) { media = inner[t]; type = t.replace('Message', ''); break; }
  }
  if (!media) return null;
  try {
    const baileys = require('@whiskeysockets/baileys');
    if (typeof baileys.downloadContentFromMessage === 'function') {
      const stream = await baileys.downloadContentFromMessage(media, type);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (buf && buf.length) return buf;
    }
  } catch { /* fall through to the socket helper */ }
  try {
    if (sock && typeof sock.downloadMediaMessage === 'function') {
      const out = await sock.downloadMediaMessage({ message: wrapper });
      if (Buffer.isBuffer(out) && out.length) return out;
      if (out && out.length) return Buffer.from(out);
    }
  } catch { /* unavailable */ }
  return null;
}

/**
 * View-once handling for messages.upsert, run BEFORE command handling:
 *  - Arrival: the message itself is view-once → cache it; try to download
 *    immediately and forward to the owner if WhatsApp provided a payload.
 *    If the payload was withheld, log only (no owner spam on arrival).
 *  - Reply trigger: ANY reply (text, emoji, sticker — no prefix needed)
 *    quoting a view-once message, from the effective owner, with
 *    'viewoncewatch' ON → attempt the download and notify the owner
 *    (forwarded, or plainly unavailable). Prefixed commands are skipped
 *    here — .vv and friends handle themselves.
 */
async function upsertViewOnce(sock, msg, deps) {
  const { config, db } = deps || {};
  try {
    if (!msg || !msg.message || !msg.key) return;
    const chatId = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;

    // Arrival.
    const own = extractViewOnce(msg);
    if (own) {
      cacheViewOnce(msg.key.id, { chatId, ...own, at: Date.now() });
      if (db.getToggle('viewoncewatch', true)) {
        const buf = await tryDownloadViewOnce(sock, own.wrapper);
        if (buf && buf.length) {
          const { resolveEffectiveOwnerJid } = require('../auth/owner');
          const ownerJid = resolveEffectiveOwnerJid(config, db);
          if (ownerJid) {
            const caption = '👁️ View-once media (auto-forwarded on arrival)';
            try {
              if (own.type === 'video') await sock.sendMessage(ownerJid, { video: buf, mimetype: own.mimetype || 'video/mp4', caption });
              else if (own.type === 'audio') await sock.sendMessage(ownerJid, { audio: buf, mimetype: own.mimetype || 'audio/mpeg' });
              else await sock.sendMessage(ownerJid, { image: buf, caption });
              logger.info('viewonce', 'View-once media auto-forwarded to the owner on arrival.');
            } catch (err) {
              logger.warn('viewonce', `Auto-forward failed: ${err.message}`);
            }
          }
        } else {
          logger.info('viewonce', 'View-once media arrived but the payload was withheld by WhatsApp — nothing to forward.');
        }
      }
      return;
    }

    // Reply trigger (no prefix — any text/emoji/sticker reply).
    const text = (commandHandler.getMessageText(msg) || '').trim();
    const prefix = config.PREFIX || '.';
    if (text.startsWith(prefix)) return;
    const ctxInfo = messageContextInfo(msg);
    if (!ctxInfo || !ctxInfo.quotedMessage) return;
    const quotedVO = extractQuotedViewOnce(ctxInfo.quotedMessage);
    // BUGFIX 1.0.4: the cache is exported as `cache` — the old code read
    // `viewOnceCache`, a name that does not exist here, so every cached
    // reply threw "viewOnceCache is not defined".
    const cached = !quotedVO && ctxInfo.stanzaId ? cache.get(ctxInfo.stanzaId) : null;
    const target = quotedVO
      ? { wrapper: quotedVO.wrapper, type: quotedVO.type, mimetype: quotedVO.mimetype }
      : (cached ? { wrapper: cached.wrapper, type: cached.type, mimetype: cached.mimetype } : null);
    if (!target) return;
    if (!db.getToggle('viewoncewatch', true)) return;
    if (!permissions.isOwner(sender, config, db, sock)) return;
    const watch = require('../plugins/settings/viewoncewatch');
    if (!watch || typeof watch.handleViewOnceEvent !== 'function') return;
    const buf = await tryDownloadViewOnce(sock, target.wrapper);
    await watch.handleViewOnceEvent(
      { sock, chatId, config, db },
      { chatId, mediaBuffer: buf || undefined, mediaType: target.type, mimetype: target.mimetype }
    );
  } catch (err) {
    logger.error('viewonce', `Reply trigger failed: ${err.message}`);
  }
}



function _resetForTests() {
  cache.clear();
}

module.exports = {
  extractViewOnce,
  extractQuotedViewOnce,
  messageContextInfo,
  tryDownloadViewOnce,
  upsertViewOnce,
  cache,
  cacheViewOnce,
  _resetForTests,
};
