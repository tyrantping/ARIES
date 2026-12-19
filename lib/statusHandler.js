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
 *   autoviewstatus   — default ON: mark eligible statuses read via sock.readMessages
 *   autoreactstatus  — default OFF: react with the stored emoji
 *   outofview        — default OFF: delay the read (see above)
 *   autodeletestatus — default OFF: NOTE — toggle only. Nothing in ARIES
 *     honours it yet: the bot posts no statuses of its own, so there is
 *     nothing to auto-delete, and it can never delete other people's
 *     statuses. Reported honestly by .statusdiag; not wired here.
 * Emoji config (values store, NOT a boolean toggle):
 *   autoreact_mode       — default|normal|multiple|almeer|almeer1|mid1-mid6|custom
 *   autoreact_mid_count  — optional spacer count 0-30 for mid1-mid6
 *                          (.autoreact on mid1:5); unset = calibrated default
 *   autoreact_mid_text   — owner's own written name for mid1-mid6, verbatim
 *   autoreact_default    — owner-stored reaction (fresh-install default:
 *                          the two-line ✧ALMEER✧ / ✦•┈┈ ✠ ┈┈•✦ design)
 *   autoreact_list       — owner-configured emoji list; multiple/custom picks one
 *   autoreact_scope      — all|select, with autoreact_contacts
 *   autoview_mode        — all|select, with private autoview_contacts
 *   outofview_delay_ms   — ms to delay the read when outofview is ON
 */

const RANDOM_SET = ['🖤', '🤍', '⚫', '⚪', '🔥', '✨', '💜', '🅰️'];
const ALMEER_REACTION = '✧ALMEER✧\n✦•┈┈ ✠ ┈┈•✦';
const ALMEER_REACTION_ONE_LINE = '✧ALMEER✧';
// Fresh-install default (1.0.10). An explicitly owner-stored emoji/mode always wins.
const DEFAULT_REACTION = ALMEER_REACTION;

// 1.0.11 spacer test modes (mid1-mid6), calibrated in 1.0.12. Live
// test 2026-12-18: the small design below sits over "Just now" at the
// avatar's bottom-left, and the owner wants it pushed RIGHT into the
// empty space before the message icon. Copy-pasted leading blanks did
// nothing (chat copy can strip them, and Android/WhatsApp can trim
// LEADING blank-like characters), so the spacers are built in here,
// written as explicit escapes, and the mode KEYWORD (+ optional count)
// is what gets stored — the raw string never passes through the command
// parser and is never trim()ed (JS trim removes NBSP/em space).
// mid1-mid4 start with a visible anchor so their blanks are INTERNAL.
// Second live test, same day: the blanks DO have width in WhatsApp, but
// 14 Braille blanks were too many — the reaction wrapped, leaving the
// first 🖤 alone in the middle and the name back at the bottom-left on
// the next line. So the defaults are halved-ish to keep the whole thing
// on ONE line, and the owner can tune the count himself with no new
// build: .autoreact on mid1:5 (0-30). Too many = WhatsApp wraps the name
// to the next line, lower the number; too far left, raise it.
// mid5/mid6 have guaranteed width but are visible-ish.
// 1.0.13: mid1:7 live-perfect (name clear in the middle, one line), so the
// owner asked for the black hearts to go — name only, everything else the
// same. Only this built-in default loses them; a name he writes himself
// is still kept verbatim, hearts and all.
const ALMEER_REACTION_SMALL = '\u2727\u1D00\u029F\u1D0D\u1D07\u1D07\u0280\u2727'; // ✧ᴀʟᴍᴇᴇʀ✧
const MID_COUNT_MAX = 30;
const MID_SPACERS = Object.freeze({
  mid1: Object.freeze({ anchor: '\u2727', char: '\u2800', defaultCount: 7 }), // ✧ + Braille blank
  mid2: Object.freeze({ anchor: '\u2727', char: '\u3164', defaultCount: 4 }), // ✧ + Hangul filler
  mid3: Object.freeze({ anchor: '\u2727', char: '\u2003', defaultCount: 4 }), // ✧ + em space
  mid4: Object.freeze({ anchor: '\u2727', char: '\u00A0', defaultCount: 7 }), // ✧ + NBSP
  mid5: Object.freeze({ anchor: '', char: '\u2B1B', defaultCount: 2 }),       // ⬛, near-invisible in dark mode
  mid6: Object.freeze({ anchor: '', char: '\u2508', defaultCount: 4 }),       // ┈ visible dashes
});
/** Effective spacer count: the owner's stored 0-30 count, else the
 * calibrated default. 0 is a real count (anchor only), never "unset". */
