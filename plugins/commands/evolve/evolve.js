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
  // 1.0.4: use the shared owner check (lib/permissions.js) — it knows the
  // auto-detected owner (digits + LID) and the live socket identity. The
  // old local version only read env OWNER_NUMBER, so the auto-detected
  // owner was denied here even though the command handler let them in.
  try {
    const permissions = require('../../../lib/permissions');
    if (permissions.isOwner(ctx.sender, ctx.config || {}, ctx.db, ctx.sock)) return true;
  } catch (_) {}
  return false;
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

/**
 * Render the `.evolve status` text from the proposal counts and the last
 * discovery record (lib/updateManager.js runDiscoveryPass stores it as
 * 'evolveDiscovery': { at, finishedAt, pending, baileysInstalled,
 * baileysLatest, baileysUpdateAvailable, registryOk, registryError,
 * pluginErrors }). Exported for tests — the status must show what was
 * actually checked, not just "0 pending".
 *
 * @param {Object} o
 * @param {Array}  o.pending, o.approved, o.rejected, o.rolledBack — proposals
 * @param {Object|null} o.lastDisc — discovery record, or null when no pass ran
 * @param {number|null} o.pluginCount — loader plugin count, null if unknown
 * @param {number|null} o.pluginErrors — plugin load errors (record count wins)
 */
function buildStatusText({ pending, approved, rejected, rolledBack, lastDisc, pluginCount, pluginErrors }) {
  const pendingCount = (pending || []).length;
  const lines = [
    '🧬 *ARIES MD — Evolve Status*',
    '',
    'Pending: ' + pendingCount + (pendingCount === 0 ? ' — Checked, nothing pending' : ''),
    'Approved: ' + (approved || []).length,
    'Rejected: ' + (rejected || []).length,
    'Rolled back: ' + (rolledBack || []).length,
  ];
  if (lastDisc && lastDisc.at) {
    lines.push('Last discovery: ' + lastDisc.at);
    if (lastDisc.error) {
      lines.push('Discovery error: ' + lastDisc.error);
    } else {
      // Baileys: installed vs latest known.
      const installed = lastDisc.baileysInstalled || 'unknown';
      const latest = lastDisc.baileysLatest || 'unknown';
      let baileysLine = 'Baileys: installed ' + installed + ', latest known ' + latest;
      if (lastDisc.baileysUpdateAvailable) {
        baileysLine += ' — update available (nothing installed without owner approval)';
      } else if (lastDisc.baileysInstalled && lastDisc.baileysLatest) {
        baileysLine += ' — up to date';
      }
      lines.push(baileysLine);
      // Registry: reachable, or the exact error when blocked (e.g. the
      // panel network blocking npmjs.org).
      if (lastDisc.registryOk) {
        lines.push('Registry: reachable');
      } else if (lastDisc.registryError) {
        lines.push('Registry: unreachable — ' + lastDisc.registryError);
      } else {
        lines.push('Registry: not checked');
      }
    }
  } else {
    lines.push('Last discovery: never yet — runs on the first connection after boot');
    lines.push('Baileys: unknown — no discovery pass has run yet');
    lines.push('Registry: not checked yet');
  }
  // Plugin-load health: loader count when available, error count from the
  // discovery record (falls back to the loader's recorded errors).
  if (pluginCount != null && pluginErrors != null) {
    lines.push('Plugins: ' + pluginCount + ' loaded, ' + pluginErrors + ' load error' + (pluginErrors === 1 ? '' : 's'));
  } else if (pluginCount != null) {
    lines.push('Plugins: ' + pluginCount + ' loaded (load errors not recorded yet)');
  } else if (pluginErrors != null) {
    lines.push('Plugins: ' + pluginErrors + ' load error' + (pluginErrors === 1 ? '' : 's') + ' recorded (loaded count unknown)');
  } else {
    lines.push('Plugins: not checked yet');
  }
  return lines.join('\n');
}

module.exports = {
  name: 'evolve',
  category: 'evolve',
  commands: ['evolve'],
  aliases: {},
  description: 'Owner only. Manage self-update proposals. Usage: .evolve status | generate <description> | updates | approve <id> | reject <id> | rollback <id>',
  ownerOnly: true,
  buildStatusText,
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
        // Last discovery pass (1.0.4: runs on first connection open).
        let lastDisc = null;
        try {
          if (um && typeof um.getLastDiscovery === 'function') lastDisc = um.getLastDiscovery();
        } catch (_) {}
        if (!lastDisc) {
          try {
            if (ctx.db && typeof ctx.db.getValue === 'function') lastDisc = await ctx.db.getValue('evolveDiscovery', null);
          } catch (_) {}
        }
        // Plugin-load health: loader count when the loader has run, error
        // count from the discovery record (falls back to the loader's
        // recorded errors). Best-effort — the status must never fail.
        let pluginCount = null;
        let pluginErrors = null;
        try {
          const loader = require('../../../lib/pluginLoader');
          if (loader && Array.isArray(loader.plugins)) pluginCount = loader.plugins.length;
          if (loader && typeof loader.getErrors === 'function') pluginErrors = loader.getErrors().length;
        } catch (_) {}
        if (lastDisc && typeof lastDisc.pluginErrors === 'number') pluginErrors = lastDisc.pluginErrors;
        const lines = [
          buildStatusText({
            pending,
            approved,
            rejected,
            rolledBack,
            lastDisc,
            pluginCount,
            pluginErrors,
          }),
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
