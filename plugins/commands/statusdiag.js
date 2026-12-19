'use strict';
/**
 * ARIES MD — .statusdiag (owner only).
 *
 * Reports the status-automation state in one place, so the owner can see
 * on the phone what the bot actually did, instead of guessing from
 * silence:
 *   - toggle states: autoview / autoreact (+ emoji) / outofview (+ delay)
 *     / autodeletestatus
 *   - the last status event seen (sender, time, id, outcome)
 *   - the last view result and the last react result
 *   - totals: seen / viewed / reacted / skipped
 *
 * The record lives in lib/statusHandler.js (in-memory, since boot).
 * Auto-delete is reported honestly: the toggle exists, but nothing in
 * ARIES honours it yet — the bot posts no statuses of its own, so there
 * is nothing to auto-delete, and no account can delete other people's
 * statuses.
 */

const statusHandler = require('../../lib/statusHandler');

function isOwner(ctx) {
  try {
    const permissions = require('../../lib/permissions');
    if (permissions.isOwner(ctx.sender, ctx.config || {}, ctx.db, ctx.sock, { fromMe: !!ctx.fromMe })) return true;
  } catch (_) {}
  return false;
}

function onOff(v) { return v ? 'ON ✅' : 'OFF ❌'; }

function timeAgo(ts) {
  if (!ts) return '—';
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function fmtStamp(ts) {
  if (!ts) return '—';
  try {
    return new Date(ts).toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z');
  } catch { return String(ts); }
}

function fmtEvent(ev) {
  if (!ev) return 'none since boot';
  return `${ev.sender}\n   id: ${ev.id}\n   ${fmtStamp(ev.time)} (${timeAgo(ev.time)})\n   outcome: ${ev.outcome}`;
}

module.exports = {
  name: 'statusdiag',
  category: 'owner',
  commands: ['statusdiag'],
  aliases: {},
  description: 'Owner only. Show status automation state: toggles, last status event, last view/react, and totals. Usage: .statusdiag',
  ownerOnly: true,
  execute: async (ctx) => {
    try {
      if (!isOwner(ctx)) {
        await ctx.reply('❌ Only the bot owner can use this command.');
        return;
      }
      const report = await statusHandler.getStatusReport(ctx.db);
      const t = report.toggles;
      const c = report.counts;
      const lines = [
        '📊 *Status diagnostics*',
        '',
        '👁️ Auto-view status: ' + onOff(t.autoviewstatus),
        '💬 Auto-react status: ' + onOff(t.autoreactstatus) + ' (mode: ' + t.autoreactMode +
          (t.autoreactMidCount === null || t.autoreactMidCount === undefined ? '' : ', spacers: ' + t.autoreactMidCount) +
          ', emoji: ' + t.autoreactEmoji + ')',
        '⏱️ Out-of-view (delayed read): ' + onOff(t.outofview) +
          (t.outofview ? ' — delay ' + (t.outofviewDelayMs / 1000) + 's' : ''),
        '🗑️ Auto-delete own status: ' + onOff(t.autodeletestatus) +
          ' — toggle only, no behaviour wired yet (the bot posts no statuses to delete; it can never delete other people\u2019s statuses)',
        '',
        '📌 Last status event: ' + fmtEvent(report.lastEvent),
        '',
        '👁️ Last view: ' + (report.lastView
          ? `${report.lastView.sender} · ${report.lastView.id} · ${fmtStamp(report.lastView.time)} (${timeAgo(report.lastView.time)}) — ${report.lastView.ok ? 'viewed ✅' : 'failed ❌' + (report.lastView.error ? ': ' + report.lastView.error : '')}`
          : 'none yet'),
        '💬 Last react: ' + (report.lastReact
          ? `${report.lastReact.sender} · ${report.lastReact.id} · ${report.lastReact.emoji} · ${fmtStamp(report.lastReact.time)} (${timeAgo(report.lastReact.time)}) — ${report.lastReact.ok ? 'reacted ✅' : 'failed ❌' + (report.lastReact.error ? ': ' + report.lastReact.error : '')}`
          : 'none yet'),
        '',
        `📈 Totals since boot — seen: ${c.seen} · viewed: ${c.viewed} · reacted: ${c.reacted} · skipped: ${c.skipped}`,
        '',
        '_If viewed stays 0 while statuses arrive, check .autoview and the console [status] log lines, which name the sender and the outcome for every status._',
      ];
      await ctx.reply(lines.join('\n'));
    } catch (err) {
      try { await ctx.reply('❌ Could not read the status diagnostics.'); } catch (_) {}
      if (ctx.logger && typeof ctx.logger.error === 'function') ctx.logger.error(err);
    }
  },
};
