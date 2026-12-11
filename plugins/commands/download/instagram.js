'use strict';
/**
 * ARIES MD — .instagram <url> / .ig
 * Downloads an Instagram post/reel via yt-dlp (must be installed on the
 * host). Validates the URL and host first, enforces MAX_DOWNLOAD_MB, and
 * sends the real file as native WhatsApp media. Never returns a fake file.
 * If yt-dlp is missing, the reply says so plainly.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const ALLOWED_HOSTS = ['instagram.com', 'www.instagram.com', 'instagr.am', 'www.instagr.am'];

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
  name: 'instagram',
  category: 'download',
  commands: ['instagram'],
  aliases: { instagram: ['ig'] },
  description: 'Download an Instagram post/reel. Usage: .instagram <url>',
  execute: async (ctx) => {
    let tmpDir = null;
    try {
      const raw = ((ctx.args && ctx.args[0]) || '').trim();
      if (!raw) { await ctx.reply('❌ Usage: .instagram <url>\nExample: .instagram https://www.instagram.com/reel/…'); return; }
      let url;
      try { url = new URL(raw); } catch (_) { await ctx.reply('❌ That does not look like a valid URL.'); return; }
      if (!ALLOWED_HOSTS.includes(url.hostname.toLowerCase())) {
        await ctx.reply('❌ That link is not an Instagram link. Send a link from instagram.com.');
        return;
      }
      if (!(await hasYtDlp())) {
        await ctx.reply('❌ yt-dlp is not installed on this host — I tried to install it automatically and could not — check the bot logs, or install yt-dlp on the host. No API key is needed.');
        return;
      }
      const limit = maxMb(ctx);
      tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aries-ig-'));
      const outTpl = path.join(tmpDir, 'media.%(ext)s');
      await ctx.reply('⬇️ Downloading from Instagram…');
      try {
        await run(ytDlpBin(), [
          '--no-playlist', '--no-warnings',
          '-f', 'best[filesize<' + limit + 'M]/best',
          '--max-filesize', limit + 'M',
          '-o', outTpl, url.href,
        ], 120000);
      } catch (err) {
        await ctx.reply('❌ Instagram download failed. The post may be private, removed, or Instagram blocked the download. (yt-dlp: ' + String(err.message || err).slice(0, 160) + ')');
        return;
      }
      const files = (await fsp.readdir(tmpDir)).filter((f) => !f.endsWith('.part'));
      if (!files.length) { await ctx.reply('❌ Nothing was downloaded. The post may be private or unavailable.'); return; }
      const filePath = path.join(tmpDir, files[0]);
      const stat = await fsp.stat(filePath);
      if (stat.size > limit * 1024 * 1024) { await ctx.reply('❌ That media is over the ' + limit + ' MB download limit.'); return; }
      const ext = path.extname(filePath).toLowerCase();
      const buffer = await fsp.readFile(filePath);
      const caption = '📸 Instagram — ' + url.href;
      if (['.mp4', '.mov', '.webm', '.mkv'].includes(ext)) {
        await ctx.sock.sendMessage(ctx.chatId, { video: buffer, mimetype: 'video/mp4', caption });
      } else if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
        await ctx.sock.sendMessage(ctx.chatId, { image: buffer, caption });
      } else {
        await ctx.sock.sendMessage(ctx.chatId, { document: buffer, fileName: 'instagram' + ext, caption });
      }
    } catch (err) {
      try { await ctx.reply('❌ Instagram download failed. Please try again later.'); } catch (_) {}
    } finally {
      if (tmpDir) await cleanup(tmpDir);
    }
  },
};
