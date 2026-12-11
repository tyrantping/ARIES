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
 * Handle one incoming message. Returns true if it was a command.
 */
async function handleMessage(sock, msg, deps) {
  const { config, db } = deps || {};
  if (!msg || !msg.message) return false;

  const text = getMessageText(msg).trim();
  const prefix = (config && config.PREFIX) || '.';
  if (!text.startsWith(prefix)) return false;

  const body = text.slice(prefix.length).trim();
  if (!body) return false;
  const parts = body.split(/\s+/);
  const command = parts[0].toLowerCase();
  const args = parts.slice(1);

  const chatId = msg.key.remoteJid;
  const sender = msg.key.participant || msg.key.remoteJid;
  const isGroup = !!chatId && chatId.endsWith('@g.us');
  const quoted = getQuoted(msg);

  const reply = async (content) => {
    try {
      if (typeof content === 'string') {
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
  // if the DB save failed).
  if (plugin.ownerOnly) {
    const check = permissions.requireOwner(sender, config, db, sock);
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

module.exports = { handleMessage, getMessageText, getQuoted, _rateState: rateState };
