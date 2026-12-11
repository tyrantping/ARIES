'use strict';
/**
 * ARIES MD — .remind (anyone, for their own reminders)
 *
 *   .remind <time> <text>    — remind me in <time>: minutes (10), or 30s / 2h / 1d
 *   .remind list              — show my pending reminders
 *   .remind cancel <n>        — cancel reminder n
 *
 * Reminders use the same persisted scheduler backend as .schedule
 * (lib/scheduler.js): they survive restarts, are delivered in the chat
 * where they were set, and a reminder that came due while the bot was
 * down fires once on the next boot. Range: 1 minute to 7 days.
 */

const scheduler = require('../../lib/scheduler');

const MIN_MS = 60 * 1000;
const MAX_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PER_USER = 50;

function myReminders(ctx) {
  return scheduler.listStoredJobs(ctx.db, { kind: 'reminder', from: ctx.sender });
}

async function handleList(ctx) {
  const items = myReminders(ctx);
  if (!items.length) {
    await ctx.reply(`⏰ No pending reminders.\nCreate one: ${ctx.prefix}remind 10 Drink water`);
    return;
  }
  const lines = items.map((x, i) => {
    const when = new Date(x.dueAt).toLocaleString('en-KE', { timeZone: 'Africa/Nairobi' });
    return `${i + 1}. ${x.message || x.text}\n   🕒 ${when} · in ${scheduler.formatDelay(x.dueAt - Date.now())}`;
  });
  await ctx.reply(`⏰ *YOUR PENDING REMINDERS*\n\n${lines.join('\n\n')}\n\nCancel with ${ctx.prefix}remind cancel <number>`);
}

async function handleCancel(ctx) {
  const n = Number(ctx.args[1]);
  const items = myReminders(ctx);
  if (!Number.isInteger(n) || n < 1 || n > items.length) {
    await ctx.reply(`Choose a reminder number from 1 to ${items.length}. Use ${ctx.prefix}remind list.`);
    return;
  }
  const removed = scheduler.removeStoredJob(ctx.db, items[n - 1].id);
  await ctx.reply(removed ? `🗑️ Reminder cancelled: ${removed.text}` : '❌ That reminder is already gone.');
}

module.exports = {
  name: 'remind',
  category: 'tools',
  commands: ['remind', 'reminder'],
  aliases: { remind: ['reminder'] },
  description: 'Set a reminder — .remind <time> <text> (e.g. .remind 10 Drink water)',
  execute: async (ctx) => {
    const args = ctx.args || [];
    const action = String(args[0] || '').toLowerCase();
    if (action === 'list' || action === 'show') return handleList(ctx);
    if (action === 'cancel' || action === 'delete' || action === 'remove') return handleCancel(ctx);
    const ms = scheduler.parseDurationToMs(action);
    const text = args.slice(1).join(' ').trim().slice(0, 500);
    if (ms === null || ms < MIN_MS || ms > MAX_MS || !text) {
      await ctx.reply(
        `⏰ *ARIES REMINDERS*\n\n` +
        `• ${ctx.prefix}remind 10 Drink water\n` +
        `• ${ctx.prefix}remind 2h Call mum\n` +
        `• ${ctx.prefix}remind list\n` +
        `• ${ctx.prefix}remind cancel 1\n\n` +
        `Time: 1 minute to 7 days (plain number = minutes; s/m/h/d also work). Reminders are saved across restarts.`
      );
      return;
    }
    const items = myReminders(ctx);
    if (items.length >= MAX_PER_USER) {
      await ctx.reply(`You have ${MAX_PER_USER} pending reminders. Cancel one before adding another.`);
      return;
    }
    const job = scheduler.addStoredJob(ctx.db, {
      kind: 'reminder',
      to: ctx.chatId,
      text,
      dueAt: Date.now() + ms,
      from: ctx.sender,
    });
    await ctx.reply(
      `✅ *REMINDER SAVED*\n\n` +
      `🕒 In: ${scheduler.formatDelay(ms)}\n` +
      `📝 ${text}\n\n` +
      `Manage with ${ctx.prefix}remind list`
    );
    return job;
  },
};
