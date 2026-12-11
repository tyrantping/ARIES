'use strict';
/**
 * ARIES MD — .update / .checkupdate self-update (owner only).
 *
 * .checkupdate — report whether a newer version exists (or the exact
 * setup steps when no update source is configured).
 * .update — download and install the newer version, then restart the
 * bot so the panel daemon brings it back on the new code. Nothing is
 * installed without the owner running .update.
 *
 * Setup: UPDATE_REPO ("owner/repo") or UPDATE_URL (direct zip URL) in
 * the host env — see UPDATE_SETUP.md. No git is needed on the bot host.
 */

const updater = require('../../lib/updater');

function isOwner(ctx) {
  try {
    const permissions = require('../../lib/permissions');
    if (permissions.isOwner(ctx.sender, ctx.config || {}, ctx.db, ctx.sock)) return true;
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

/** Human-readable update source, so .checkupdate says what it checked. */
function sourceLabel(source) {
  if (!source) return 'no update source configured';
  if (source.kind === 'url') return `direct URL ${source.url}`;
  return `GitHub repo ${source.repo}`;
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
        await ctx.reply(`🔄 Checking for updates…\nSource: ${sourceLabel(source)}`);
        const check = await updater.checkForUpdate(source, installed);
        if (check.available === true) {
          await ctx.reply(
            `⬆️ *Update available:* ${installed} → *${check.latest}*\nSource: ${sourceLabel(source)}\n\nRun .update to install it (the bot restarts after installing).`
          );
        } else if (check.available === 'unknown') {
          await ctx.reply(
            check.via === 'tarball'
              ? `🔄 No release found — checking the main-branch tarball instead.\nSource: ${sourceLabel(source)}\n\nThe version is only known after download. Run .update to download it — if it is not newer than ${installed}, nothing is installed.`
              : `🔄 Update source is a direct zip URL, so the version is only known after download.\nSource: ${sourceLabel(source)}\n\nRun .update to download it — if it is not newer than ${installed}, nothing is installed.`
          );
        } else {
          await ctx.reply(
            check.error
              ? `⚠️ Could not check for updates: ${check.error}\nSource: ${sourceLabel(source)}`
              : `✅ You are up to date (version ${installed}).\nSource: ${sourceLabel(source)}`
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
            ? `⚠️ Could not check for updates: ${check.error}`
            : `✅ Already up to date (version ${installed}) — nothing installed.`
        );
        return;
      }
      await ctx.reply(
        check.available === 'unknown'
          ? (check.via === 'tarball'
            ? `⬇️ Downloading the main-branch tarball from ${sourceLabel(source)}… (version is checked from the downloaded tarball)`
            : '⬇️ Downloading the update… (version is checked from the downloaded zip)')
          : `⬇️ Downloading update ${installed} → ${check.latest}…`
      );
      const result = await updater.performUpdate({
        installedVersion: installed,
        source,
      });
      if (!result.ok) {
        await ctx.reply(
          `❌ Update failed: ${result.error}` +
          (result.restored === true
            ? '\n\nThe previous version was restored from backup — the bot is unchanged.'
            : result.restored === false
              ? '\n\n⚠️ The backup could NOT be restored automatically — check backups/ on the host before restarting.'
              : '')
        );
        return;
      }
      const npmNote = result.npmInstall && result.npmInstall.ok === false
        ? `\n\n⚠️ Note: npm install reported a problem during the update (${result.npmInstall.error || 'see logs'}), but the new code passed its syntax check, so the update went ahead.`
        : '';
      await ctx.reply(
        `✅ Updated ${result.from} → *${result.to}*.\n\nRestarting now — the bot will come back on the new version.${npmNote}`
      );
      // Give the reply time to send, then exit — the panel daemon
      // restarts the bot on the new code.
      setTimeout(() => process.exit(0), 2000);
    } catch (err) {
      try { await ctx.reply(`❌ Update failed: ${err.message || err}`); } catch (_) {}
    }
  },
};