function resolveMidCount(mode, count) {
  const spacer = MID_SPACERS[mode];
  if (!spacer) return null;
  if (count === undefined || count === null || count === '') return spacer.defaultCount;
  const n = Number(count);
  return Number.isInteger(n) && n >= 0 && n <= MID_COUNT_MAX ? n : spacer.defaultCount;
}
/** Parse "mid1" / "mid1:5" from a command. Returns null when it is not
 * a mid mode at all, { mode, count } (count null = calibrated default)
 * when valid, and { mode, error } when the count is not an integer
 * 0-30 — the command rejects that clearly instead of guessing. */
function parseMidSpec(input) {
  const m = /^(mid[1-6])(?::(.*))?$/i.exec(String(input || '').trim());
  if (!m) return null;
  const mode = m[1].toLowerCase();
  if (m[2] === undefined) return { mode, count: null };
  if (!/^\d+$/.test(m[2]) || Number(m[2]) > MID_COUNT_MAX) {
    return { mode, error: `spacer count must be a whole number from 0 to ${MID_COUNT_MAX}, e.g. .autoreact on ${mode}:5` };
  }
  return { mode, count: Number(m[2]) };
}
const MID_PREFIXES = Object.freeze(Object.fromEntries(Object.entries(MID_SPACERS)
  .map(([m, s]) => [m, s.anchor + s.char.repeat(s.defaultCount)])));
// The owner can write the name himself (.autoreact on mid1 <his text>,
// or .autoreact on mid1:5 <his text>): his characters are used VERBATIM
// after the anchor+spacer — nothing is added around them, nothing is
// changed or trimmed. No text = the small ALMEER design above.
function midReaction(mode, ownerText, count) {
  const spacer = MID_SPACERS[mode];
  if (!spacer) return null;
  return spacer.anchor + spacer.char.repeat(resolveMidCount(mode, count))
    + (typeof ownerText === 'string' && ownerText.length ? ownerText : ALMEER_REACTION_SMALL);
}
const MID_REACTIONS = Object.freeze(Object.fromEntries(
  Object.keys(MID_PREFIXES).map((m) => [m, midReaction(m)])));
const MID_REACTION_NOTES = Object.freeze({
  mid1: 'invisible Braille blanks behind a ✧ anchor',
  mid2: 'invisible Hangul fillers behind a ✧ anchor',
  mid3: 'em spaces behind a ✧ anchor',
  mid4: 'non-breaking spaces behind a ✧ anchor',
  mid5: 'black squares ⬛ (guaranteed width, near-invisible in dark mode, visible in light mode)',
  mid6: 'visible dashes ┈ (guaranteed width)',
});
const digitsOf = (v) => String(v || '').split('@')[0].split(':')[0].replace(/\D/g, '');
function isInSelectedList(sender, list, altSenders) {
  const candidates = [sender, ...(Array.isArray(altSenders) ? altSenders : [])]
    .map(digitsOf).filter(Boolean);
  return candidates.length > 0 && Array.isArray(list)
    && list.some((n) => candidates.includes(digitsOf(n)));
}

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

/** Pick the status-reaction text from the owner's saved mode.
 * A reaction is a text field, so it can carry a full string (letters,
 * crosses, even a line break) — but not an image file; the ALMEER SVG
 * stays brand artwork. Live-tested 2026-12-18: WhatsApp renders two
 * real lines, anchored at the avatar's bottom and growing upward.
 * The internal newline, spaces and mid1-mid6 spacers are never stripped here.
 */
