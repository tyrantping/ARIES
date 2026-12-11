'use strict';

/**
 * lib/statusHandler.js — auto-view + auto-react for WhatsApp statuses.
 *
 * Called from index.js messages.upsert for EVERY incoming message, before
 * command handling. Only status@broadcast messages are acted on.
 *
 * Recipe (modelled on the working RIOT MD status handler, reimplemented
 * here in ARIES's own style):
 *   - View via sock.readMessages with an EXPLICITLY CONSTRUCTED key:
 *       { remoteJid: 'status@broadcast', id: <status id>,
 *         participant: <sender JID as given>, fromMe: false }
 *     The raw msg.key is never passed through: it may carry extra fields
 *     or a missing participant, and readMessages needs exactly this shape.
 *   - A status deletion arrives as a protocol message on status@broadcast,
 *     and a reaction arrives as a reactionMessage — neither is ever
 *     viewed or reacted to. A REVOKE stub (messageStubType 1) is skipped
 *     the same way.
 *   - The sender may be a LID JID (…@lid). It is used exactly as given
 *     for both the read key and the reaction target — no phone-number
 *     conversion is attempted.
 *   - Reactions go to 'status@broadcast' with statusJidList: [sender]:
 *     sock.sendReaction('status@broadcast', key, emoji, { statusJidList })
 *     when the socket exposes it, otherwise sock.sendMessage with the
 *     same target key plus { statusJidList: [sender], broadcast: true }.
 *     A reaction is never sent to the sender's DM.
 *   - Each (sender, status id) pair is handled once, so a redelivered
 *     status is never viewed or reacted to twice.
 *
 * Toggle names (exact, owned by plugins/settings/autoviewstatus.js and
 * plugins/settings/autoreactstatus.js):
 *   autoviewstatus   — default ON: mark the status read via sock.readMessages
 *   autoreactstatus  — default OFF: react with the stored emoji
 * Emoji config (values store, NOT a boolean toggle):
 *   autoreact_emoji  — '❤️' | 'random' | 'list'  (default '❤️')
 *   autoreact_list   — comma list used when mode is 'random' or 'list'
 */

const RANDOM_SET = ['❤️', '🔥', '😂', '😮', '😢', '🙏', '👍', '🥰'];

const seen = new Set(); // 'senderJid:statusId' pairs already handled
const SEEN_MAX = 500;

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
 * The key readMessages / reactions need for a status: remoteJid is always
 * 'status@broadcast', id is the status message id, participant is the
 * poster's JID exactly as it arrived (phone JID or LID JID).
 */
function buildStatusKey(msg) {
  const sender = msg.key?.participant || msg.participant || '';
  return {
    remoteJid: 'status@broadcast',
    id: msg.key.id,
    participant: sender,
    fromMe: false,
  };
}

/** True when this status-shaped message is a deletion, a reaction, or a stub — never view/react it. */
function isStatusStub(msg) {
  const m = msg.message || {};
  // A status deletion arrives as a protocol message on status@broadcast.
  if (m.protocolMessage) return true;
  // A reaction to a status is not a status to view.
  if (m.reactionMessage) return true;
  // Some builds deliver the deletion as a REVOKE stub instead.
  const stub = msg.messageStubType;
  if (stub === 1 || stub === 'REVOKE') return true;
  return false;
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

  const sender = msg.key?.participant || msg.participant || '';
  // Own statuses and messages with no sender are never viewed/reacted.
  if (!sender || msg.key?.fromMe || !msg.message) return out;
  // Deletion stubs / reactions on status@broadcast are never viewed/reacted.
  if (isStatusStub(msg)) return out;

  // Per-(sender, status id) dedupe: a redelivered status is handled once.
  const dedupeKey = `${sender}:${msg.key.id}`;
  if (seen.has(dedupeKey)) return out;
  seen.add(dedupeKey);
  if (seen.size > SEEN_MAX) {
    const first = seen.values().next().value;
    seen.delete(first);
  }

  const log = (level, text) => {
    try {
      if (logger && typeof logger[level] === 'function') logger[level]('status', text);
    } catch { /* logging never breaks handling */ }
  };

  const statusKey = buildStatusKey(msg);

  // Auto-view (default ON).
  if (await getToggleAsync(db, 'autoviewstatus', true)) {
    try {
      if (sock && typeof sock.readMessages === 'function') {
        await sock.readMessages([statusKey]);
        out.viewed = true;
        log('info', `Viewed status ${msg.key.id} from ${sender} via readMessages.`);
      } else {
        log('warn', 'readMessages is not available on this socket — status not marked read.');
      }
    } catch (err) {
      log('warn', `Auto-view status ${msg.key.id} from ${sender} failed via readMessages: ${err.message}`);
    }
  }

  // Auto-react (default OFF).
  if (await getToggleAsync(db, 'autoreactstatus', false)) {
    const emoji = pickEmoji(db);
    try {
      if (sock && typeof sock.sendReaction === 'function') {
        await sock.sendReaction('status@broadcast', statusKey, emoji, { statusJidList: [sender] });
        out.reacted = emoji;
        log('info', `Reacted ${emoji} to status ${msg.key.id} from ${sender} via sendReaction (status@broadcast, statusJidList).`);
      } else if (sock && typeof sock.sendMessage === 'function') {
        await sock.sendMessage('status@broadcast', {
          react: { text: emoji, key: statusKey },
        }, { statusJidList: [sender], broadcast: true });
        out.reacted = emoji;
        log('info', `Reacted ${emoji} to status ${msg.key.id} from ${sender} via sendMessage (status@broadcast, statusJidList).`);
      }
    } catch (err) {
      log('warn', `Auto-react status ${msg.key.id} from ${sender} failed: ${err.message}`);
    }
  }
  return out;
}

function _resetForTests() {
  seen.clear();
}

module.exports = { handleStatusMessage, pickEmoji, isStatusMessage, buildStatusKey, isStatusStub, RANDOM_SET, _resetForTests };
