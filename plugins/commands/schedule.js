'use strict';
/**
 * ARIES MD — .schedule (owner only)
 * Schedule a message to be sent at a specific time.
 *
 *   .schedule <number> <HH:MM> <message>   — send <message> to +<number> at HH:MM (Africa/Nairobi, next occurrence)
 *   .schedule list                          — show pending scheduled messages
 *   .schedule cancel <n>                    — cancel pending message n
 *
 * Jobs are persisted in the ARIES DB (lib/scheduler.js) so they survive
 * restarts; jobs that came due while the bot was down fire once on boot.
 */

const scheduler = require('../../lib/scheduler');

function digitsOf(raw) {
  return String(raw || '').replace(/[^0-9]/g, '');
}

async function handleList(ctx) {
  const jobs = scheduler.listStoredJobs(ctx.db, { kind: 'message' });
  if (!jobs.length) {
    await ctx.reply('📭 No scheduled messages.\n\nCreate one: .schedule 254712345678 08:30 Good morning!');
    return;
  }
  const lines = jobs.map((j, i) => {
    const when = new Date(j.dueAt).toLocaleString('en-KE', { timeZone: 'Africa/Nairobi' });
    return `${i + 1}. To +${String(j.to).replace('@s.whatsapp.net', '')} · ${when}\n   ${String(j.text).slice(0, 80)}`;
  });
  await ctx.reply(`📋 *SCHEDULED MESSAGES (${jobs.length})*\n\n${lines.join('\n\n')}\n\nCancel with .schedule cancel <number>`);
}

async function handleCancel(ctx) {
  const n = Number(ctx.args[1]);
  const jobs = scheduler.listStoredJobs(ctx.db, { kind: 'message' });
  if (!Number.isInteger(n) || n < 1 || n > jobs.length) {
    await ctx.reply(`Choose a number from 1 to ${jobs.length}. Use .schedule list.`);
    return;
  }
  const removed = scheduler.removeStoredJob(ctx.db, jobs[n - 1].id);
  await ctx.reply(removed ? `🗑️ Cancelled scheduled message to +${String(removed.to).replace('@s.whatsapp.net', '')}.` : '❌ That message is already gone.');
}

module.exports = {
  name: 'schedule',
  category: 'owner',
  commands: ['schedule', 'schedulemsg', 'sendlater'],
  aliases: { schedule: ['schedulemsg', 'sendlater'] },
  description: 'Schedule a message — .schedule <number> <HH:MM> <message>',
  ownerOnly: true,
  execute: async (ctx) => {
    const args = ctx.args || [];
    const sub = String(args[0] || '').toLowerCase();
    if (sub === 'nativetest' || sub === 'native') {
      // 1.0.26 / Baileys 7.2.4: WhatsApp itself holds the message.
      const minutes = Math.min(10080, Math.max(1, Number(args[1]) || 2));
      const text = args.slice(Number(args[1]) ? 2 : 1).join(' ').trim()
        || '✧ᴀʟᴍᴇᴇʀ✧ — native scheduled message test';
      try {
        const { nativeSchedule } = require('../../plugins/lab/full')._internals;
        const { sent, when } = await nativeSchedule(ctx, minutes, text);
        await ctx.reply(`🧪 Native schedule handed to WhatsApp (id ${(sent && sent.key && sent.key.id) || '?'}), posts ${when.toLocaleString('en-KE', { timeZone: 'Africa/Nairobi' })} Nairobi — even if ARIES is off.\n📸 Screenshot now and when it lands. More: .nativeschedule <minutes> <text>`, { plain: true });
      } catch (err) {
        await ctx.reply(`🧪❌ Native schedule refused. Exact error: ${err.message}`, { plain: true });
      }
      return;
    }
    if (sub === 'list' || sub === 'show') return handleList(ctx);
    if (sub === 'cancel' || sub === 'delete' || sub === 'remove') return handleCancel(ctx);
    if (args.length < 3) {
      await ctx.reply(
        '📅 *Usage:* .schedule <number> <HH:MM> <message>\n\n' +
        'Example:\n.schedule 254712345678 08:30 Good morning!\n\n' +
        '• Time is Africa/Nairobi (24h). If the time already passed today, it sends tomorrow.\n' +
        '• .schedule list — see pending messages\n' +
        '• .schedule cancel <n> — cancel one'
      );
      return;
    }
    const num = digitsOf(args[0]);
    const time = args[1];
    const text = args.slice(2).join(' ').trim().slice(0, 1000);
    if (!num || num.length < 7) {
      await ctx.reply('❌ Give a valid phone number, e.g. 254712345678.');
      return;
    }
    const dueAt = scheduler.nextOccurrenceHHMM(time, Date.now());
    if (!dueAt) {
      await ctx.reply('❌ Time must be HH:MM (24-hour). Example: 08:30');
      return;
    }
    const job = scheduler.addStoredJob(ctx.db, {
      kind: 'message',
      to: `${num}@s.whatsapp.net`,
      text,
      dueAt,
      from: ctx.sender,
    });
    const delay = scheduler.formatDelay(dueAt - Date.now());
    await ctx.reply(
      `✅ *Message Scheduled!*\n\n` +
      `📱 To      : +${num}\n` +
      `🕐 Time    : ${time} (Nairobi)\n` +
      `⏳ In      : ${delay}\n` +
      `📝 Message : ${text.slice(0, 60)}${text.length > 60 ? '…' : ''}\n\n` +
      `_Saved across restarts · cancel with .schedule cancel <n>_`
    );
    return job;
  },
};
