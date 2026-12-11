'use strict';
/**
 * ARIES MD — .mediafire <url> / .mf
 * Downloads a MediaFire file.
 *
 * Two cases, handled honestly:
 *  1. Direct download link (download*.mediafire.com/…) — downloaded with
 *     fetch, size-checked against MAX_DOWNLOAD_MB, sent as native media.
 *  2. File page (mediafire.com/file/…) — the page HTML is fetched and the
 *     direct download URL is extracted from it (the download*.mediafire.com
 *     link embedded in the page). If no direct link can be resolved, the
 *     command says so plainly instead of faking a file.
 * yt-dlp is tried as a fallback for file pages. Temp files are cleaned up.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const DIRECT_HOST = /^download\d*\.mediafire\.com$/i;
const PAGE_HOST = /^(www\.)?mediafire\.com$/i;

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

function guessMime(fileName) {
  const ext = path.extname(fileName || '').toLowerCase();
  if (['.mp4', '.mov', '.mkv'].includes(ext)) return 'video/mp4';
  if (['.mp3', '.m4a', '.wav', '.ogg'].includes(ext)) return 'audio/mpeg';
  if (['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)) return 'image/jpeg';
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.zip') return 'application/zip';
  return 'application/octet-stream';
}

async function downloadViaFetch(directUrl, limitBytes) {
  const res = await fetch(directUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' },
    redirect: 'follow',
    signal: AbortSignal.timeout(120000),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const len = Number(res.headers.get('content-length') || 0);
  if (len && len > limitBytes) throw new Error('TOO_LARGE');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > limitBytes) throw new Error('TOO_LARGE');
  if (!buf.length) throw new Error('EMPTY');
  const cd = res.headers.get('content-disposition') || '';
  const m = cd.match(/filename\*?=(?:UTF-8''|")?([^";]+)/i);
  const fileName = m ? decodeURIComponent(m[1].replace(/"/g, '')) : path.basename(new URL(res.url).pathname) || 'mediafire-file';
  return { buffer: buf, fileName };
}

async function cleanup(dir) {
  try { await fsp.rm(dir, { recursive: true, force: true }); } catch (_) {}
}

module.exports = {
  name: 'mediafire',
  category: 'download',
  commands: ['mediafire'],
  aliases: { mediafire: ['mf'] },
  description: 'Download a MediaFire file. Usage: .mediafire <url>',
  execute: async (ctx) => {
    let tmpDir = null;
    try {
      const raw = ((ctx.args && ctx.args[0]) || '').trim();
      if (!raw) { await ctx.reply('❌ Usage: .mediafire <url>\nExample: .mediafire https://www.mediafire.com/file/…'); return; }
      let url;
      try { url = new URL(raw); } catch (_) { await ctx.reply('❌ That does not look like a valid URL.'); return; }
      const host = url.hostname.toLowerCase();
      const isDirect = DIRECT_HOST.test(host);
      const isPage = PAGE_HOST.test(host) && url.pathname.startsWith('/file/');
      if (!isDirect && !isPage) {
        await ctx.reply('❌ That link is not a MediaFire file link. Send a mediafire.com/file/ link or a direct download*.mediafire.com link.');
        return;
      }
      const limit = maxMb(ctx);
      const limitBytes = limit * 1024 * 1024;

      let directUrl = null;
      let fileName = '';
      if (isDirect) {
        directUrl = url.href;
      } else {
        // File page: fetch the HTML and extract the embedded direct link.
        await ctx.reply('🔍 Resolving the MediaFire file page…');
        let html = '';
        try {
          const res = await fetch(url.href, {
            headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36' },
            signal: AbortSignal.timeout(30000),
          });
          if (res.ok) html = await res.text();
        } catch (_) { html = ''; }
        const match = html.match(/https:\/\/download\d*\.mediafire\.com\/[A-Za-z0-9%_.\-/?=&+]+/);
        if (match) directUrl = match[0].replace(/&amp;/g, '&');
        const title = html.match(/<title>([^<]+)<\/title>/i);
        if (title) fileName = title[1].replace(/\s*-\s*MediaFire\s*$/i, '').trim();
      }

      if (directUrl) {
        try {
          const { buffer, fileName: fetchedName } = await downloadViaFetch(directUrl, limitBytes);
          const name = fileName || fetchedName || 'mediafire-file';
          const mime = guessMime(name);
          const caption = '📁 MediaFire — ' + name;
          if (mime === 'video/mp4') await ctx.sock.sendMessage(ctx.chatId, { video: buffer, mimetype: mime, caption });
          else if (mime.startsWith('image/')) await ctx.sock.sendMessage(ctx.chatId, { image: buffer, caption });
          else if (mime.startsWith('audio/')) await ctx.sock.sendMessage(ctx.chatId, { audio: buffer, mimetype: mime, fileName: name });
          else await ctx.sock.sendMessage(ctx.chatId, { document: buffer, mimetype: mime, fileName: name, caption });
          return;
        } catch (err) {
          if (err && err.message === 'TOO_LARGE') { await ctx.reply('❌ That file is over the ' + limit + ' MB download limit.'); return; }
          if (!isPage) {
            await ctx.reply('❌ Could not download that direct MediaFire link (' + String(err.message || err).slice(0, 120) + '). The link may have expired.');
            return;
          }
          // File page whose direct link failed: fall through to yt-dlp.
        }
      }

      // Fallback for file pages: yt-dlp.
      if (await hasYtDlp()) {
        tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aries-mf-'));
        const outTpl = path.join(tmpDir, 'media.%(ext)s');
        try {
          await run(ytDlpBin(), [
            '--no-playlist', '--no-warnings',
            '--max-filesize', limit + 'M',
            '-o', outTpl, url.href,
          ], 120000);
        } catch (err) {
          await ctx.reply('❌ MediaFire download failed. I could not resolve a direct download link from that file page, and yt-dlp could not fetch it either. The file may be private, removed, or protected.');
          return;
        }
        const files = (await fsp.readdir(tmpDir)).filter((f) => !f.endsWith('.part'));
        if (!files.length) { await ctx.reply('❌ Nothing was downloaded from MediaFire. The file may be private or removed.'); return; }
        const filePath = path.join(tmpDir, files[0]);
        const stat = await fsp.stat(filePath);
        if (stat.size > limitBytes) { await ctx.reply('❌ That file is over the ' + limit + ' MB download limit.'); return; }
        const buffer = await fsp.readFile(filePath);
        const name = fileName || files[0];
        await ctx.sock.sendMessage(ctx.chatId, { document: buffer, mimetype: guessMime(name), fileName: name, caption: '📁 MediaFire — ' + name });
        return;
      }

      await ctx.reply(
        '❌ I could not resolve a direct download link from that MediaFire file page. ' +
        'Direct-link extraction needs the file page and may fail if MediaFire changes its layout or the file is protected. ' +
        'Try sending the direct download*.mediafire.com link instead. yt-dlp is auto-installed by the bot when it can reach the internet — no API key is needed.'
      );
    } catch (err) {
      try { await ctx.reply('❌ MediaFire download failed. Please try again later.'); } catch (_) {}
    } finally {
      if (tmpDir) await cleanup(tmpDir);
    }
  },
};
