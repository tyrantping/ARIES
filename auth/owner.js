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

/** True when the JID is the configured owner. */
function isOwnerJid(jid, config) {
  const owner = resolveOwnerJid(config);
  if (!owner || !jid) return false;
  const base = (x) => String(x).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
  return base(jid) === base(owner) && base(jid) !== '';
}

module.exports = { normaliseNumber, resolveOwnerJid, isOwnerJid };
