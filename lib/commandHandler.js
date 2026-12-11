'use strict';

/**
 * lib/commandHandler.js — parse prefix, extract command + args + quoted/reply
 * context from a Baileys message, run owner/group-admin checks, soft rate
 * limit (10 cmds / 10s per user — reply once, then ignore), unknown-command
 * hint with closest match, dispatch to plugin execute(ctx).
 *
 * ctx = { sock, msg, sender, chatId, isGroup, args, text, quoted, reply,
 *         config, db, logger, prefix, command }
 */

const logger = require('./logger');
const pluginLoader = require('./pluginLoader');
const permissions = require('./permissions');

// lib/richHtmlSend.js is the Rich HTML sender (1.0.8 contract:
// sendRichHtml(sock, jid, html, opts) with opts.themeName). Loaded
// defensively: if it cannot be required, every reply simply stays
// plain text — a broken sender must never break commands.
let richHtmlSend = null;
try {
  richHtmlSend = require('./richHtmlSend');
} catch (_) {
  richHtmlSend = null;
}

// --- Mode-2 Rich replies (1.0.8) ---------------------------------------
// When the DB setting menuAppearance is 2, every plain-text command
// reply that goes through ctx.reply() is sent as a Rich HTML card
// instead. Mode 1 leaves everything plain text, exactly as before.
//
// Boundary (what is NOT carded here):
//   - non-string replies (media objects: image/audio/sticker/document/
//     video) — sent natively, untouched.
//   - direct sock.sendMessage calls inside plugins — they bypass
//     reply() entirely, so view-once notifications, owner
//     announcements, status replies and anything else sent directly
//     stays plain text.
//   - replies from commands that own their own presentation ('menu',
//     'richmenu'): they send their Rich card directly via
//     lib/richHtmlSend and only use reply() for an explicit text
//     menu (.menu 1) or a post-failure text fallback — carding those
//     would override an explicit text request and re-attempt Rich
//     after it already failed.
//   - a reply already flagged rich/plain via reply(content, opts):
//     { rich: true } means the caller already sent (or is sending) a
//     Rich card; { plain: true } means explicitly plain text.
//
// Double-wrap guard: .menu/.richmenu never reach the card path (see
// above), the card path only wraps strings arriving through reply(),
// and the { rich: true } flag lets any future caller opt out.

const RICH_OWNED_COMMANDS = new Set(['menu', 'richmenu']);

// Mirror of lib/richHtml.js MAX_CARD_BYTES: cards >= 500KB are silently
// dropped by WhatsApp, so the card path falls back to plain text.
const MAX_RICH_REPLY_BYTES = 500 * 1024;

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build the small generic card for a text command reply: heading is
 * the command name (e.g. '.ping'), body is the reply text escaped
 * and rendered with line breaks preserved. Static-first, no scripts,
 * no remote URLs, no animations — sandbox-safe.
 */
function buildCommandReplyCard(title, bodyText) {
  const escTitle = escapeHtml(title);
  const escBody = escapeHtml(bodyText);
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>' +
    'body{font-family:system-ui,-apple-system,sans-serif;background:#0b141a;color:#e9edef;padding:14px;margin:0}' +
    '.card{max-width:560px;margin:0 auto;background:#111b21;border:1px solid #233138;border-radius:16px;overflow:hidden}' +
    '.head{padding:14px 16px;background:#1f2c34;border-bottom:1px solid #233138}' +
    '.head h1{font-size:18px;margin:0;color:#00a884}' +
    '.body{padding:16px;font-size:14px;line-height:1.55;white-space:pre-wrap;word-break:break-word}' +
    '.foot{padding:10px 16px;font-size:12px;color:#8696a0;border-top:1px solid #233138;text-align:center}' +
    '</style></head><body><div class="card">' +
    '<div class="head"><h1>' + escTitle + '</h1></div>' +
    '<div class="body">' + escBody + '</div>' +
    '<div class="foot">ARIES MD</div>' +
    '</div></body></html>'
  );
}

/**
 * Resolve the theme for a card via lib/richThemes.js (1.0.8 contract:
 * resolveThemeName(db) -> concrete theme name, 'auto' -> random
 * pick). The module may not exist yet when this file loads, so it is
 * required lazily and any failure means "no theme" — the card is
 * sent unwrapped, never dropped.
 */
async function resolveReplyTheme(db) {
  try {
    const themes = require('./richThemes');
    if (themes && typeof themes.resolveThemeName === 'function') {
      const name = await themes.resolveThemeName(db);
      return name ? String(name) : undefined;
    }
  } catch (_) {
    // richThemes not landed yet — send without a theme.
  }
  return undefined;
}

/**
 * Read the saved menu appearance (DB 'menuAppearance', default 2).
 * Returns 1 or 2; any DB failure means 2 (the codebase default).
 */
async function getMenuAppearance(db) {
  try {
    if (db && typeof db.getValue === 'function') {
      const v = await db.getValue('menuAppearance', 2);
      return Number(v) === 1 ? 1 : 2;
    }
  } catch (_) { /* fall through to the default */ }
  return 2;
}

