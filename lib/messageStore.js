'use strict';

/**
 * lib/messageStore.js — bounded in-memory store of incoming messages,
 * backing anti-delete / anti-edit.
 *
 * What is stored per message: sender, chat, readable text (capped),
 * a media DESCRIPTOR (kind, mimetype, file name, caption) — never full
 * media bytes, except for small media (declared size at or under
 * MAX_SMALL_MEDIA_BYTES, default 1 MB) when a downloader is supplied,
 * and only while the total byte budget allows.
 *
 * What is NEVER stored: view-once payloads (wrapped viewOnceMessage /
 * viewOnceMessageV2 / V2Extension, or a media node with viewOnce: true),
 * protocol messages, reactions, the bot's own messages, or statuses.
 * View-once media belongs to the view-once subsystem, not this cache.
 *
 * Bounds: MAX_ENTRIES entries (default 1000) and MAX_TOTAL_BYTES
 * (default 8 MB) across text + stored media bytes; oldest entries are
 * evicted first (FIFO). Entries older than TTL_MS (default 48 h) are
 * dropped lazily on insert.
 *
 * The store is synchronous on the hot path: the entry (text +
 * descriptor) is recorded the moment the message is seen, before any
 * media download starts, so a revoke that arrives a moment later still
 * finds the original. Media download, when enabled, is fire-and-forget.
 */

const WRAPPERS = [
  'ephemeralMessage',
  'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension',
  'documentWithCaptionMessage', 'deviceSentMessage', 'editedMessage',
  'associatedChildMessage',
];

const MEDIA_KINDS = {
  imageMessage: 'image',
  videoMessage: 'video',
  ptvMessage: 'video',
  audioMessage: 'audio',
  stickerMessage: 'sticker',
  documentMessage: 'document',
};

const DEFAULTS = {
  maxEntries: 1000,
  maxTotalBytes: 8 * 1024 * 1024,
  maxSmallMediaBytes: 1 * 1024 * 1024,
  maxTextChars: 4000,
  ttlMs: 48 * 3600 * 1000,
};

/** Peel ephemeral / view-once / device-sent wrappers. Returns the real content + whether a view-once wrapper was crossed. */
function unwrapMessage(message) {
  let m = message || {};
  let viewOnce = false;
  for (let i = 0; i < 8; i++) {
    let next = null;
    for (const w of WRAPPERS) {
      const inner = m?.[w]?.message;
      if (inner) {
        if (w.startsWith('viewOnce')) viewOnce = true;
        next = inner;
        break;
      }
    }
    if (!next) break;
    m = next;
  }
  return { content: m || {}, viewOnce };
}

/** Readable text of an (already unwrapped) message content object. */
function extractText(content) {
  content = content || {};
  if (typeof content.conversation === 'string' && content.conversation) return content.conversation;
  if (content.extendedTextMessage?.text) return content.extendedTextMessage.text;
  for (const k of Object.keys(MEDIA_KINDS)) {
    if (content[k]?.caption) return content[k].caption;
  }
  return '';
}

/**
 * Describe an (already unwrapped) message: kind, readable text, and the
 * media node if any. Non-text, non-media kinds get a short label.
 */
function describeMessageContent(content) {
  content = content || {};
  for (const k of Object.keys(MEDIA_KINDS)) {
    const node = content[k];
    if (node) {
      return {
        kind: MEDIA_KINDS[k],
        nodeKey: k,
        node,
        text: node.caption || '',
        viewOnce: node.viewOnce === true,
      };
    }
  }
  const text = extractText(content);
  if (text) return { kind: 'text', text, node: null, viewOnce: false };
  if (content.contactMessage) {
    return { kind: 'contact', text: `[contact] ${content.contactMessage.displayName || ''}`.trim(), node: null, viewOnce: false };
  }
  if (content.contactsArrayMessage) return { kind: 'contact', text: '[contacts]', node: null, viewOnce: false };
  if (content.locationMessage || content.liveLocationMessage) {
    const l = content.locationMessage || content.liveLocationMessage;
    return { kind: 'location', text: `[location] ${l.name || ''} ${l.degreesLatitude ?? ''},${l.degreesLongitude ?? ''}`.trim(), node: null, viewOnce: false };
  }
  const poll = content.pollCreationMessage || content.pollCreationMessageV2 || content.pollCreationMessageV3;
  if (poll) return { kind: 'poll', text: `[poll] ${poll.name || ''}`.trim(), node: null, viewOnce: false };
  return { kind: 'other', text: '', node: null, viewOnce: false };
}

