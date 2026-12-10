'use strict';
/**
 * ARIES MD — .evolve (dispatcher) + .evolve status
 * Owner only. Routes .evolve subcommands to their handler modules:
 *   status    — this file (viewable by owner)
 *   generate  — ./generate.js (draft a plugin with AI, propose it)
 *   updates   — ./updates.js (list pending proposals)
 *   approve / reject / rollback — ./approve.js (single-use, expiry enforced)
 *
 * Each subcommand module registers its own hidden command name
 * (evolve-generate / evolve-updates / evolve-approve) so the loader
 * never sees a duplicate 'evolve' registration; this dispatcher is
 * the single entry point for the public .evolve command.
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

function shiftCtx(ctx, n) {
  const args = (ctx.args || []).slice(n);
  return Object.assign({}, ctx, {
    args,
    text: args.join(' '),
    command: ctx.command,
  });
}

module.exports = {
  name: 'evolve',
  category: 'evolve',
  commands: ['evolve'],
  aliases: {},
  description: 'Owner only. Manage self-update proposals. Usage: .evolve status | generate <description> | updates | approve <id> | reject <id> | rollback <id>',
  ownerOnly: true,
  execute: async (ctx) => {
    try {
      if (!isOwner(ctx)) {
        await ctx.reply('❌ Only the bot owner can use .evolve.');
        return;
      }
      const sub = ((ctx.args && ctx.args[0]) || '').toLowerCase();

      if (!sub || sub === 'status') {
        // Prefer the update manager's store when present; fall back to the
        // db 'evolve:proposals' list otherwise.
        let proposals = null;
        let um = null;
        try { um = require('../../../lib/updateManager.js'); } catch (_) { um = null; }
        if (um && typeof um.listProposals === 'function') {
          try { proposals = um.listProposals() || []; } catch (_) { proposals = null; }
        }
        if (!proposals) proposals = (await dbGet(ctx, 'evolve:proposals', [])) || [];
        const pending = proposals.filter((p) => p.status === 'pending');
        const approved = proposals.filter((p) => p.status === 'approved');
        const rejected = proposals.filter((p) => p.status === 'rejected');
        const rolledBack = proposals.filter((p) => p.status === 'rolled-back');
        const lines = [
          '🧬 *ARIES MD — Evolve Status*',
          '',
          'Pending: ' + pending.length,
          'Approved: ' + approved.length,
          'Rejected: ' + rejected.length,
          'Rolled back: ' + rolledBack.length,
          '',
        ];
        if (pending.length) {
          lines.push('*Pending proposals:*');
          for (const p of pending) {
            lines.push('• ' + p.id + ' — ' + (p.title || 'Untitled') + ' (risk: ' + (p.risk || 'unknown') + ')');
          }
          lines.push('');
        }
        lines.push(
          'Commands:',
          '.evolve generate <description> — draft a new plugin',
          '.evolve updates — list pending proposals',
          '.evolve approve <id> | reject <id> | rollback <id>'
        );
        await ctx.reply(lines.join('\n'));
        return;
      }

      if (sub === 'generate') {
        const mod = require('./generate.js');
        await mod.execute(shiftCtx(ctx, 0)); // generate.js strips 'generate' itself
        return;
      }
      if (sub === 'updates') {
        const mod = require('./updates.js');
        await mod.execute(shiftCtx(ctx, 0));
        return;
      }
      if (sub === 'approve' || sub === 'reject' || sub === 'rollback') {
        const mod = require('./approve.js');
        await mod.execute(shiftCtx(ctx, 0)); // approve.js reads the verb itself
        return;
      }

      await ctx.reply(
        '❌ Unknown .evolve subcommand "' + sub + '".\n\n' +
        'Usage:\n.evolve status\n.evolve generate <description>\n.evolve updates\n.evolve approve <id>\n.evolve reject <id>\n.evolve rollback <id>'
      );
    } catch (err) {
      try { await ctx.reply('❌ Evolve command failed. Please try again.'); } catch (_) {}
    }
  },
};