/**
 * Try to deliver a text command reply as a Rich HTML card.
 * Returns true when the reply was delivered (inline card, or the
 * sender's document fallback — content already sent), false when
 * the caller should send plain text instead. Never throws: any
 * failure degrades to plain text.
 */
async function trySendRichReply(sock, chatId, quotedMsg, title, content, db) {
  if (!richHtmlSend || typeof richHtmlSend.sendRichHtml !== 'function') return false;
  let html;
  try {
    html = buildCommandReplyCard(title, content);
  } catch (_) {
    return false;
  }
  // <500KB validateCard guard (lib/richHtml.js): an oversized or
  // otherwise invalid card falls back to plain text.
  try {
    const richHtml = require('./richHtml');
    if (richHtml && typeof richHtml.validateCard === 'function') {
      if (!richHtml.validateCard(html).ok) return false;
    } else if (Buffer.byteLength(html, 'utf8') >= MAX_RICH_REPLY_BYTES) {
      return false;
    }
  } catch (_) {
    if (Buffer.byteLength(html, 'utf8') >= MAX_RICH_REPLY_BYTES) return false;
  }
  let themeName;
  try {
    themeName = await resolveReplyTheme(db);
  } catch (_) {
    themeName = undefined;
  }
  const opts = { title, fallbackText: content, quoted: quotedMsg };
  if (themeName) opts.themeName = themeName;
  try {
    let res;
    if (richHtmlSend.sendRichHtml.length >= 4) {
      // 1.0.8 contract form: sendRichHtml(sock, jid, html, opts).
      res = await richHtmlSend.sendRichHtml(sock, chatId, html, opts);
    } else {
      // Pre-contract form: sendRichHtml(sock, jid, { title, html, ...opts }).
      // (The sender in the tree still has this shape until worker B
      // lands the contract form; both are supported.)
      res = await richHtmlSend.sendRichHtml(sock, chatId, { ...opts, html });
    }
    if (res && res.ok) return true;
    // The sender already delivered the content as a document fallback.
    if (res && res.method === 'document-fallback') return true;
    return false;
  } catch (_) {
    return false;
  }
}

const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX = 10;

// senderJid -> { count, windowStart, warned }
const rateState = new Map();

function getMessageText(msg) {
  const m = msg.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  );
}

/** Extract the quoted/replied-to message (if any). */
function getQuoted(msg) {
  const ctxInfo =
    msg.message?.extendedTextMessage?.contextInfo ||
    msg.message?.imageMessage?.contextInfo ||
    msg.message?.videoMessage?.contextInfo ||
    null;
  if (!ctxInfo || !ctxInfo.quotedMessage) return null;
  return {
    message: ctxInfo.quotedMessage,
    stanzaId: ctxInfo.stanzaId,
    participant: ctxInfo.participant,
    text:
      ctxInfo.quotedMessage.conversation ||
      ctxInfo.quotedMessage.extendedTextMessage?.text ||
      ctxInfo.quotedMessage.imageMessage?.caption ||
      ctxInfo.quotedMessage.videoMessage?.caption ||
      '',
  };
}

/** Levenshtein distance for closest-match hints. */
function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n + 1).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return dp[m][n];
}

