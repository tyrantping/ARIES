'use strict';

/**
 * lib/richHtmlSend.js — send a Rich HTML card as an IN-CHAT card, not a
 * downloadable file.
 *
 * Bug (1.0.3): menu.js / richmenu.js / richvideo.js / richplayer.js sent
 * the HTML as { document: Buffer, mimetype: 'text/html', fileName:
 * 'aries-menu.html' }. That is WhatsApp's standalone-document pattern —
 * it ALWAYS shows as a file to download, never as an in-chat card.
 *
 * Fix (1.0.4): send the HTML through the FOA primitive envelope
 * (botForwardedMessage → richResponseMessage → unifiedResponse.data).
 * Verified against the INSTALLED Baileys 7.2.0 proto: WAProto.Message
 * encode/decode round-trips the object with the payload intact (see
 * tests/rich-html-send.test.js).
 *
 * Fix (1.0.5/1.0.6): the 1.0.4 FOA typename rendered on the user's
 * up-to-date Android WhatsApp as "You sent a message but your version
 * of WhatsApp doesn't support it. Update WhatsApp", while another
 * bot's Rich HTML rendered fine on the same phone. 1.0.5 guessed the
 * primitive was a different typename ('GenAIaeacdsnwHtmlPrimitive',
 * from the Sep 2026 audit) — but the envelope around it was still
 * ARIES's own flat-JSON shape, and that guess never rendered on the
 * user's phone either.
 *
 * Fix (1.0.7): use the full proven transport shape — the shape that
 * renders on the user's phone — reimplemented here in ARIES's own
 * code (no code copied from the reference bot, and no other bot's
 * branding):
 *   - unifiedResponse.data is a GenAIUnifiedResponse object, NOT the
 *     flat sections shape: { __typename: 'GenAIUnifiedResponse',
 *     response_id: <random UUID>, sections: [{
 *     __typename: 'GenAIUnifiedResponseSection', view_model: {
 *     __typename: 'GenAISingleLayoutViewModel', primitive: {
 *     __typename: 'FOAHtmlPrimitiveDemoDONOTUSE', payload: <html>,
 *     trusted_sources: [] } } }] }. ARIES has no trusted URL, so
 *     trusted_sources is always [].
 *   - messageContextInfo carries deviceListMetadata ({}),
 *     deviceListMetadataVersion 2, and botMetadata with
 *     messageDisclaimerText '' and botResponseId = the SAME
 *     response_id as the unified response.
 *   - richResponseMessage.contextInfo carries forwardingScore 1,
 *     isForwarded true, forwardedAiBotMessageInfo { botJid:
 *     '867051314767696@bot' } and forwardOrigin 4, plus the quoted
 *     stanza info when replying. That forwardedAiBotMessageInfo is
 *     the protocol forwarding marker from the proven reference
 *     shape; the card content itself is branded ARIES MD.
 *   - The submessage text is `> <short title>` (the short title is
 *     used because ARIES's fallbackText is the full plain-text
 *     fallback, not a short label).
 *   - The message is built with Baileys generateWAMessageFromContent
 *     (proto.Message.fromObject first) and sent with
 *     sock.relayMessage(jid, built.message, { messageId:
 *     built.key.id }). If this Baileys build lacks
 *     generateWAMessageFromContent, the SAME payload object is
 *     relayed directly instead.
 *
 * Variant mechanism (1.0.7): `.richvariant` now selects the ENVELOPE
 * shape, not just a typename — 'genai' (default) is the full proven
 * shape above; 'foa' is the old 1.0.4 flat-JSON envelope (legacy
 * fallback). Both shapes use the FOA HTML primitive; the 1.0.5
 * 'GenAIaeacdsnwHtmlPrimitive' typename is retired — it never
 * rendered on the user's phone. The active variant is persisted in
 * the DB ('richVariant', default 'genai') and switched with
 * .richvariant (owner only); .richtest sends a tiny card with the
 * current variant so rendering can be tested in seconds without the
 * full menu.
 *
 * Honest limits: the primitive is undocumented; the proven shape
 * renders on the user's Android phone; iOS/Web are untested; if a
 * client silently does not render it, .menu 1 (text menu) still
 * works.
 *
 * Safety: cards are validated with lib/richHtml.js validateCard — a
 * card >= 500KB is never sent (the text menu is used instead). If
 * the inline send throws (or relayMessage is missing), fall back to
 * the old document send + plain text, and log it. Never send nothing
 * silently.
 */

