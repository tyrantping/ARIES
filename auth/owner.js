'use strict';

/**
 * auth/owner.js — resolve the owner JID from config.
 * Normalises OWNER_NUMBER: strips +, spaces and dashes; if it does not
 * already end with @s.whatsapp.net, appends it.
 */

/** Strip formatting from a raw phone number, returning digits only. */
function normaliseNumber(raw) {
  if (!raw) return '';
  return String(raw).replace(/[^0-9]/g, '');
}

/** Resolve the owner JID (e.g. "254712345678@s.whatsapp.net") or null. */
function resolveOwnerJid(config) {
  if (!config || !config.OWNER_NUMBER) return null;
  const raw = String(config.OWNER_NUMBER).trim();
  if (!raw) return null;
  if (raw.includes('@')) return raw; // already a full JID
  const digits = normaliseNumber(raw);
  if (!digits) return null;
  return `${digits}@s.whatsapp.net`;
}

/**
 * Effective owner: env OWNER_NUMBER wins; otherwise the auto-detected
 * linked account stored in the DB (see lib/database.js setDetectedOwner).
 * Returns { digits, lid, source: 'env'|'detected', jid } or null.
 * `lid` is the WhatsApp LID of the linked account when known — a sender
 * may arrive as a LID JID (123…@lid) instead of a phone JID, so the LID
 * is needed for the owner check to match at all.
 */
function resolveEffectiveOwner(config, db) {
  const envDigits = config && config.OWNER_NUMBER
    ? normaliseNumber(config.OWNER_NUMBER) : '';
  if (envDigits) {
    return { digits: envDigits, lid: null, source: 'env', jid: `${envDigits}@s.whatsapp.net` };
  }
  try {
    if (db && typeof db.getDetectedOwner === 'function') {
      const det = db.getDetectedOwner();
      if (det && det.digits) {
        return {
          digits: det.digits,
          lid: det.lid ? String(det.lid).replace(/[^0-9]/g, '') || null : null,
          source: 'detected',
          jid: `${det.digits}@s.whatsapp.net`,
        };
      }
    }
    if (db && typeof db.get === 'function') {
      const raw = db.get('owner', null);
      const d = raw && typeof raw === 'object' ? raw.digits : raw;
      if (d && String(d).replace(/[^0-9]/g, '')) {
        const digits = String(d).replace(/[^0-9]/g, '');
        const lid = raw && typeof raw === 'object' && raw.lid
          ? String(raw.lid).replace(/[^0-9]/g, '') || null : null;
        return { digits, lid, source: 'detected', jid: `${digits}@s.whatsapp.net` };
      }
    }
  } catch { /* no detected owner */ }
  return null;
}

/** Digits of a JID's local part, stripping any :device suffix. */
function jidDigits(jid) {
  if (!jid) return '';
  return String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

/**
 * The LID of a JID, when the JID is a LID JID (123…@lid). Returns '' for
 * phone JIDs. A bare `lid` field on a socket user object is handled by
 * the caller (see jidLidOf below).
 */
function jidLid(jid) {
  if (!jid) return '';
  const s = String(jid);
  const server = s.split('@')[1] || '';
  if (server.split(':')[0] !== 'lid') return '';
  return s.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

/** LID from a socket user object ({ id, lid }) or a JID string. */
function jidLidOf(me) {
  if (!me) return '';
  if (typeof me === 'string') return jidLid(me);
  if (me.lid) return String(me.lid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
  return jidLid(me.id);
}

/**
 * True when `jid` matches the effective owner, by phone digits OR by
 * LID. `sockOrMe` is optional: a live Baileys socket (sock.user) or a
 * user object ({ id, lid }) — the sender also matches when it equals
 * the live linked account, even if the DB save failed.
 */
function isOwnerJid(jid, config, db, sockOrMe) {
  if (!jid) return false;
  const senderDigits = jidDigits(jid);
  const senderLid = jidLid(jid);
  const owner = resolveEffectiveOwner(config, db);
  if (owner) {
    if (senderDigits && owner.digits && senderDigits === owner.digits) return true;
    if (senderLid && owner.lid && senderLid === owner.lid) return true;
    // A LID sender whose LID number equals the stored phone digits is
    // not a match (LID and phone numbers are different namespaces), so
    // no cross-comparison here.
  }
  // Live-socket fallback: the sender is the account this socket is
  // linked as, right now.
  const me = sockOrMe && sockOrMe.user ? sockOrMe.user : sockOrMe;
  if (me) {
    const meDigits = jidDigits(me.id || me);
    const meLid = jidLidOf(me);
    if (senderDigits && meDigits && senderDigits === meDigits) return true;
    if (senderLid && meLid && senderLid === meLid) return true;
    // The linked account's own phone JID vs a LID sender cannot be
    // compared without the stored LID — the DB path above covers it.
  }
  return false;
}

/** True when any owner identity exists at all (env, detected, or live socket). */
function hasAnyOwner(config, db, sockOrMe) {
  if (resolveEffectiveOwner(config, db)) return true;
  if (config && Array.isArray(config.OWNER_NUMBERS) && config.OWNER_NUMBERS.some((n) => normaliseNumber(n))) return true;
  const me = sockOrMe && sockOrMe.user ? sockOrMe.user : sockOrMe;
  if (me && (jidDigits(me.id || me) || jidLidOf(me))) return true;
  return false;
}

function resolveEffectiveOwnerJid(config, db) {
  const eff = resolveEffectiveOwner(config, db);
  return eff ? eff.jid : null;
}

module.exports = { normaliseNumber, resolveOwnerJid, resolveEffectiveOwner, resolveEffectiveOwnerJid, isOwnerJid, jidDigits, jidLid, jidLidOf, hasAnyOwner };
