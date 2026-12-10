'use strict';
/**
 * ARIES MD — .evolve approve <id> / .evolve reject <id> / .evolve rollback <id>
 * Owner only. Single-use and expiry are enforced.
 *
 * Source of truth is lib/updateManager.js when it is present: proposals
 * live in its store (db.addProposal/listProposals) and its methods
 * approveProposal(id, ownerJid) / rejectProposal(id, ownerJid) /
 * rollbackProposal(id) return { ok, error? } — a returned ok:false is a
 * refusal, not a success. A db-side 'evolve:proposals' list is only the
 * fallback when the update manager is unavailable.
 */

function isOwner(ctx) {
  const owners = [];
  const cfg = ctx.config || {};
  if (cfg.OWNER_NUMBER) owners.push(String(cfg.OWNER_NUMBER));
  if (cfg.OWNER_NUMBERS) owners.push(...[].concat(cfg.OWNER_NUMBERS));
  if (process.env.OWNER_NUMBER) owners.push(process.env.OWNER_NUMBER);
  if (!owners.length) return false;
  const sender = String(ctx.sender || '').replace(/[^0-9]/g, '');
  return owners.some((o) => {
    const n = String(o).replace(/[^0-9]/g, '');
    return n && (sender === n || sender.endsWith(n));
  });
}

const _mem = new Map();
async function dbGet(ctx, key, def) {
  try {
    if (ctx.db && typeof ctx.db.get === 'function') {
      const v = await ctx.db.get(key);
      return v === undefined || v === null ? def : v;
    }
  } catch (_) {}
  return _mem.has(key) ? _mem.get(key) : def;
}
async function dbSet(ctx, key, val) {
  try {
    if (ctx.db && typeof ctx.db.set === 'function') { await ctx.db.set(key, val); return; }
  } catch (_) {}
  _mem.set(key, val);
}

function loadUpdateManager() {
  try { return require('../../../lib/updateManager.js'); } catch (_) { return null; }
}

module.exports = {
  name: 'evolve-approve',
  category: 'evolve',
  commands: ['evolve-approve'],
  aliases: {},
  description: 'Owner only. Approve, reject or roll back a proposal. Usage: .evolve approve <id> | reject <id> | rollback <id>',
  ownerOnly: true,
  subcommand: 'approve',
  execute: async (ctx) => {
    try {
      if (!isOwner(ctx)) {
        await ctx.reply('❌ Only the bot owner can use .evolve approve/reject/rollback.');
        return;
      }
      const args = (ctx.args || []).slice();
      const verb = (args[0] || '').toLowerCase();
      if (verb !== 'approve' && verb !== 'reject' && verb !== 'rollback') {
        await ctx.reply('❌ Usage: .evolve approve <id> | .evolve reject <id> | .evolve rollback <id>');
        return;
      }
      const id = (args[1] || '').trim();
      if (!id) {
        await ctx.reply('❌ Give a proposal id.\nUsage: .evolve ' + verb + ' <id>\nSee pending ids with .evolve updates');
        return;
      }

      const um = loadUpdateManager();

      // --- Update-manager path (source of truth when present) ---
      let umProposal = null;
      if (um && typeof um.listProposals === 'function') {
        try {
          const all = um.listProposals() || [];
          umProposal = all.find((p) => p.id === id) || null;
        } catch (_) {}
      }
      if (umProposal) {
        if (verb === 'approve') {
          const r = await um.approveProposal(id, ctx.sender);
          if (!r || r.ok === false) {
            await ctx.reply('❌ Could not approve proposal ' + id + ': ' + ((r && r.error) || 'update manager refused.'));
            return;
          }
          await ctx.reply('✅ Proposal ' + id + ' approved and applied.\nTitle: ' + (umProposal.title || 'Untitled') + (r.backupDir ? '\nBackup: ' + r.backupDir : ''));
          return;
        }
        if (verb === 'reject') {
          const r = um.rejectProposal(id, ctx.sender);
          if (!r || r.ok === false) {
            await ctx.reply('❌ Could not reject proposal ' + id + ': ' + ((r && r.error) || 'update manager refused.'));
            return;
          }
          await ctx.reply('🚫 Proposal ' + id + ' rejected. Nothing was changed.');
          return;
        }
        // rollback
        const r = um.rollbackProposal(id);
        if (!r || r.ok === false) {
          await ctx.reply('❌ Could not roll back proposal ' + id + ': ' + ((r && r.error) || 'update manager refused.'));
          return;
        }
        await ctx.reply('↩️ Proposal ' + id + ' rolled back.');
        return;
      }

      // --- DB fallback path (only when the update manager has no such proposal) ---
      const proposals = (await dbGet(ctx, 'evolve:proposals', [])) || [];
      const idx = proposals.findIndex((p) => p.id === id);
      if (idx === -1) {
        await ctx.reply('❌ No proposal with id "' + id + '". See pending ids with .evolve updates');
        return;
      }
      const proposal = proposals[idx];

      if (verb === 'rollback') {
        if (proposal.status !== 'approved') {
          await ctx.reply('❌ Only an approved (applied) proposal can be rolled back. Proposal ' + id + ' is ' + proposal.status + '.');
          return;
        }
      } else {
        // Single-use: a decided proposal cannot be decided again.
        if (proposal.status !== 'pending') {
          await ctx.reply('❌ Proposal ' + id + ' has already been ' + proposal.status + ' — each proposal can only be decided once.');
          return;
        }
        // Expiry.
        if (proposal.expiresAt && new Date(proposal.expiresAt).getTime() < Date.now()) {
          proposals[idx] = Object.assign({}, proposal, { status: 'expired' });
          await dbSet(ctx, 'evolve:proposals', proposals);
          await ctx.reply('❌ Proposal ' + id + ' has expired (expired ' + new Date(proposal.expiresAt).toLocaleString() + ') and can no longer be ' + verb + 'd. Generate a fresh proposal instead.');
          return;
        }
      }

      if (verb === 'approve') {
        proposals[idx] = Object.assign({}, proposal, { status: 'approved', decidedAt: new Date().toISOString() });
        await dbSet(ctx, 'evolve:proposals', proposals);
        await ctx.reply(
          '✅ Proposal ' + id + ' approved (recorded).\n' +
          'Note: the update manager has no record of this proposal, so no files were changed — apply it from the recorded proposal manually.\n' +
          'Title: ' + (proposal.title || 'Untitled')
        );
        return;
      }
      if (verb === 'reject') {
        proposals[idx] = Object.assign({}, proposal, { status: 'rejected', decidedAt: new Date().toISOString() });
        await dbSet(ctx, 'evolve:proposals', proposals);
        await ctx.reply('🚫 Proposal ' + id + ' rejected. Nothing was changed.');
        return;
      }
      // rollback (db path): no update-manager backup exists, so record only.
      proposals[idx] = Object.assign({}, proposal, { status: 'rolled-back', decidedAt: new Date().toISOString() });
      await dbSet(ctx, 'evolve:proposals', proposals);
      await ctx.reply('↩️ Proposal ' + id + ' marked as rolled back (recorded). Note: the update manager has no backup for this proposal, so restore the previous files manually from the recorded proposal.');
    } catch (err) {
      try { await ctx.reply('❌ That evolve action failed. Please try again.'); } catch (_) {}
    }
  },
};