const crypto = require('crypto');
const logger = require('./logger');
const { validateCard } = require('./richHtml');
const { themedShell } = require('./richThemes');

// __typename values of the proven (1.0.7 'genai') envelope shape.
const GENAI_RESPONSE_TYPENAME = 'GenAIUnifiedResponse';
const GENAI_SECTION_TYPENAME = 'GenAIUnifiedResponseSection';
const GENAI_VIEW_MODEL_TYPENAME = 'GenAISingleLayoutViewModel';
// The HTML primitive typename used inside the proven shape (and inside
// the legacy 1.0.4 flat shape). 1.0.5's 'GenAIaeacdsnwHtmlPrimitive'
// typename is retired — it never rendered on the user's phone.
const FOA_TYPENAME = 'FOAHtmlPrimitiveDemoDONOTUSE';

// The proven shape's top-level __typename; kept as GENAI_TYPENAME so
// .richvariant can name the default variant. The primitive inside it
// is FOA_TYPENAME (see PRIMITIVE_TYPENAME).
const GENAI_TYPENAME = GENAI_RESPONSE_TYPENAME;

// The HTML primitive typename used by both variants in 1.0.7.
const PRIMITIVE_TYPENAME = FOA_TYPENAME;

// The forwarding marker bot JID from the proven reference shape.
// It is a protocol field, not a sender identity: the card content
// itself is branded ARIES MD.
const FORWARDED_BOT_JID = '867051314767696@bot';

/**
 * Normalise a variant value to 'genai' | 'foa'. Accepts the variant
 * key ('genai' / 'foa') or a known typename string; anything else
 * (including undefined/null) falls back to the default 'genai'.
 */
function resolveRichVariant(variant) {
  const v = String(variant || '').trim().toLowerCase();
  if (v === 'foa' || v === FOA_TYPENAME.toLowerCase()) return 'foa';
  return 'genai';
}

/**
 * Resolve a variant (key or typename) to the HTML primitive
 * __typename it uses. In 1.0.7 both variants use the FOA primitive —
 * the variant selects the ENVELOPE shape, not the typename — so this
 * always returns FOA_TYPENAME. Kept for callers that need the
 * primitive typename for a variant.
 */
function resolveRichTypename(/* variant */) {
  return FOA_TYPENAME;
}

/**
 * Read the persisted variant from a DB-like object (db.getValue).
 * Works with sync or async getValue; any failure returns 'genai'.
 */
async function getStoredRichVariant(db) {
  try {
    if (db && typeof db.getValue === 'function') {
      const v = await db.getValue('richVariant', 'genai');
      return resolveRichVariant(v);
    }
  } catch (_) { /* fall through to the default */ }
  return 'genai';
}

/**
 * Build the proven GenAIUnifiedResponse object for a card's HTML.
 * ARIES has no trusted URL, so trusted_sources is always [].
 */
function buildUnifiedHtml(html) {
  return {
    __typename: GENAI_RESPONSE_TYPENAME,
    response_id: crypto.randomUUID(),
    sections: [{
      __typename: GENAI_SECTION_TYPENAME,
      view_model: {
        __typename: GENAI_VIEW_MODEL_TYPENAME,
        primitive: {
          __typename: FOA_TYPENAME,
          payload: String(html || ''),
          trusted_sources: [],
        },
      },
    }],
  };
}

/**
 * Build the old 1.0.4 flat-JSON unified object (legacy 'foa' shape):
 * a bare sections array with no response __typename, no response_id,
 * and no section/view-model typenames.
 */
function buildLegacyUnifiedHtml(html) {
  return {
    sections: [{
      view_model: {
        primitive: { __typename: FOA_TYPENAME, payload: String(html || '') },
      },
    }],
  };
}

