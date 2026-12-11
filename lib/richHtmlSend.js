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
 * (botForwardedMessage → richResponseMessage → unifiedResponse.data),
 * the undocumented Meta AI primitive that rendered an inline card on
 * Android in a Sep 2026 audit. Verified against the INSTALLED Baileys
 * 7.2.0 proto: WAProto.Message.encode/decode round-trips this exact
 * object with the payload intact (see tests/rich-html-send.test.js).
 *
 * Fix (1.0.5): on the user's up-to-date Android WhatsApp, .menu 2 sent
 * with the FOA typename renders as "You sent a message but your version
 * of WhatsApp doesn't support it. Update WhatsApp" — while another
 * bot's Rich HTML renders fine on the same phone. Per the Dec 2026
 * research (~/workspace/research_notes/whatsapp-rich-html-2026-20261209-1457/report.md),
 * the FOA typename is an obfuscated undocumented identifier that can
 * change between WhatsApp versions, and the Sep 2026 audit's
 * verified-working cards used the GenAIaeacdsnwHtmlPrimitive form.
 * The envelope itself is schema-correct (verified against the installed
 * Baileys 7.2.0 proto), so the envelope is byte-identical and ONLY the
 * __typename switches: 'genai' (default, the Sep-2026-audit verified
 * form) or 'foa' (the 1.0.4 form, kept as a fallback in case a client
 * only recognises that one). The active variant is persisted in the DB
 * ('richVariant', default 'genai') and switched with .richvariant
 * (owner only); .richtest sends a tiny card with the current variant
 * so rendering can be tested in seconds without the full menu.
 *
 * Honest limits: the primitive is undocumented; the GenAI form rendered
 * on Android in the Sep 2026 audit; iOS/Web are untested; if a client
 * silently does not render it, .menu 1 (text menu) still works.
 *
 * Safety: cards are validated with lib/richHtml.js validateCard — a
 * card >= 500KB is never sent (the text menu is used instead). If the
 * inline send throws (or relayMessage is missing), fall back to the
 * old document send + plain text, and log it. Never send nothing
 * silently.
 */

const logger = require('./logger');
const { validateCard } = require('./richHtml');

// The two known __typename forms for the Rich HTML primitive.
const FOA_TYPENAME = 'FOAHtmlPrimitiveDemoDONOTUSE';
const GENAI_TYPENAME = 'GenAIaeacdsnwHtmlPrimitive';

// Kept for backward compatibility: the default (GenAI) typename.
const PRIMITIVE_TYPENAME = GENAI_TYPENAME;

const VARIANTS = {
  genai: GENAI_TYPENAME,
  foa: FOA_TYPENAME,
};

/**
 * Normalise a variant value to 'genai' | 'foa'. Accepts the variant
 * key ('genai' / 'foa') or the full typename string; anything else
 * (including undefined/null) falls back to the default 'genai'.
 */
function resolveRichVariant(variant) {
  const v = String(variant || '').trim().toLowerCase();
  if (v === 'foa' || v === FOA_TYPENAME.toLowerCase()) return 'foa';
  return 'genai';
}

/** Resolve a variant (key or typename) to its __typename string. */
function resolveRichTypename(variant) {
  return VARIANTS[resolveRichVariant(variant)];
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
 * Build the rich-response envelope for a card. `title` is the short
 * text shown with the card; `html` is the full card HTML. `variant`
 * selects the __typename ('genai' by default, 'foa' for the 1.0.4
 * form) — the envelope is otherwise byte-identical.
 */
function buildRichResponseMessage(title, html, variant) {
  const payload = JSON.stringify({
    sections: [
      {
        view_model: {
          primitive: { __typename: resolveRichTypename(variant), payload: html },
        },
      },
    ],
  });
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

/**
 * Send an inline Rich HTML card.
 *   sendRichHtml(sock, chatId, { title, html, fallbackText, fileName, variant })
 * `variant` ('genai' | 'foa', default 'genai') selects the __typename.
 * Returns { ok, method } where method is 'inline' | 'document-fallback'.
 * On validation failure returns { ok:false, reason:'validation',
 * violations } and sends NOTHING (caller falls back to plain text).
 * On relay failure it falls back to the old document send (with
 * fallbackText as caption) and returns { ok:false, method:
 * 'document-fallback', error }.
 */
async function sendRichHtml(sock, chatId, opts) {
  const { title, html, fallbackText, fileName, variant } = opts || {};
  const validation = validateCard(html || '');
  if (!validation.ok) {
    logger.warn('richhtml', `Card failed validation (${validation.violations.join(' ')}). Sending text instead.`);
    return { ok: false, reason: 'validation', violations: validation.violations };
  }
  if (sock && typeof sock.relayMessage === 'function') {
    try {
      // NOTE: relayMessage destructures its options argument, so an
      // explicit {} must be passed — relayMessage(jid, msg) with no
      // third argument throws.
      await sock.relayMessage(chatId, buildRichResponseMessage(title, html, variant), {});
      return { ok: true, method: 'inline' };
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
        document: Buffer.from(html, 'utf8'),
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
  buildRichResponseMessage,
  decodeRichResponseData,
  sendRichHtml,
  getStoredRichVariant,
  resolveRichVariant,
  resolveRichTypename,
  FOA_TYPENAME,
  GENAI_TYPENAME,
  VARIANTS,
  PRIMITIVE_TYPENAME,
};
