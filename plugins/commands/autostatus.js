'use strict';
/**
 * ARIES MD — auto-status suite (owner only)
 *
 *   .addstatus <url> [caption]   — queue a media URL for auto-posting to status
 *   .liststatus                   — see the queue
 *   .delstatus <n>                — remove item n from the queue
 *   .setatime HH:MM               — set the daily auto-post time (Africa/Nairobi, 24h)
 *   .statusqueue                  — show schedule + queue summary
 *   .clearstatusqueue             — wipe the queue
 *   .testpost                     — post the next queued item right now
 *
 * Queue + post time are persisted in the ARIES DB (lib/scheduler.js).
 * The daily post is driven by the scheduler's 60-second ticker
 * (startScheduler), which reads the time from the DB each tick — so
 * .setatime takes effect without any restart. Posts rotate round-robin.
 * Media is downloaded first (image ≤ 5 MB, video ≤ 16 MB), its type is
 * confirmed by Content-Type / extension / magic bytes, and it is sent
 * to status@broadcast with statusJidList. Nothing is posted from a
 * bare link — an unrecognised file is refused with a plain error.
 */

const scheduler = require('../../lib/scheduler');

const IMAGE_EXTS = /\.(jpe?g|png|webp|gif|bmp|tiff?)(\?.*)?$/i;
const VIDEO_EXTS = /\.(mp4|mov|avi|mkv|webm|3gp|flv|wmv)(\?.*)?$/i;

async function handleAddStatus(ctx) {
  const url = (ctx.args[0] || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    await ctx.reply(
      '❌ Usage: .addstatus <media_url> [optional caption]\n\n' +
      'Example:\n.addstatus https://files.catbox.moe/abc123.jpg Good morning! 🌅\n\n' +
      '_Use .tourl to get a link from any media_'
    );
    return;
  }
  const caption = ctx.args.slice(1).join(' ');
  // Pre-validate the URL now so dead links never enter the queue.
  await ctx.reply('🔍 Validating URL…');
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
      headers: { 'User-Agent': 'ARIES-MD/1.0.8 (auto-status)' },
    });
    if (!res.ok) {
      await ctx.reply(`❌ URL returned HTTP ${res.status}. Check the link is correct and public.`);
      return;
    }
    const ct = String((res.headers && res.headers.get('content-type')) || '').toLowerCase();
    const validMime = ct.startsWith('image/') || ct.startsWith('video/');
    const validExt = IMAGE_EXTS.test(url) || VIDEO_EXTS.test(url);
    if (!validMime && !validExt) {
      await ctx.reply(
        `⚠️ *Warning: Could not confirm media type*\n\n` +
        `Content-Type: "${ct || 'not set'}"\n` +
        `URL has no image/video extension.\n\n` +
        `The bot will try magic-byte detection at post time, but it is safer to re-upload the media so the link has a proper extension.\n\n` +
        `Adding to queue anyway — use .testpost to verify before relying on the timer.`
      );
    } else {
      const detected = ct.startsWith('video/') || VIDEO_EXTS.test(url) ? '🎬 Video' : '🖼️ Image';
      await ctx.reply(`✅ URL valid — detected as ${detected}`);
    }
  } catch (err) {
    await ctx.reply(`❌ Could not reach URL: ${err.message}\n\nMake sure the link is correct and accessible.`);
    return;
  }
  const state = scheduler.getAutostatus(ctx.db);
  scheduler.queueStatus(ctx.db, url, caption);
  await ctx.reply(
    `✅ *Added to Queue!*\n\n` +
    `🔗 URL     : ${url}\n` +
    `📝 Caption : ${caption || '(none)'}\n` +
    `📦 Queue   : ${state.queue.length + 1} item(s)\n\n` +
    `_Use .setatime HH:MM to set post time · .testpost to post now_`
  );
}

async function handleListStatus(ctx) {
  const state = scheduler.getAutostatus(ctx.db);
  if (!state.queue.length) {
    await ctx.reply('📭 Status queue is empty.\n\nUse .addstatus <media_url> to add posts.');
    return;
  }
  let text = `📋 *Status Queue (${state.queue.length} items)*\n`;
  text += `🕐 Post time: ${state.time || 'Not set (use .setatime HH:MM)'}\n`;
  text += `${'─'.repeat(28)}\n\n`;
  state.queue.forEach((item, i) => {
    text += `*${i + 1}.* ${item.url}\n`;
    if (item.caption) text += `   📝 ${item.caption}\n`;
    text += '\n';
  });
  text += '_Posts rotate in order · ARIES MD_';
  await ctx.reply(text);
}