/**
 * Build the rich-response envelope for a card. `title` is the short
 * text shown with the card; `html` is the full card HTML. `variant`
 * selects the envelope shape ('genai' by default — the full proven
 * shape; 'foa' — the old 1.0.4 flat-JSON envelope). `opts` may carry
 * `fallbackText` (the short `> ` line shown with the card; defaults
 * to `title`) and `quoted` (the message being replied to, for the
 * quoted stanza info in the proven shape's contextInfo).
 */
function buildRichResponseMessage(title, html, variant, opts) {
  const { fallbackText, quoted } = opts || {};
  if (resolveRichVariant(variant) === 'foa') {
    // Legacy 1.0.4 flat shape: bare envelope, plain title submessage.
    const payload = JSON.stringify(buildLegacyUnifiedHtml(html));
    return {
      botForwardedMessage: {
        message: {
          richResponseMessage: {
            messageType: 1,
            submessages: [{ messageType: 2, messageText: title || 'ARIES MD' }],
            unifiedResponse: { data: Buffer.from(payload).toString('base64') },
          },
        },
      },
    };
  }

  // Proven shape (default 'genai').
  const unified = buildUnifiedHtml(html);
  const unifiedData = Buffer.from(JSON.stringify(unified), 'utf8').toString('base64');
  const shortText = fallbackText || title || 'ARIES MD';
  return {
    messageContextInfo: {
      deviceListMetadata: {},
      deviceListMetadataVersion: 2,
      botMetadata: {
        messageDisclaimerText: '',
        botResponseId: unified.response_id,
      },
    },
    botForwardedMessage: {
      message: {
        richResponseMessage: {
          messageType: 1,
          submessages: [{ messageType: 2, messageText: `> ${shortText}` }],
          unifiedResponse: { data: unifiedData },
          contextInfo: {
            forwardingScore: 1,
            isForwarded: true,
            forwardedAiBotMessageInfo: { botJid: FORWARDED_BOT_JID },
            forwardOrigin: 4,
            ...(quoted && quoted.key ? {
              stanzaId: quoted.key.id,
              participant: quoted.key.participant || quoted.participant || quoted.key.remoteJid,
              ...(quoted.message ? { quotedMessage: quoted.message } : {}),
            } : {}),
          },
        },
      },
    },
  };
}

/**
 * Decode the unifiedResponse.data of a (possibly decoded) envelope back
 * to the payload object. Handles both forms: protobufjs decodes a bytes
 * field to a Buffer of the raw JSON, while a plain object may still hold
 * the base64 string. Used by tests; also handy for logging.
 */
function decodeRichResponseData(data) {
  if (!data) return null;
  const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
    } catch {
      return null;
    }
  }
}

// Test-only seam: override the Baileys module used by sendRichHtml,
// e.g. to simulate a build without generateWAMessageFromContent.
// Pass null/undefined to restore the real module.
let baileysOverride = null;
function setBaileysOverride(impl) {
  baileysOverride = impl || null;
}
function getBaileys() {
  if (baileysOverride) return baileysOverride;
  try {
    return require('@whiskeysockets/baileys');
  } catch (_) {
    return null;
  }
}

/**
 * Send an inline Rich HTML card.
 *   sendRichHtml(sock, chatId, { title, html, fallbackText, fileName, variant, quoted, themeName })
 * `variant` ('genai' | 'foa', default 'genai') selects the envelope
 * shape. `quoted` is the message being replied to (optional).
 * `themeName` (optional, 1.0.8) is a theme from lib/richThemes
 * ('hacker' | 'classic' | 'neon' | 'vapor' | 'arcade' | 'glass' |
 * 'auto'): when provided, the HTML is wrapped with
 * themedShell(themeName, html) BEFORE validation and sending, so the
 * size guard applies to the final themed card. When absent, behaviour
 * is unchanged — the HTML is sent exactly as given, unwrapped.
 * The `> ` line on the card uses the short `title`; `fallbackText` is
 * the full plain-text fallback used as the document-fallback caption.
 * Returns { ok, method, via } where method is 'inline' |
 * 'document-fallback' and via is 'generate' (built with Baileys
 * generateWAMessageFromContent) | 'direct-relay' (Baileys lacked it,
 * same payload relayed directly).
 * On validation failure returns { ok:false, reason:'validation',
 * violations } and sends NOTHING (caller falls back to plain text).
 * On relay failure it falls back to the old document send (with
 * fallbackText as caption) and returns { ok:false, method:
 * 'document-fallback', error }.
 */