function createMessageStore(options) {
  const opts = { ...DEFAULTS, ...(options || {}) };
  const entries = new Map(); // message id -> record (insertion order = oldest first)
  let totalBytes = 0;

  function entryBytes(rec) {
    return (rec.text ? Buffer.byteLength(rec.text, 'utf8') : 0) + (rec.mediaBuffer ? rec.mediaBuffer.length : 0);
  }

  function drop(id) {
    const rec = entries.get(id);
    if (!rec) return;
    totalBytes -= rec.bytes || 0;
    entries.delete(id);
  }

  function evict() {
    const cutoff = Date.now() - opts.ttlMs;
    for (const [id, rec] of entries) {
      if (entries.size <= opts.maxEntries && totalBytes <= opts.maxTotalBytes && rec.ts > cutoff) break;
      drop(id);
    }
  }

  /**
   * Record one incoming message. Returns the stored record, or null when
   * the message must not be cached (own message, status, protocol,
   * reaction, view-once, or nothing readable to keep).
   * `downloader` (optional): async (node, kind) => Buffer|null, used
   * only for small media (see header). The entry is stored synchronously
   * before any download starts.
   */
  function cacheIncomingMessage(msg, cacheOpts) {
    if (!msg?.message || !msg.key?.id) return null;
    if (msg.key.fromMe) return null;
    const chatId = msg.key.remoteJid || '';
    if (!chatId || chatId === 'status@broadcast') return null;

    const { content, viewOnce: wrapped } = unwrapMessage(msg.message);
    // Protocol messages (revoke / edit) are events, not content to keep.
    if (content.protocolMessage) return null;
    if (content.reactionMessage) return null;

    const d = describeMessageContent(content);
    const isViewOnce = wrapped || d.viewOnce;
    // View-once payloads are never stored here.
    if (isViewOnce) return null;
    if (d.kind === 'other' && !d.text) return null;

    const id = msg.key.id;
    if (entries.has(id)) return entries.get(id); // redelivery: keep the first copy
    const sender = msg.key.participant || chatId;
    const text = String(d.text || '').slice(0, opts.maxTextChars);
    const rec = {
      id,
      chatId,
      sender,
      senderName: msg.pushName || '',
      ts: Date.now(),
      kind: d.kind,
      text,
      media: null,
      mediaBuffer: null,
      bytes: 0,
    };
    if (d.node) {
      rec.media = {
        kind: d.kind,
        nodeKey: d.nodeKey,
        mimetype: d.node.mimetype || '',
        fileName: d.node.fileName || '',
        caption: d.node.caption || '',
      };
    }
    rec.bytes = entryBytes(rec);
    entries.set(id, rec);
    totalBytes += rec.bytes;
    evict();

    // Small media only, fire-and-forget, and only when the sender
    // declared a size we can trust. Unknown-size media is never fetched.
    const downloader = cacheOpts && cacheOpts.downloader;
    if (downloader && d.node) {
      const declared = Number(d.node.fileLength?.low ?? d.node.fileLength ?? 0);
      if (declared > 0 && declared <= opts.maxSmallMediaBytes) {
        Promise.resolve()
          .then(() => downloader(d.node, d.kind))
          .then((buf) => {
            if (!buf || !Buffer.isBuffer(buf)) return;
            if (buf.length > opts.maxSmallMediaBytes) return;
            const cur = entries.get(id);
            if (!cur) return; // evicted while downloading
            totalBytes -= cur.bytes;
            cur.mediaBuffer = buf;
            cur.bytes = entryBytes(cur);
            totalBytes += cur.bytes;
            evict();
          })
          .catch(() => { /* a failed pre-download leaves the descriptor; the report says so */ });
      }
    }
    return rec;
  }

  function get(id) {
    return entries.get(id) || null;
  }

  function remove(id) {
    drop(id);
  }

  function clear() {
    entries.clear();
    totalBytes = 0;
  }

  function stats() {
    return { entries: entries.size, bytes: totalBytes };
  }

  return { cacheIncomingMessage, get, remove, clear, stats };
}

// Default singleton used by the running bot (index.js wiring).
const messageStore = createMessageStore();

function _resetForTests() {
  messageStore.clear();
}

module.exports = {
  createMessageStore,
  messageStore,
  unwrapMessage,
  extractText,
  describeMessageContent,
  // Convenience wrappers bound to the default singleton.
  cacheIncomingMessage: (msg, opts) => messageStore.cacheIncomingMessage(msg, opts),
  getCached: (id) => messageStore.get(id),
  removeCached: (id) => messageStore.remove(id),
  _stats: () => messageStore.stats(),
  _resetForTests,
};
