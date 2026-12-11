'use strict';
/**
 * ARIES MD — .richvideo <url|title>
 * Sends a video preview card ONLY (via lib/richHtml.js buildVideoPreviewCard
 * when available, else a static inline fallback), plus an honest line that
 * the real video is sent as native WhatsApp media below the card.
 *
 * If a URL is given, the bot tries to fetch the video with yt-dlp (same
 * rules as the downloaders: host allowlist, MAX_DOWNLOAD_MB, temp cleanup)
 * and sends it natively below the card. If the fetch fails, only the
 * preview card is sent, with a plain explanation — the card never claims
 * the video plays inside it, because in-card video playback is not
 * reliable on WhatsApp.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const ALLOWED_HOSTS = [
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtu.be',
  'tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com',
  'instagram.com', 'www.instagram.com',
  'facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.watch', 'www.fb.watch',
];

function loadRichHtml() {
  try { return require('../../../lib/richHtml.js'); } catch (_) { return null; }
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fallbackVideoHtml(title, url) {
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Video preview</title></head>' +
    '<body style="margin:0;padding:16px;font-family:sans-serif;background:#111;color:#fff;">' +
    '<div style="border:1px solid #c9a227;border-radius:12px;padding:16px;">' +
    '<div style="font-size:28px;">▶️</div>' +
    '<h1 style="margin:8px 0;">' + esc(title) + '</h1>' +
    (url ? '<p style="color:#bbb;word-break:break-all;">' + esc(url) + '</p>' : '') +
    '<p style="color:#bbb;">Preview only — the real video is sent as native WhatsApp media below this card.</p>' +
    '</div></body></html>';
}

function run(cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function cleanup(dir) {
  try { await fsp.rm(dir, { recursive: true, force: true }); } catch (_) {}
}

module.exports = {
  name: 'richvideo',
  category: 'richhtml',
  commands: ['richvideo'],
  aliases: {},
  description: 'Video preview card + native video below it. Usage: .richvideo <url|title>',
  execute: async (ctx) => {
    let tmpDir = null;
    try {
      const input = (ctx.text || '').trim();
      const first = (ctx.args && ctx.args[0]) || '';
      let url = null;
      try {
        const u = new URL(first);
        if (ALLOWED_HOSTS.includes(u.hostname.toLowerCase())) url = u;
      } catch (_) { url = null; }
      const title = url ? (input.slice(first.length).trim() || 'Video') : (input || 'Video');

      const cfg = ctx.config || {};
      const lib = loadRichHtml();
      let html = null;
      if (lib && typeof lib.buildVideoPreviewCard === 'function') {
        try {
          html = await lib.buildVideoPreviewCard({ title, url: url ? url.href : null });
        } catch (_) { html = null; }
      }
      if (!html || typeof html !== 'string') html = fallbackVideoHtml(title, url ? url.href : null);

      const caption =
        '▶️ *Video preview — ' + title + '*\n' +
        (url ? url.href + '\n' : '') +
        '\nThis card is a preview only. The real video is sent as native WhatsApp media below it.';

      // 1.0.5: inline card (GenAI primitive via relayMessage by default;
      // the variant is persisted in the DB as 'richVariant').
      const { sendRichHtml, getStoredRichVariant } = require('../../../lib/richHtmlSend');
      const variant = await getStoredRichVariant(ctx.db);
      const res = await sendRichHtml(ctx.sock, ctx.chatId, {
        title: 'Video preview — ' + title,
        html,
        fallbackText: caption,
        fileName: 'aries-video-preview.html',
        variant,
      });
      if (!res.ok && res.method !== 'document-fallback') {
        await ctx.reply(caption);
      }

      if (!url) {
        await ctx.reply('ℹ️ No video link was given, so there is no native video to send — only the preview card above. Use .richvideo <video link> to get the real video too.');
        return;
      }

      // Try to fetch the real video and send it natively below the card.
      let hasYtDlp = false;
      try { await run('yt-dlp', ['--version'], 15000); hasYtDlp = true; } catch (_) {}
      if (!hasYtDlp) {
        await ctx.reply('ℹ️ yt-dlp is not installed on this host, so I could not fetch the native video. The preview card above is all I can send — install yt-dlp to get the real video too.');
        return;
      }
      const limit = Number((ctx.config && ctx.config.MAX_DOWNLOAD_MB) || process.env.MAX_DOWNLOAD_MB || 50) || 50;
      tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aries-rv-'));
      const outTpl = path.join(tmpDir, 'media.%(ext)s');
      try {
        await run('yt-dlp', [
          '--no-playlist', '--no-warnings',
          '-f', 'best[filesize<' + limit + 'M]/best',
          '--max-filesize', limit + 'M',
          '-o', outTpl, url.href,
        ], 120000);
      } catch (_) {
        await ctx.reply('ℹ️ I could not fetch the native video from that link (it may be private, removed, or blocked), so only the preview card above was sent.');
        return;
      }
      const files = (await fsp.readdir(tmpDir)).filter((f) => !f.endsWith('.part'));
      if (!files.length) {
        await ctx.reply('ℹ️ Nothing could be downloaded from that link, so only the preview card above was sent.');
        return;
      }
      const filePath = path.join(tmpDir, files[0]);
      const stat = await fsp.stat(filePath);
      if (stat.size > limit * 1024 * 1024) {
        await ctx.reply('ℹ️ The video is over the ' + limit + ' MB limit, so only the preview card above was sent.');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      const buffer = await fsp.readFile(filePath);
      if (['.mp4', '.mov', '.webm', '.mkv'].includes(ext)) {
        await ctx.sock.sendMessage(ctx.chatId, { video: buffer, mimetype: 'video/mp4', caption: '▶️ ' + title });
      } else {
        await ctx.sock.sendMessage(ctx.chatId, { document: buffer, fileName: 'video' + ext, caption: '▶️ ' + title });
      }
    } catch (err) {
      try { await ctx.reply('❌ Could not send the video preview. Please try again.'); } catch (_) {}
    } finally {
      if (tmpDir) await cleanup(tmpDir);
    }
  },
};
