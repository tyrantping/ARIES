'use strict';

/**
 * lib/permissions.js — owner / group-admin checks.
 * Group metadata lookups are guarded with try/catch so a failure
 * never crashes command handling (it just denies).
 */

const { resolveOwnerJid } = require('../auth/owner');

/** True when the JID belongs to the configured owner. */
function isOwner(jid, config) {
  if (!jid || !config) return false;
  const ownerJid = resolveOwnerJid(config);
  if (!ownerJid) return false;
  const base = (x) => String(x).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
  return base(jid) === base(ownerJid) && base(jid) !== '';
}

/**
 * True when the JID is an admin of the group.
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

/** Owner gate. Returns {ok:true} or {ok:false, reason}. */
function requireOwner(jid, config) {
  if (isOwner(jid, config)) return { ok: true };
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