async function sendRichHtml(sock, chatId, opts) {
  const { title, html, fallbackText, fileName, variant, quoted, themeName } = opts || {};
  // Theme first (1.0.8): the <500KB guard must apply to the final
  // themed card, and the document fallback must carry the same HTML.
  // Without themeName the HTML passes through untouched.
  const finalHtml = themeName ? themedShell(themeName, html || '') : (html || '');
  const validation = validateCard(finalHtml);
  if (!validation.ok) {
    logger.warn('richhtml', `Card failed validation (${validation.violations.join(' ')}). Sending text instead.`);
    return { ok: false, reason: 'validation', violations: validation.violations };
  }
  // The `> ` line is the short title, not the full plain-text fallback.
  const payload = buildRichResponseMessage(title, finalHtml, variant, { fallbackText: title, quoted });
  if (sock && typeof sock.relayMessage === 'function') {
    try {
      const baileys = getBaileys();
      const generate = baileys && baileys.generateWAMessageFromContent;
      const proto = baileys && baileys.proto;
      if (proto && proto.Message && typeof proto.Message.fromObject === 'function' && typeof generate === 'function') {
        const content = proto.Message.fromObject(payload);
        // Baileys crashes on a quoted key without .message, so only
        // pass quoted through when it has one.
        const built = generate(chatId, content, { quoted: quoted && quoted.message ? quoted : undefined });
        await sock.relayMessage(chatId, built.message, { messageId: built.key.id });
        logger.info('richhtml', `Inline card sent (generate) jid=${chatId} id=${built.key && built.key.id ? built.key.id : 'unknown'}`);
        return { ok: true, method: 'inline', via: 'generate' };
      }
      // Baileys lacks generateWAMessageFromContent: relay the same
      // payload object directly.
      // NOTE: relayMessage destructures its options argument, so an
      // explicit {} must be passed — relayMessage(jid, msg) with no
      // third argument throws.
      await sock.relayMessage(chatId, payload, {});
      return { ok: true, method: 'inline', via: 'direct-relay' };
    } catch (err) {
      logger.warn('richhtml', `Inline card send failed (${err.message}) — falling back to document send.`);
      // fall through to the document fallback below
    }
  } else {
    logger.warn('richhtml', 'relayMessage is not available on this socket — falling back to document send.');
  }
  // Document fallback: the old behaviour, plus plain text so the user
  // still gets the content even where the file is not opened.
  try {
    if (sock && typeof sock.sendMessage === 'function') {
      await sock.sendMessage(chatId, {
        document: Buffer.from(finalHtml, 'utf8'),
        mimetype: 'text/html',
        fileName: fileName || 'aries-card.html',
        caption: fallbackText || undefined,
      });
      return { ok: false, method: 'document-fallback', error: 'inline send unavailable' };
    }
  } catch (err) {
    logger.error('richhtml', `Document fallback also failed: ${err.message}`);
  }
  return { ok: false, reason: 'no-sender', method: 'none' };
}

module.exports = {
  buildUnifiedHtml,
  buildLegacyUnifiedHtml,
  buildRichResponseMessage,
  decodeRichResponseData,
  sendRichHtml,
  getStoredRichVariant,
  resolveRichVariant,
  resolveRichTypename,
  setBaileysOverride,
  FOA_TYPENAME,
  GENAI_TYPENAME,
  GENAI_RESPONSE_TYPENAME,
  GENAI_SECTION_TYPENAME,
  GENAI_VIEW_MODEL_TYPENAME,
  FORWARDED_BOT_JID,
  PRIMITIVE_TYPENAME,
};
