'use strict';
/**
 * ARIES MD — .update / .checkupdate self-update (owner only).
 *
 * .checkupdate — report whether a newer version exists (or the exact
 * setup steps when no update source is configured).
 * .update — download and install the newer version, then restart the
 * bot ITSELF on the new code (1.0.16: the supervisor the panel runs
 * never exits, so no panel auto-restart is needed — the old code
 * exited and trusted the panel, and the owner's panel just showed
 * "stopped"). Nothing is installed without the owner running .update.
 *
 * Setup: UPDATE_REPO ("owner/repo") or UPDATE_URL (direct zip URL) in
 * the host env — see UPDATE_SETUP.md. No git is needed on the bot host.
 */

const updater = require('../../lib/updater');
const selfRestart = require('../../lib/selfRestart');

function isOwner(ctx) {
  try {
    const permissions = require('../../lib/permissions');
    if (permissions.isOwner(ctx.sender, ctx.config || {}, ctx.db, ctx.sock, { fromMe: !!ctx.fromMe })) return true;
  } catch (_) {}
  return false;
}

function installedVersion() {
  try {
    return require('../../package.json').version;
  } catch {
    return 'unknown';
  }
}

/**
 * No update reply may name the update source or print a link (1.0.7):
 * no URLs, no repo names — only "the update source", generically.
 * Error text coming back from the updater is scrubbed the same way
 * before it is shown, so a network error can never leak a URL either.
 */
function sanitise(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/g, 'the update source')
    .replace(/[\w.-]+\/[\w.-]+/g, (m) => (m === 'owner/repo' ? m : 'the update source'));
}

module.exports = {
  name: 'update',
  category: 'owner',
  commands: ['update', 'checkupdate'],
  aliases: { 'check-update': 'checkupdate' },
  description: 'Owner only. .checkupdate checks for a new version; .update installs it and restarts. Setup: UPDATE_REPO or UPDATE_URL (see UPDATE_SETUP.md).',
  ownerOnly: true,
  execute: async (ctx) => {
    try {
      if (!isOwner(ctx)) {
        await ctx.reply('❌ Only the bot owner can use this command.');
        return;
      }
      const config = ctx.config || {};
      const source = updater.getUpdateSource(config);
      const installed = installedVersion();
      const cmd = String(ctx.command || '').toLowerCase();

      if (cmd === 'checkupdate') {
        if (!source) {
          await ctx.reply(updater.setupInstructions());
          return;
        }
        await ctx.reply('🔄 Checking for updates…\nSource: the update source');
        const check = await updater.checkForUpdate(source, installed);
        if (check.available === true) {
          await ctx.reply(
            `⬆️ *Update available:* ${installed} → *${check.latest}*\n\nRun .update to install it (the bot restarts after installing).`
          );
        } else if (check.available === 'unknown') {
          await ctx.reply(
            check.via === 'tarball'
              ? `🔄 No release found — checking the main-branch tarball instead.\n\nThe version is only known after download. Run .update to download it — if it is not newer than ${installed}, nothing is installed.`
              : `🔄 The update source is a direct download, so the version is only known after download.\n\nRun .update to download it — if it is not newer than ${installed}, nothing is installed.`
          );
        } else {
          await ctx.reply(
            check.error
              ? `⚠️ Could not check for updates: ${sanitise(check.error)}`
              : `✅ You are up to date (version ${installed}).`
          );
        }
        return;
      }

      // .update
      if (!source) {
        await ctx.reply(updater.setupInstructions());
        return;
      }
      await ctx.reply('🔄 Checking for updates…');
      const check = await updater.checkForUpdate(source, installed);
      if (check.available === false) {
        await ctx.reply(
          check.error
            ? `⚠️ Could not check for updates: ${sanitise(check.error)}`
            : `✅ Already up to date (version ${installed}) — nothing installed.`
        );
        return;
      }
      await ctx.reply(
        check.available === 'unknown'
          ? (check.via === 'tarball'
            ? '⬇️ Downloading the main-branch tarball… (version is checked from the downloaded tarball)'
            : '⬇️ Downloading the update… (version is checked from the downloaded file)')
          : `⬇️ Downloading update ${installed} → ${check.latest}…`
      );
      const result = await updater.performUpdate({
        installedVersion: installed,
        source,
      });
      if (!result.ok) {
        await ctx.reply(
          `❌ Update failed: ${sanitise(result.error)}` +
          (result.restored === true
            ? '\n\nThe previous version was restored from backup — the bot is unchanged.'
            : result.restored === false
              ? '\n\n⚠️ The backup could NOT be restored automatically — check backups/ on the host before restarting.'
              : '')
        );
        return;
      }
      const npmNote = result.npmInstall && result.npmInstall.ok === false
        ? `\n\n⚠️ Note: npm install reported a problem during the update (${sanitise(result.npmInstall.error || 'see logs')}), but the new code passed its syntax check, so the update went ahead.`
        : '';
      await ctx.reply(
        `✅ Updated ${result.from} → *${result.to}*.\n\nRestarting myself now — no panel restart needed. Give me about 20–60 seconds and I will DM you when I am back online on the new version.${npmNote}`
      );
      // 1.0.16: NEVER just exit and hope the panel helps. The reply
      // gets time to send, WhatsApp is closed cleanly, and then either
      // the supervisor (the process the panel actually runs, which
      // never exited) starts the bot again on the new code, or — if
      // this process was somehow unsupervised — a detached replacement
      // is spawned first. See lib/selfRestart.js.
      selfRestart.requestRestart({
        reason: 'update',
        sock: ctx.sock,
        delayMs: 2000,
        fromVersion: result.from,
        toVersion: result.to,
      });
    } catch (err) {
      try { await ctx.reply(`❌ Update failed: ${sanitise(err.message || err)}`); } catch (_) {}
    }
  },
};
