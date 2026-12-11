'use strict';
/**
 * ARIES MD — .facebook <url> / .fb
 * Downloads a Facebook video via yt-dlp (auto-installed by the bot when missing).
 * Host allowlist, MAX_DOWNLOAD_MB enforcement, real native media on
 * success, honest error otherwise. Never returns a fake file.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const ALLOWED_HOSTS = [
  'facebook.com', 'www.facebook.com', 'm.facebook.com',
  'fb.watch', 'www.fb.watch', 'fb.com', 'www.fb.com',
];

function run(cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function hasYtDlp() {
  try {
    const { ensureYtDlp } = require('../../../lib/ytdlp');
    const res = await ensureYtDlp();
    if (res.ok) { global.__ariesYtDlpPath = res.path; return true; }
    return false;
  } catch (_) { return false; }
}
function ytDlpBin() { return global.__ariesYtDlpPath || 'yt-dlp'; }

function maxMb(ctx) {
  const v = Number((ctx.config && ctx.config.MAX_DOWNLOAD_MB) || process.env.MAX_DOWNLOAD_MB || 50);
  return Number.isFinite(v) && v > 0 ? v : 50;
}

async function cleanup(dir) {
  try { await fsp.rm(dir, { recursive: true, force: true }); } catch (_) {}
}

module.exports = {
  name: 'facebook',
  category: 'download',
  commands: ['facebook'],
  aliases: { facebook: ['fb'] },
  description: 'Download a Facebook video. Usage: .facebook <url>',
  execute: async (ctx) => {
    let tmpDir = null;
    try {
      const raw = ((ctx.args && ctx.args[0]) || '').trim();
      if (!raw) { await ctx.reply('❌ Usage: .facebook <url>\nExample: .facebook https://www.facebook.com/watch/?v=…'); return; }
      let url;
      try { url = new URL(raw); } catch (_) { await ctx.reply('❌ That does not look like a valid URL.'); return; }
      if (!ALLOWED_HOSTS.includes(url.hostname.toLowerCase())) {
        await ctx.reply('❌ That link is not a Facebook link. Send a link from facebook.com or fb.watch.');
        return;
      }
      if (!(await hasYtDlp())) {
        await ctx.reply('❌ yt-dlp is not installed on this host — I tried to install it automatically and could not — check the bot logs, or install yt-dlp on the host. No API key is needed.');
        return;
      }
      const limit = maxMb(ctx);
      tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aries-fb-'));
      const outTpl = path.join(tmpDir, 'media.%(ext)s');
      await ctx.reply('⬇️ Downloading from Facebook…');
      try {
        await run(ytDlpBin(), [
          '--no-playlist', '--no-warnings',
          '-f', 'best[filesize<' + limit + 'M]/best',
          '--max-filesize', limit + 'M',
          '-o', outTpl, url.href,
        ], 120000);
      } catch (err) {
        await ctx.reply('❌ Facebook download failed. The video may be private, removed, or Facebook blocked the download. (yt-dlp: ' + String(err.message || err).slice(0, 160) + ')');
        return;
      }
      const files = (await fsp.readdir(tmpDir)).filter((f) => !f.endsWith('.part'));
      if (!files.length) { await ctx.reply('❌ Nothing was downloaded. The video may be private or unavailable.'); return; }
      const filePath = path.join(tmpDir, files[0]);
      const stat = await fsp.stat(filePath);
      if (stat.size > limit * 1024 * 1024) { await ctx.reply('❌ That video is over the ' + limit + ' MB download limit.'); return; }
      const ext = path.extname(filePath).toLowerCase();
      const buffer = await fsp.readFile(filePath);
      const caption = '📘 Facebook — ' + url.href;
      if (['.mp4', '.mov', '.webm', '.mkv'].includes(ext)) {
        await ctx.sock.sendMessage(ctx.chatId, { video: buffer, mimetype: 'video/mp4', caption });
      } else if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
        await ctx.sock.sendMessage(ctx.chatId, { image: buffer, caption });
      } else {
        await ctx.sock.sendMessage(ctx.chatId, { document: buffer, fileName: 'facebook' + ext, caption });
      }
    } catch (err) {
      try { await ctx.reply('❌ Facebook download failed. Please try again later.'); } catch (_) {}
    } finally {
      if (tmpDir) await cleanup(tmpDir);
    }
  },
};