function pickEmoji(db) {
  const mode = String(getValue(db, 'autoreact_mode', '') || '').toLowerCase();
  const listValue = getValue(db, 'autoreact_list', []);
  const list = Array.isArray(listValue) ? listValue.map(String).filter(Boolean)
    : String(listValue || '').split(',').map((e) => e.trim()).filter(Boolean);
  if (mode === 'almeer') return ALMEER_REACTION;
  if (mode === 'almeer1') return ALMEER_REACTION_ONE_LINE;
  // Spacer test modes: built-in anchor+spacer, then the owner's own
  // written text verbatim (or the small ALMEER design). Never trimmed.
  if (Object.prototype.hasOwnProperty.call(MID_SPACERS, mode)) {
    return midReaction(mode, getValue(db, 'autoreact_mid_text', ''), getValue(db, 'autoreact_mid_count', ''));
  }
  if (mode === 'default') return String(getValue(db, 'autoreact_default', DEFAULT_REACTION) || DEFAULT_REACTION);
  if (mode === 'normal') {
    const pool = list.length ? list : ['❤️', '😂', '🔥', '😍', '💯', '🥰'];
    return pool[Math.floor(Math.random() * pool.length)];
  }
  if (mode === 'multiple' || mode === 'custom') {
    const customValue = mode === 'custom' ? getValue(db, 'autoreact_custom_emojis', list) : list;
    const pool = Array.isArray(customValue) ? customValue.map(String).filter(Boolean)
      : String(customValue || '').split(',').map((e) => e.trim()).filter(Boolean);
    const safePool = pool.length ? pool : [DEFAULT_REACTION];
    return safePool[Math.floor(Math.random() * safePool.length)];
  }
  // Backward compatibility with 1.0.8 settings.
  const legacy = String(getValue(db, 'autoreact_emoji', DEFAULT_REACTION) || DEFAULT_REACTION).trim();
  if (legacy === 'random' || legacy === 'list') {
    const pool = list.length ? list : RANDOM_SET;
    return pool[Math.floor(Math.random() * pool.length)];
  }
  return String(getValue(db, 'autoreact_default', legacy || DEFAULT_REACTION) || DEFAULT_REACTION);
}

/** What .statusdiag shows as the reaction: exact for deterministic
 * modes (including the two-line ALMEER design), named for random ones. */
function reactionDisplay(db) {
  const mode = String(getValue(db, 'autoreact_mode', '') || '').toLowerCase();
  if (['normal', 'multiple', 'custom'].includes(mode)) return mode + ' (random from list)';
  const legacy = String(getValue(db, 'autoreact_emoji', '') || '').trim();
  if (!mode && (legacy === 'random' || legacy === 'list')) return 'random (from list)';
  return pickEmoji(db);
}

function isAutoViewAllowed(sender, db, altSenders) {
  const mode = String(getValue(db, 'autoview_mode', 'all') || 'all').toLowerCase();
  if (mode !== 'select') return true;
  return isInSelectedList(sender, getValue(db, 'autoview_contacts', []), altSenders);
}

function isAutoReactAllowed(sender, db, altSenders) {
  const scope = String(getValue(db, 'autoreact_scope', 'all') || 'all').toLowerCase();
  if (scope !== 'select') return true;
  return isInSelectedList(sender, getValue(db, 'autoreact_contacts', []), altSenders);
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
  // Baileys 7.2.3+ throws when a status reaction has no participant.
  // handleStatusMessage already skips sender-less statuses; this is the
  // belt-and-braces guard so a reaction can never take the bot down.
  if (!statusKey || !statusKey.participant || !sender) {
    log('warn', `Status ${id} not reacted to: no participant (7.2.3+ would throw).`);
    record.lastReact = { sender, id, emoji: null, time: Date.now(), ok: false, error: 'no status participant' };
    return null;
  }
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
  // Only the poster's own alternate JID counts. remoteJidAlt belongs to
  // the chat (status@broadcast), not the poster — including it let a
  // selected-contacts list match people who were never selected.
  const altSenders = [msg.key?.participantAlt].filter(Boolean);
  const viewOn = await getToggleAsync(db, 'autoviewstatus', true) && isAutoViewAllowed(sender, db, altSenders);
  const reactOn = await getToggleAsync(db, 'autoreactstatus', false) && isAutoReactAllowed(sender, db, altSenders);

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
      autoreactEmoji: reactionDisplay(db),
      autoviewMode: String(getValue(db, 'autoview_mode', 'all') || 'all'),
      autoreactMode: String(getValue(db, 'autoreact_mode', 'default') || 'default'),
      // Effective spacer count when a mid mode is active (the owner's
      // stored 0-30 count, else that mode's calibrated default); null
      // for every other mode.
      autoreactMidCount: resolveMidCount(
        String(getValue(db, 'autoreact_mode', '') || '').toLowerCase(),
        getValue(db, 'autoreact_mid_count', '')),
      autoreactScope: String(getValue(db, 'autoreact_scope', 'all') || 'all'),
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
  RANDOM_SET, ALMEER_REACTION, ALMEER_REACTION_ONE_LINE, DEFAULT_REACTION,
  ALMEER_REACTION_SMALL, MID_PREFIXES, MID_REACTIONS, MID_REACTION_NOTES, midReaction,
  MID_SPACERS, MID_COUNT_MAX, parseMidSpec, resolveMidCount,
  reactionDisplay, isAutoViewAllowed, isAutoReactAllowed, _resetForTests,
};
