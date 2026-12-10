'use strict';
/**
 * ARIES MD — .evolve updates (owner only)
 * Lists pending proposals from the update manager when it exposes a list
 * method, otherwise from the db record kept by generate.js. Proposals are
 * shown with id, title, risk and expiry — nothing is applied here.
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

function loadUpdateManager() {
  try { return require('../../../lib/updateManager.js'); } catch (_) { return null; }
}

module.exports = {
  name: 'evolve-updates',
  category: 'evolve',
  commands: ['evolve-updates'],
  aliases: {},
  description: 'Owner only. List pending update proposals. Usage: .evolve updates',
  ownerOnly: true,
  subcommand: 'updates',
  execute: async (ctx) => {
    try {
      if (!isOwner(ctx)) {
        await ctx.reply('❌ Only the bot owner can use .evolve updates.');
        return;
      }
      let proposals = [];
      const um = loadUpdateManager();
      if (um && typeof um.listProposals === 'function') {
        try {
          const out = um.listProposals('pending');
          if (Array.isArray(out)) proposals = out;
        } catch (_) {}
      }
      if (!proposals.length) {
        proposals = (await dbGet(ctx, 'evolve:proposals', [])) || [];
      }
      const pending = proposals.filter((p) => p.status === 'pending');
      if (!pending.length) {
        await ctx.reply('🧬 *Evolve — Updates*\n\nNo pending proposals. Create one with .evolve generate <description>.');
        return;
      }
      const lines = ['🧬 *Evolve — Pending Proposals (' + pending.length + ')*', ''];
      for (const p of pending) {
        const expired = p.expiresAt && new Date(p.expiresAt).getTime() < Date.now();
        const tests = p.tests || p.testResults || [];
        lines.push('• *' + p.id + '* — ' + (p.title || 'Untitled'));
        lines.push('  Risk: ' + (p.risk || 'unknown') + ' · Tests: ' + (tests.map((t) => t.name + '=' + (t.passed ? 'pass' : 'FAIL')).join(', ') || 'none') + ' · ' + (expired ? 'EXPIRED' : 'expires ' + (p.expiresAt ? new Date(p.expiresAt).toLocaleString() : 'unknown')));
      }
      lines.push('', 'Approve: .evolve approve <id> · Reject: .evolve reject <id>');
      await ctx.reply(lines.join('\n'));
    } catch (err) {
      try { await ctx.reply('❌ Could not list proposals.'); } catch (_) {}
    }
  },
};
