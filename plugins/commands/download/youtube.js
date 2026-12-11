'use strict';
/**
 * ARIES MD — .youtube <url> / .yt / .ytdl
 * Downloads a YouTube video via yt-dlp (auto-installed by the bot when missing).
 * Host allowlist, MAX_DOWNLOAD_MB enforcement, real native media on
 * success, honest error otherwise. Never returns a fake file.
 * Optional: .youtube <url> audio — downloads audio only (mp3/m4a).
 */
const { execFile } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const ALLOWED_HOSTS = [
  'youtube.com', 'www.youtube.com', 'm.youtube.com',
  'youtu.be', 'www.youtu.be', 'music.youtube.com',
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
  name: 'youtube',
  category: 'download',
  commands: ['youtube'],
  aliases: { youtube: ['yt', 'ytdl'] },
  description: 'Download a YouTube video (or audio with "audio"). Usage: .youtube <url> [audio]',
  execute: async (ctx) => {
    let tmpDir = null;
    try {
      const args = ctx.args || [];
      const raw = (args[0] || '').trim();
      if (!raw) { await ctx.reply('❌ Usage: .youtube <url>\nExample: .youtube https://youtu.be/…\nAdd "audio" after the link for audio only.'); return; }
      let url;
      try { url = new URL(raw); } catch (_) { await ctx.reply('❌ That does not look like a valid URL.'); return; }
      if (!ALLOWED_HOSTS.includes(url.hostname.toLowerCase())) {
        await ctx.reply('❌ That link is not a YouTube link. Send a link from youtube.com or youtu.be.');
        return;
      }
      if (!(await hasYtDlp())) {
        await ctx.reply('❌ yt-dlp is not installed on this host — I tried to install it automatically and could not — check the bot logs, or install yt-dlp on the host. No API key is needed.');
        return;
      }
      const audioOnly = (args[1] || '').toLowerCase() === 'audio';
      const limit = maxMb(ctx);
      tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aries-yt-'));
      const outTpl = path.join(tmpDir, 'media.%(ext)s');
      await ctx.reply(audioOnly ? '⬇️ Downloading audio from YouTube…' : '⬇️ Downloading from YouTube…');
      const ytArgs = ['--no-playlist', '--no-warnings', '--max-filesize', limit + 'M', '-o', outTpl];
      if (audioOnly) {
        ytArgs.push('-f', 'bestaudio[filesize<' + limit + 'M]/bestaudio', '-x', '--audio-format', 'mp3');
      } else {
        ytArgs.push('-f', 'best[filesize<' + limit + 'M]/best');
      }
      ytArgs.push(url.href);
      try {
        await run(ytDlpBin(), ytArgs, 180000);
      } catch (err) {
        await ctx.reply('❌ YouTube download failed. The video may be private, age-restricted, removed, or YouTube blocked the download. (yt-dlp: ' + String(err.message || err).slice(0, 160) + ')');
        return;
      }
      const files = (await fsp.readdir(tmpDir)).filter((f) => !f.endsWith('.part'));
      if (!files.length) { await ctx.reply('❌ Nothing was downloaded. The video may be private or unavailable.'); return; }
      const filePath = path.join(tmpDir, files[0]);
      const stat = await fsp.stat(filePath);
      if (stat.size > limit * 1024 * 1024) { await ctx.reply('❌ That media is over the ' + limit + ' MB download limit.'); return; }
      const ext = path.extname(filePath).toLowerCase();
      const buffer = await fsp.readFile(filePath);
      const caption = '▶️ YouTube — ' + url.href;
      if (['.mp3', '.m4a', '.opus', '.ogg', '.wav'].includes(ext)) {
        await ctx.sock.sendMessage(ctx.chatId, { audio: buffer, mimetype: 'audio/mpeg', fileName: 'youtube-audio' + ext });
      } else if (['.mp4', '.mov', '.webm', '.mkv'].includes(ext)) {
        await ctx.sock.sendMessage(ctx.chatId, { video: buffer, mimetype: 'video/mp4', caption });
      } else if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
        await ctx.sock.sendMessage(ctx.chatId, { image: buffer, caption });
      } else {
        await ctx.sock.sendMessage(ctx.chatId, { document: buffer, fileName: 'youtube' + ext, caption });
      }
    } catch (err) {
      try { await ctx.reply('❌ YouTube download failed. Please try again later.'); } catch (_) {}
    } finally {
      if (tmpDir) await cleanup(tmpDir);
    }
  },
};