function closestCommand(name, candidates) {
  let best = null;
  let bestDist = Infinity;
  for (const c of candidates) {
    const d = levenshtein(name, c);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  // Only suggest when reasonably close.
  if (best && bestDist <= Math.max(2, Math.floor(best.length / 3))) return best;
  return null;
}

function checkRateLimit(sender) {
  const now = Date.now();
  const entry = rateState.get(sender);
  if (!entry || now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
    rateState.set(sender, { count: 1, windowStart: now, warned: false });
    return { limited: false, warn: false };
  }
  entry.count += 1;
  if (entry.count > RATE_LIMIT_MAX) {
    if (!entry.warned) {
      entry.warned = true;
      return { limited: true, warn: true };
    }
    return { limited: true, warn: false };
  }
  return { limited: false, warn: false };
}

/**
 * Self-healing owner detection (1.0.7): if no owner is stored yet and
 * the live socket knows who it is linked as, persist that identity
 * now — not only on connection open. A fromMe message is the
 * strongest trigger (the linked account itself just spoke, from any
 * of its devices, in any chat), but any message will do once the
 * socket user is known. Env OWNER_NUMBER always wins, so this never
 * overwrites a configured owner. Never throws.
 */
function maybePersistDetectedOwner(sock, config, db) {
  try {
    if (!sock || !sock.user || !db || typeof db.setDetectedOwner !== 'function') return false;
    const { resolveEffectiveOwner } = require('../auth/owner');
    if (resolveEffectiveOwner(config, db)) return false;
    const meId = sock.user.id;
    const digits = meId ? String(meId).split(':')[0].replace(/[^0-9]/g, '') : '';
    if (!digits) return false;
    const meLid = sock.user.lid || '';
    const lid = meLid ? String(meLid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '') : '';
    db.setDetectedOwner(digits, lid || undefined);
    logger.info('owner', `Owner auto-detected from a message: +${digits}${lid ? ` (LID ${lid})` : ''} (linked account)`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Handle one incoming message. Returns true if it was a command.
 *
 * fromMe messages are NOT skipped: a command sent by the linked
 * account itself (from any of its devices, in any chat — self-chat,
 * group, or someone else's DM) is an owner command. index.js also
 * routes every upsert through here without a fromMe filter; if it
 * ever gains one, owner commands from the owner's own devices stop
 * working — that would be the bug, not this file.
 */
async function handleMessage(sock, msg, deps) {
  const { config, db } = deps || {};
  if (!msg || !msg.message) return false;

  // Self-heal the owner as soon as the linked account is known: a
  // fromMe message proves the socket identity right now, and the
  // socket user alone is enough — this mirrors the connection-open
  // detection, for the case where that save was missed or lost.
  maybePersistDetectedOwner(sock, config, db);

  const text = getMessageText(msg).trim();
  const prefix = (config && config.PREFIX) || '.';
  if (!text.startsWith(prefix)) return false;

  const body = text.slice(prefix.length).trim();
  if (!body) return false;
  const parts = body.split(/\s+/);
  const command = parts[0].toLowerCase();
  const args = parts.slice(1);

  const chatId = msg.key.remoteJid;
  // Sender: the group participant in groups, the chat peer in DMs.
  // participantAlt / remoteJidAlt are extra identities the same
  // sender may arrive under (LID ↔ phone) and are also matched.
  const sender = msg.key.participant || msg.key.remoteJid;
  const altJids = [msg.key.participantAlt, msg.key.remoteJidAlt].filter(Boolean);
  const fromMe = !!msg.key.fromMe;
  const isGroup = !!chatId && chatId.endsWith('@g.us');
  const quoted = getQuoted(msg);

  // ctx.reply(content, opts?): the reply path every plugin uses.
  // In mode 2 (menuAppearance === 2) a plain-text reply is sent as
  // a Rich HTML card instead; media (non-string) replies are never
  // carded. opts.rich === true skips carding (already a Rich card),
  // opts.plain === true forces plain text, and commands that own
  // their own presentation (menu/richmenu) never card (see above).
  // Any card failure falls back to the plain-text send below.
  const reply = async (content, opts) => {
    try {
      if (typeof content === 'string') {
        const skipCard = !!(
          (opts && (opts.rich === true || opts.plain === true)) ||
          RICH_OWNED_COMMANDS.has(command)
        );
        if (!skipCard && (await getMenuAppearance(db)) === 2) {
          const carded = await trySendRichReply(sock, chatId, msg, '.' + command, content, db);
          if (carded) return;
        }
        await sock.sendMessage(chatId, { text: content }, { quoted: msg });
      } else {
        await sock.sendMessage(chatId, content, { quoted: msg });
      }
    } catch (err) {
      logger.error('commandHandler', `reply failed: ${err.message}`);
    }
  };

  // Soft rate limit.
  const rate = checkRateLimit(sender);
  if (rate.limited) {
    if (rate.warn) {
      await reply('Slow down — you are sending commands too fast. Try again in a few seconds.');
    }
    return true;
  }

  const plugin = pluginLoader.getCommand(command);
  if (!plugin) {
    const hint = closestCommand(command, pluginLoader.listCommands());
    const hintText = hint ? `\nDid you mean ${prefix}${hint}?` : '';
    await reply(`Unknown command: ${prefix}${command}.${hintText}`);
    return true;
  }

  // Owner gate (live socket passed so the linked identity matches even
  // if the DB save failed; fromMe means the linked account itself
  // sent this, in any chat — owner by definition).
  if (plugin.ownerOnly) {
    const check = permissions.requireOwner(sender, config, db, sock, { fromMe, altJids });
    if (!check.ok) {
      await reply(check.reason);
      return true;
    }
  }

  // Per-plugin enable/disable (getCommand already filters disabled, but a
  // plugin can also be disabled mid-flight — double-check).
  if (plugin.enabled === false) {
    await reply(`The ${plugin.name} plugin is currently disabled.`);
    return true;
  }

  const ctx = {
    sock,
    msg,
    sender,
    fromMe,
    chatId,
    isGroup,
    args,
    text: args.join(' '),
    quoted,
    reply,
    config,
    db,
    logger,
    prefix,
    command,
  };

  try {
    await plugin.execute(ctx);
  } catch (err) {
    logger.error('commandHandler', `Plugin ${plugin.name} failed on .${command}: ${err.message}`);
    await reply(`Something went wrong running .${command}. The error has been logged.`);
  }
  return true;
}

module.exports = { handleMessage, getMessageText, getQuoted, maybePersistDetectedOwner, _rateState: rateState };
