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
 *     After readMessages, sock.sendReceipts([key], 'read') is tried
 *     best-effort when the socket exposes it (RIOT's fallback).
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
 *   - Out-of-view (delayed read): when the 'outofview' toggle is ON, the
 *     view (and any reaction, which always follows the view) is DELAYED
 *     by 'outofview_delay_ms' instead of happening immediately. The view
 *     is still recorded by WhatsApp, only later — there is no supported
 *     "invisible view" API. The delay is scheduled with setTimeout and
 *     does not block the message loop. Default 30s, clamped to 0–10 min.
 *     Tests can override the delay with deps.outOfViewDelayMs.
 *
 * Defaults — RIOT vs ARIES (checked against RIOT's code, 1.0.8 audit):
 *   RIOT seeds NO defaults anywhere (its reset clears every toggle and
 *   its handler tests settings.autoviewstatus / settings.autoreactstatus
 *   for truthiness), so in RIOT both are effectively OFF until the owner
 *   turns them on. ARIES deliberately diverges on ONE of them:
 *   autoviewstatus defaults ON here (the 1.0.3 design: auto-view works
 *   out of the box), while autoreactstatus defaults OFF, matching RIOT.
 *   The user must run `.autoreact on` for reactions — that is why a
 *   fresh install views statuses but never reacts to them.
 *
 * Status record (in-memory, for .statusdiag): the last status event
 * seen, the last view result, the last react result, and totals
 * (seen / viewed / reacted / skipped). Survives only until restart.
 *
 * Toggle names (exact, owned by plugins/settings/autoviewstatus.js and
 * plugins/settings/autoreactstatus.js):
 *   autoviewstatus   — default ON: mark the status read via sock.readMessages
 *   autoreactstatus  — default OFF: react with the stored emoji
 *   outofview        — default OFF: delay the read (see above)
 *   autodeletestatus — default OFF: NOTE — toggle only. Nothing in ARIES
 *     honours it yet: the bot posts no statuses of its own, so there is
 *     nothing to auto-delete, and it can never delete other people's
 *     statuses. Reported honestly by .statusdiag; not wired here.
 * Emoji config (values store, NOT a boolean toggle):
 *   autoreact_emoji  — '❤️' | 'random' | 'list'  (default '❤️')
 *   autoreact_list   — comma list used when mode is 'random' or 'list'
 *   outofview_delay_ms — ms to delay the read when outofview is ON
 */

const RANDOM_SET = ['❤️', '🔥', '😂', '😮', '😢', '🙏', '👍', '🥰'];

const DEFAULT_OUTOFVIEW_DELAY_MS = 30000;
const MAX_OUTOFVIEW_DELAY_MS = 600000; // 10 minutes

const seen = new Set(); // 'senderJid:statusId' pairs already handled
const SEEN_MAX = 500;

// In-memory status record, for .statusdiag (see getStatusReport).
const record = {
  lastEvent: null, // { sender, id, time, outcome }
  lastView: null, // { sender, id, time, ok, error }
  lastReact: null, // { sender, id, emoji, time, ok, error }
  counts: { seen: 0, viewed: 0, reacted: 0, skipped: 0 },
};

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

/** Delay (ms) for the out-of-view read: deps override (tests) wins, else the stored value, else the default. */
function resolveOutOfViewDelay(db, override) {
  if (typeof override === 'number' && Number.isFinite(override)) {
    return Math.max(0, Math.min(MAX_OUTOFVIEW_DELAY_MS, Math.floor(override)));
  }
  const n = Number(getValue(db, 'outofview_delay_ms', DEFAULT_OUTOFVIEW_DELAY_MS));
  if (!Number.isFinite(n)) return DEFAULT_OUTOFVIEW_DELAY_MS;
  return Math.max(0, Math.min(MAX_OUTOFVIEW_DELAY_MS, Math.floor(n)));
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

function noteEvent(sender, id, outcome) {
  record.lastEvent = { sender, id, time: Date.now(), outcome };
}

function noteSkipped(sender, id, reason, log) {
  record.counts.skipped += 1;
  noteEvent(sender, id, `skipped: ${reason}`);
  if (log) log('info', `Skipped status ${id} from ${sender}: ${reason}.`);
}

/** Mark one status read. Returns true when readMessages accepted it. */
async function viewOnce(sock, statusKey, sender, id, log) {
  let ok = false;
  try {
    if (sock && typeof sock.readMessages === 'function') {
      await sock.readMessages([statusKey]);
      ok = true;
      log('info', `Viewed status ${id} from ${sender} via readMessages.`);
    } else {
      log('warn', `Status ${id} from ${sender} not marked read: readMessages is not available on this socket.`);
    }
  } catch (err) {
    log('warn', `Auto-view status ${id} from ${sender} failed via readMessages: ${err.message}`);
  }
  // RIOT's fallback: a second read receipt via the internal Baileys
  // method when the socket exposes it. Best effort; never throws.
  try {
    if (sock && typeof sock.sendReceipts === 'function') {
      await sock.sendReceipts([statusKey], 'read');
    }
  } catch { /* best effort only */ }
  record.lastView = { sender, id, time: Date.now(), ok, error: ok ? null : 'readMessages failed or unavailable' };
  if (ok) record.counts.viewed += 1;
  return ok;
}

/** React to one status. Returns the emoji sent, or null. */
async function reactOnce(sock, db, statusKey, sender, id, log) {
  const emoji = pickEmoji(db);
  try {
    if (sock && typeof sock.sendReaction === 'function') {
      await sock.sendReaction('status@broadcast', statusKey, emoji, { statusJidList: [sender] });
      log('info', `Reacted ${emoji} to status ${id} from ${sender} via sendReaction (status@broadcast, statusJidList).`);
    } else if (sock && typeof sock.sendMessage === 'function') {
      await sock.sendMessage('status@broadcast', {
        react: { text: emoji, key: statusKey },
      }, { statusJidList: [sender], broadcast: true });
      log('info', `Reacted ${emoji} to status ${id} from ${sender} via sendMessage (status@broadcast, statusJidList).`);
    } else {
      log('warn', `Status ${id} from ${sender} not reacted to: no sendReaction/sendMessage on this socket.`);
      record.lastReact = { sender, id, emoji, time: Date.now(), ok: false, error: 'no reaction method on socket' };
      return null;
    }
  } catch (err) {
    log('warn', `Auto-react status ${id} from ${sender} failed: ${err.message}`);
    record.lastReact = { sender, id, emoji, time: Date.now(), ok: false, error: err.message };
    return null;
  }
  record.lastReact = { sender, id, emoji, time: Date.now(), ok: true, error: null };
  record.counts.reacted += 1;
  return emoji;
}

/**
 * Handle one incoming message as a possible status.
 * @returns {Promise<{ viewed: boolean, reacted: string|null, delayedView?: boolean }>}
 *   delayedView is true only when the view was scheduled for later
 *   (outofview ON with a delay > 0): the read has NOT happened yet at
 *   return time, and the record is updated when the timer fires.
 */
async function handleStatusMessage(sock, msg, deps) {
  const out = { viewed: false, reacted: null };
  if (!isStatusMessage(msg) || !msg.key || !msg.key.id) return out;
  if (!sock) return out;
  const { db, logger } = deps || {};

  const log = (level, text) => {
    try {
      if (logger && typeof logger[level] === 'function') logger[level]('status', text);
    } catch { /* logging never breaks handling */ }
  };

  const sender = msg.key?.participant || msg.participant || '';
  const id = msg.key.id;
  record.counts.seen += 1;

  // Own statuses and messages with no sender are never viewed/reacted.
  if (!sender) { noteSkipped(sender, id, 'no sender', log); return out; }
  if (msg.key?.fromMe) { noteSkipped(sender, id, 'own status', log); return out; }
  if (!msg.message) { noteSkipped(sender, id, 'empty message', log); return out; }
  // Deletion stubs / reactions on status@broadcast are never viewed/reacted.
  if (isStatusStub(msg)) {
    const reason = msg.message?.protocolMessage
      ? 'protocol (deletion) message'
      : msg.message?.reactionMessage ? 'reaction message' : 'REVOKE stub';
    noteSkipped(sender, id, reason, log);
    return out;
  }

  // Per-(sender, status id) dedupe: a redelivered status is handled once.
  const dedupeKey = `${sender}:${id}`;
  if (seen.has(dedupeKey)) { noteSkipped(sender, id, 'duplicate delivery', log); return out; }
  seen.add(dedupeKey);
  if (seen.size > SEEN_MAX) {
    const first = seen.values().next().value;
    seen.delete(first);
  }

  const statusKey = buildStatusKey(msg);
  const viewOn = await getToggleAsync(db, 'autoviewstatus', true);
  const reactOn = await getToggleAsync(db, 'autoreactstatus', false);

  // Out-of-view (delayed read): when ON, the view — and any reaction,
  // which always follows the view — happens later, via setTimeout.
  // The view is still recorded by WhatsApp, only later. Nothing here
  // blocks the message loop waiting for the delay.
  if (viewOn && await getToggleAsync(db, 'outofview', false)) {
    const delayMs = resolveOutOfViewDelay(db, deps && deps.outOfViewDelayMs);
    if (delayMs > 0) {
      out.delayedView = true;
      noteEvent(sender, id, `view delayed ${delayMs}ms (out-of-view)`);
      log('info', `Out-of-view ON: delaying view of status ${id} from ${sender} by ${delayMs}ms (view still recorded, only later).`);
      const timer = setTimeout(async () => {
        try {
          const ok = await viewOnce(sock, statusKey, sender, id, log);
          noteEvent(sender, id, ok ? 'viewed (delayed)' : 'delayed view failed');
          if (ok && await getToggleAsync(db, 'autoreactstatus', false)) {
            const emoji = await reactOnce(sock, db, statusKey, sender, id, log);
            if (emoji) noteEvent(sender, id, `viewed + reacted ${emoji} (delayed)`);
          }
        } catch (err) {
          log('warn', `Delayed view of status ${id} from ${sender} failed: ${err.message}`);
        }
      }, delayMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
      return out;
    }
  }

  // Auto-view (default ON).
  if (viewOn) {
    out.viewed = await viewOnce(sock, statusKey, sender, id, log);
    noteEvent(sender, id, out.viewed ? 'viewed' : 'view failed');
  } else {
    noteEvent(sender, id, 'skipped: auto-view off');
    log('info', `Skipped status ${id} from ${sender}: auto-view is off.`);
  }

  // Auto-react (default OFF). RIOT delays this 1.5s so the view receipt
  // registers first; ARIES reacts synchronously right after the view —
  // the reaction is sent and recorded either way, and the synchronous
  // return keeps the outcome observable to callers and tests.
  if (reactOn) {
    const emoji = await reactOnce(sock, db, statusKey, sender, id, log);
    if (emoji) {
      out.reacted = emoji;
      noteEvent(sender, id, out.viewed ? `viewed + reacted ${emoji}` : `reacted ${emoji} (view off)`);
    }
  } else if (!viewOn) {
    record.counts.skipped += 1;
  }
  return out;
}

/**
 * Current toggle states + the in-memory status record, for .statusdiag.
 * Toggle reads use the same defaults as the handler, so the report
 * always agrees with what the handler will do.
 */
async function getStatusReport(db) {
  return {
    toggles: {
      autoviewstatus: await getToggleAsync(db, 'autoviewstatus', true),
      autoreactstatus: await getToggleAsync(db, 'autoreactstatus', false),
      outofview: await getToggleAsync(db, 'outofview', false),
      outofviewDelayMs: resolveOutOfViewDelay(db),
      autodeletestatus: await getToggleAsync(db, 'autodeletestatus', false),
      autoreactEmoji: String(getValue(db, 'autoreact_emoji', '❤️') || '❤️'),
    },
    lastEvent: record.lastEvent ? { ...record.lastEvent } : null,
    lastView: record.lastView ? { ...record.lastView } : null,
    lastReact: record.lastReact ? { ...record.lastReact } : null,
    counts: { ...record.counts },
  };
}

function _resetForTests() {
  seen.clear();
  record.lastEvent = null;
  record.lastView = null;
  record.lastReact = null;
  record.counts = { seen: 0, viewed: 0, reacted: 0, skipped: 0 };
}

module.exports = {
  handleStatusMessage, pickEmoji, isStatusMessage, buildStatusKey, isStatusStub,
  getStatusReport, resolveOutOfViewDelay, DEFAULT_OUTOFVIEW_DELAY_MS,
  RANDOM_SET, _resetForTests,
};
