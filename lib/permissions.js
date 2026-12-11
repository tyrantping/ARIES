'use strict';

/**
 * lib/permissions.js — owner / group-admin checks.
 * Group metadata lookups are guarded with try/catch so a failure
 * never crashes command handling (it just denies).
 *
 * Owner matching (1.0.4): the sender may arrive as a phone JID
 * (2547…@s.whatsapp.net), a LID JID (123…@lid), or with a :device
 * suffix. The effective owner is env OWNER_NUMBER, else the
 * auto-detected linked account (digits + LID when known). A sender
 * matches on phone digits OR on LID, and also against the live
 * socket's linked identity when one is passed in — so the check
 * works even if the DB save failed.
 */

const { isOwnerJid, hasAnyOwner, normaliseNumber } = require('../auth/owner');

/**
 * True when the JID belongs to the effective owner. `db` is the third
 * argument; callers that pass none fall back to env-only. `sockOrMe`
 * (optional, 4th arg) is a live Baileys socket or a { id, lid } user
 * object — the live linked identity is also accepted.
 */
function isOwner(jid, config, db, sockOrMe) {
  if (!jid || !config) return false;
  // Manually configured extra owner numbers still work.
  if (Array.isArray(config.OWNER_NUMBERS)) {
    const senderDigits = String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    for (const n of config.OWNER_NUMBERS) {
      const d = normaliseNumber(n);
      if (d && senderDigits && senderDigits === d) return true;
    }
  }
  return isOwnerJid(jid, config, db, sockOrMe);
}

/**
 * True when a JID is an admin of the group.
 * @param {object} sock - Baileys socket
 * @param {string} groupId - group JID
 * @param {string} jid - participant JID
 */
async function isGroupAdmin(sock, groupId, jid) {
  if (!sock || !groupId || !jid) return false;
  try {
    const metadata = await sock.groupMetadata(groupId);
    const participants = (metadata && metadata.participants) || [];
    const me = participants.find((p) => String(p.id).split(':')[0] === String(jid).split(':')[0]);
    return !!me && (me.admin === 'admin' || me.admin === 'superadmin');
  } catch {
    return false;
  }
}

/**
 * Owner gate. Returns {ok:true} or {ok:false, reason}.
 * Safety rule: if NO owner can be resolved at all (no env, no
 * detected owner, no live socket identity), owner commands stay
 * denied — "no owner" never means "everyone is owner". The reason
 * then says how to fix it (link the bot, or set OWNER_NUMBER).
 */
function requireOwner(jid, config, db, sockOrMe) {
  if (isOwner(jid, config, db, sockOrMe)) return { ok: true };
  if (!hasAnyOwner(config, db, sockOrMe)) {
    return {
      ok: false,
      reason: 'No owner is set yet — link the bot (the person who links it becomes the owner) or set OWNER_NUMBER on the host.',
    };
  }
  return { ok: false, reason: 'This command is for the bot owner only.' };
}

/** Group-admin gate. Returns {ok:true} or {ok:false, reason}. */
async function requireAdmin(sock, groupId, jid) {
  if (!groupId) return { ok: false, reason: 'This command only works in groups.' };
  const admin = await isGroupAdmin(sock, groupId, jid);
  if (admin) return { ok: true };
  return { ok: false, reason: 'This command is for group admins only.' };
}

module.exports = { isOwner, isGroupAdmin, requireOwner, requireAdmin };
