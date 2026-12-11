'use strict';

/**
 * lib/statusHandler.js — auto-view + auto-react for WhatsApp statuses.
 *
 * Called from index.js messages.upsert for EVERY incoming message, before
 * command handling. Only status@broadcast messages are acted on.
 *
 * Toggle names (exact, owned by plugins/settings/autoviewstatus.js and
 * plugins/settings/autoreactstatus.js):
 *   autoviewstatus   — default ON: mark the status read via sock.readMessages
 *   autoreactstatus  — default OFF: react with the stored emoji
 * Emoji config (values store, NOT a boolean toggle):
 *   autoreact_emoji  — '❤️' | 'random' | 'list'  (default '❤️')
 *   autoreact_list   — comma list used when mode is 'random' or 'list'
 *
 * Verified against the installed Baileys 7.2.0 source:
 *   sock.readMessages(keys) — lib/Socket/messages-send.js (bulk read,
 *     sends a read receipt; respects the account's read-receipt privacy).
 *   sock.sendMessage(jid, { react: { text, key } }) — reactionMessage is
 *     built from message.react in lib/Utils/messages.js, the same shape
 *     Baileys itself uses for reactions.
 * Each status id is handled once (dedupe set, capped) so a redelivery
 * never double-views or double-reacts.
 */

const RANDOM_SET = ['❤️', '🔥', '😂', '😮', '😢', '🙏', '👍', '🥰'];

const seen = new Set(); // status message ids already handled
const SEEN_MAX = 500;

function getToggle(db, name, def) {
  try {
    if (db && typeof db.getToggle === 'function') {
      const v = db.getToggle(name, def);
      return v && typeof v.then === 'function' ? v : !!v;
    }
  } catch { /* fall through */ }
  return def;
}

async function getToggleAsync(db, name, def) {
  try {
    if (db && typeof db.getToggle === 'function') return !!(await db.getToggle(name, def));
  } catch { /* fall through */ }
  return def;
}

function getValue(db, key, fallback) {
  try {
    if (db && typeof db.getValue === 'function') {
      const v = db.getValue(key, fallback);
      return v === undefined ? fallback : v;
    }
  } catch { /* fall through */ }
  return fallback;
}

/** Pick the emoji to react with from the stored config. */
function pickEmoji(db) {
  const mode = String(getValue(db, 'autoreact_emoji', '❤️') || '❤️').trim();
  // Backward compat: very old DBs stored the emoji in the boolean toggle
  // slot — only a real string counts.
  if (mode === 'random') {
    const listRaw = String(getValue(db, 'autoreact_list', '') || '');
    const list = listRaw.split(',').map((e) => e.trim()).filter(Boolean);
    const pool = list.length ? list : RANDOM_SET;
    return pool[Math.floor(Math.random() * pool.length)];
  }
  if (mode === 'list') {
    const listRaw = String(getValue(db, 'autoreact_list', '') || '');
    const list = listRaw.split(',').map((e) => e.trim()).filter(Boolean);
    if (list.length) return list[Math.floor(Math.random() * list.length)];
    return '❤️';
  }
  return mode || '❤️';
}

function isStatusMessage(msg) {
  if (!msg || !msg.key) return false;
  return msg.key.remoteJid === 'status@broadcast';
}

/**
 * Handle one incoming message as a possible status.
 * @returns {Promise<{ viewed: boolean, reacted: string|null }>}
 */
async function handleStatusMessage(sock, msg, deps) {
  const out = { viewed: false, reacted: null };
  if (!isStatusMessage(msg) || !msg.key || !msg.key.id) return out;
  if (!sock) return out;
  const { db, logger } = deps || {};
  if (seen.has(msg.key.id)) return out;
  seen.add(msg.key.id);
  if (seen.size > SEEN_MAX) {
    const first = seen.values().next().value;
    seen.delete(first);
  }

  const log = (level, text) => {
    try {
      if (logger && typeof logger[level] === 'function') logger[level]('status', text);
    } catch { /* logging never breaks handling */ }
  };

  // Auto-view (default ON).
  if (await getToggleAsync(db, 'autoviewstatus', true)) {
    try {
      if (sock && typeof sock.readMessages === 'function') {
        await sock.readMessages([msg.key]);
        out.viewed = true;
      } else {
        log('warn', 'readMessages is not available on this socket — status not marked read.');
      }
    } catch (err) {
      log('warn', `Auto-view status failed: ${err.message}`);
    }
  }

  // Auto-react (default OFF).
  if (await getToggleAsync(db, 'autoreactstatus', false)) {
    const emoji = pickEmoji(db);
    try {
      if (sock && typeof sock.sendMessage === 'function') {
        await sock.sendMessage('status@broadcast', {
          react: { text: emoji, key: msg.key },
        });
        out.reacted = emoji;
      }
    } catch (err) {
      log('warn', `Auto-react status failed: ${err.message}`);
    }
  }
  return out;
}

function _resetForTests() {
  seen.clear();
}

module.exports = { handleStatusMessage, pickEmoji, isStatusMessage, RANDOM_SET, _resetForTests };