async function handleDelStatus(ctx) {
  const n = parseInt(ctx.args[0], 10);
  const state = scheduler.getAutostatus(ctx.db);
  if (!n || n < 1 || n > state.queue.length) {
    await ctx.reply(`❌ Invalid number. Queue has ${state.queue.length} item(s).\nUse .liststatus to see them.`);
    return;
  }
  const removed = scheduler.removeStatusAt(ctx.db, n - 1);
  await ctx.reply(`✅ Removed item ${n}:\n${removed.url}`);
}

async function handleSetATime(ctx) {
  const time = ctx.args[0];
  if (!time || !scheduler.parseHHMM(time)) {
    await ctx.reply(
      '❌ Usage: .setatime HH:MM\n\n' +
      'Examples:\n• .setatime 08:00  (8am daily)\n• .setatime 20:30  (8:30pm daily)\n\n' +
      '_Uses 24-hour format, Africa/Nairobi time_'
    );
    return;
  }
  const padded = scheduler.setAutostatusTime(ctx.db, time);
  const state = scheduler.getAutostatus(ctx.db);
  await ctx.reply(
    `✅ *Auto-Status Time Set!*\n\n` +
    `🕐 Daily post at : *${padded}*\n` +
    `📦 Queue size    : ${state.queue.length} item(s)\n\n` +
    `_Bot will post the next item in queue every day at ${padded}_\n` +
    `_Use .addstatus <url> to add more posts_`
  );
}

async function handleStatusQueue(ctx) {
  const state = scheduler.getAutostatus(ctx.db);
  await ctx.reply(
    `📊 *Auto-Status Schedule*\n\n` +
    `🕐 Post time : ${state.time || '❌ Not set'}\n` +
    `📦 Queue     : ${state.queue.length} item(s)\n` +
    `♻️  Rotation  : Round-robin (posts cycle in order)\n\n` +
    `*Commands:*\n` +
    `• .addstatus <url> — add to queue\n` +
    `• .liststatus      — view queue\n` +
    `• .delstatus <n>   — remove item\n` +
    `• .setatime HH:MM  — set post time\n` +
    `• .testpost        — post now immediately\n` +
    `• .clearstatusqueue — wipe queue\n\n` +
    `> ✦ ARIES MD ✦`
  );
}

async function handleClearStatusQueue(ctx) {
  const count = scheduler.clearStatusQueue(ctx.db);
  await ctx.reply(`✅ Queue cleared. Removed ${count} item(s).`);
}

async function handleTestPost(ctx) {
  const state = scheduler.getAutostatus(ctx.db);
  if (!state.queue.length) {
    await ctx.reply('📭 Queue is empty. Use .addstatus <media_url> first.');
    return;
  }
  await ctx.reply('📤 Posting now…');
  const res = await scheduler.postNextStatus(ctx.sock, ctx.db, ctx.config || {});
  if (res.ok) {
    await ctx.reply(
      `✅ *Status Posted!*\n\n` +
      `📁 Type    : ${res.mediaType.toUpperCase()} (${(res.size / 1048576).toFixed(2)} MB)\n` +
      `👥 Reached : ${res.reached} contact(s)\n` +
      `📝 Caption : ${res.caption || '(none)'}`
    );
  } else {
    await ctx.reply(`❌ *Status post failed:* ${res.error}`);
  }
}

module.exports = {
  name: 'autostatus',
  category: 'owner',
  commands: ['addstatus', 'liststatus', 'delstatus', 'setatime', 'statusqueue', 'clearstatusqueue', 'testpost'],
  aliases: {
    addstatus: ['queuestatus'],
    liststatus: ['statuslist'],
    delstatus: ['removestatus'],
    setatime: ['setstatustime', 'statustime'],
    statusqueue: ['statusschedule'],
    clearstatusqueue: ['clearqueue'],
    testpost: ['postsnow'],
  },
  description: 'Auto-post scheduled WhatsApp statuses — .addstatus <url>, .setatime HH:MM, .testpost',
  ownerOnly: true,
  execute: async (ctx) => {
    switch (ctx.command) {
      case 'addstatus': return handleAddStatus(ctx);
      case 'liststatus': return handleListStatus(ctx);
      case 'delstatus': return handleDelStatus(ctx);
      case 'setatime': return handleSetATime(ctx);
      case 'statusqueue': return handleStatusQueue(ctx);
      case 'clearstatusqueue': return handleClearStatusQueue(ctx);
      case 'testpost': return handleTestPost(ctx);
      default:
        await ctx.reply('Use .addstatus, .liststatus, .delstatus, .setatime, .statusqueue, .clearstatusqueue or .testpost.');
    }
  },
};
