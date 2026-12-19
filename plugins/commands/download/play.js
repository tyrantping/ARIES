'use strict';
/**
 * ARIES MD — .play <song name or YouTube URL> (+ .ytmp3 / .music / .song / .mp3)
 * and .stop to cancel an in-progress download.
 *
 * Mechanism (reimplemented for ARIES, no RIOT code copied):
 *   1. Resolve yt-dlp through lib/ytdlp.js — system binary, bundled
 *      binary, or auto-downloaded standalone binary. No API key.
 *   2. Search YouTube with ytsearch1:<query> (or use a YouTube URL
 *      directly) and download best audio only, capped by duration
 *      (25 min) and size (MAX_DOWNLOAD_MB).
 *   3. Send the real file as a native WhatsApp audio message with a
 *      title/artist/duration/size caption, then delete the temp dir.
 *   4. One song per chat at a time; .stop aborts the download (the
 *      child process is killed and the promise rejects as "stopped").
 * 1.0.25: production goes through lib/songSources (cache, direct and
 * Audius links, this yt-dlp path, downloadable Audius + licensed
 * Archive fallbacks when YouTube bot-blocks the panel; no cookies).
 * No new dependencies. Tests inject a fake downloader via
 * _setDownloaderForTests — no live downloads in tests.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const MAX_MINUTES = 25;
const SEARCH_TIMEOUT_MS = 270000; // per-source caps inside lib/songSources; this is the hard ceiling
const MAX_FILE_MB_FALLBACK = 50;

const isUrl = (s) => /^https?:\/\//i.test(String(s || '').trim());

/** chatId -> { abort, child, startedAt } — one active download per chat. */
const activeJobs = new Map();

function fmtDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function maxMb(ctx) {
  const v = Number((ctx.config && ctx.config.MAX_DOWNLOAD_MB) || process.env.MAX_DOWNLOAD_MB || MAX_FILE_MB_FALLBACK);
  return Number.isFinite(v) && v > 0 ? v : MAX_FILE_MB_FALLBACK;
}

function mimetypeForExt(ext) {
  if (ext === 'mp3') return 'audio/mpeg';
  if (ext === 'webm' || ext === 'opus') return 'audio/ogg; codecs=opus';
  if (ext === 'ogg') return 'audio/ogg';
  if (ext === 'wav') return 'audio/wav';
  return 'audio/mp4'; // m4a / aac
}

/** Run a process, collecting stdout/stderr; abort kills the child. */
function runProcess(cmd, args, { signal, onChild } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    if (typeof onChild === 'function') onChild(child);
    let out = '';
    let errOut = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { errOut += d; });
    const onAbort = () => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    };
    if (signal) {
      if (signal.aborted) { onAbort(); return reject(Object.assign(new Error('stopped'), { stopped: true })); }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (signal && signal.aborted) return reject(Object.assign(new Error('stopped'), { stopped: true }));
      if (code === 0) return resolve(out);
      const lastLine = errOut.split('\n').map((l) => l.trim()).filter(Boolean).pop();
      reject(new Error(lastLine || `yt-dlp exited with code ${code}`));
    });
  });
}

/**
 * Search YouTube (or fetch a URL) and download the audio to a temp dir.
 * Returns { buffer, mimetype, ext, title, artist, duration, thumbnail }.
 * Temp files are always removed, even on failure.
 */
async function downloadAudioWithYtDlp(query, { signal, onChild } = {}) {
  const { ensureYtDlp } = require('../../../lib/ytdlp');
  const res = await ensureYtDlp();
  if (!res.ok) throw new Error(res.error || 'yt-dlp is not available on this host.');
  const bin = res.path || 'yt-dlp';
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aries-play-'));
  try {
    const input = isUrl(query) ? query.trim() : `ytsearch1:${query.trim()}`;
    const args = [
      '--no-playlist', '--no-warnings',
      '--socket-timeout', '15', '--retries', '1', '--force-ipv4',
      '--match-filter', `!is_live & duration <=? ${MAX_MINUTES * 60}`,
      '-f', 'bestaudio[ext=m4a]/bestaudio/best',
      '--print', '%(title)s||%(duration)s||%(uploader)s||%(id)s',
      '-o', path.join(dir, 'song.%(ext)s'),
      input,
    ];
    const out = await runProcess(bin, args, { signal, onChild });
    const files = (await fsp.readdir(dir)).filter((f) => !f.endsWith('.part'));
    if (!files.length) throw new Error('yt-dlp finished but produced no audio file.');
    const file = path.join(dir, files[0]);
    const buffer = await fsp.readFile(file);
    const metaLine = (out.split('\n').find((l) => l.includes('||')) || '').split('||');
    const [title = '', dur = '', uploader = '', vid = ''] = metaLine;
    const ext = path.extname(file).slice(1).toLowerCase() || 'm4a';
    return {
      buffer,
      mimetype: mimetypeForExt(ext),
      ext,
      title: title || query,
      artist: uploader === 'NA' ? '' : uploader,
      duration: Number(dur) || 0,
      thumbnail: vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : '',
    };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 1.0.25: the full chain (lib/songSources) — cache, direct/Audius links,
 * this same yt-dlp path, then downloadable Audius + licensed Internet
 * Archive when YouTube bot-blocks the panel. No cookies, no evasion.
 */
async function downloadSong(query, opts = {}) {
  return require('../../../lib/songSources').downloadSong(query, { ...opts, ytDlp: downloadAudioWithYtDlp });
}

// Injectable downloader (tests replace this; production uses the chain).
let downloaderOverride = null;
function _setDownloaderForTests(fn) {
  downloaderOverride = fn || null;
}

async function handleStop(ctx) {
  const job = activeJobs.get(ctx.chatId);
  if (!job) {
    await ctx.reply('⏹️ Nothing is downloading in this chat.');
    return;
  }
  try { job.child && job.child.kill('SIGKILL'); } catch { /* ignore */ }
  job.abort.abort();
  await ctx.reply('⏹️ Stopped the download.');
}

async function handlePlay(ctx) {
  const query = String(ctx.text || '').trim();
  if (!query) {
    await ctx.reply(
      '🎵 *Usage:* .play <song name or link>\n\n' +
      'Examples:\n• .play faded alan walker\n• .play https://soundcloud.com/artist/track\n• .play https://example.com/song.mp3 (direct audio)\n• a downloadable Audius link works too\n\n' +
      'If YouTube is bot-blocking this panel, I try downloadable Audius and licensed Internet Archive — mainstream songs often are not there. Cancel with .stop'
    );
    return;
  }
  if (activeJobs.has(ctx.chatId)) {
    await ctx.reply('⏳ A song is already on the way in this chat. Use .stop to cancel it.');
    return;
  }
  const abort = new AbortController();
  const job = { abort, child: null, startedAt: Date.now() };
  activeJobs.set(ctx.chatId, job);
  await ctx.reply(`🔍 Searching for *${query.slice(0, 80)}*…`);
  let timedOut = false;
  try {
    const download = downloaderOverride || downloadSong;
    const song = await Promise.race([
      download(query, { signal: abort.signal, onChild: (c) => { job.child = c; } }),
      new Promise((_, reject) => {
        const t = setTimeout(() => {
          timedOut = true;
          abort.abort();
          reject(new Error('Song search timed out.'));
        }, SEARCH_TIMEOUT_MS);
        if (t.unref) t.unref();
        abort.signal.addEventListener('abort', () => clearTimeout(t), { once: true });
      }),
    ]);
    if (abort.signal.aborted && !timedOut) return; // stopped — .stop already replied
    const limit = maxMb(ctx) * 1024 * 1024;
    if (song.buffer.length > limit) {
      await ctx.reply(`❌ That song is ${(song.buffer.length / 1048576).toFixed(1)} MB — over the ${maxMb(ctx)} MB download limit.`);
      return;
    }
    if (song.buffer.length < 20000) {
      await ctx.reply('❌ The download came back empty. Try a clearer song name or a different link.');
      return;
    }
    const title = song.title || query;
    const caption =
      `🎵 *${title}*\n` +
      (song.artist ? `👤 ${song.artist}\n` : '') +
      `⏱️ ${fmtDuration(song.duration)} · 📦 ${(song.buffer.length / 1048576).toFixed(2)} MB\n` +
      (song.source ? `📡 Source: ${song.source}${song.cached ? ' (from cache)' : ''}\n` : '') +
      `> ✦ ARIES MD ✦`;
    await ctx.sock.sendMessage(ctx.chatId, {
      audio: song.buffer,
      mimetype: song.mimetype || 'audio/mp4',
      fileName: `${title.replace(/[\\/:*?"<>|]/g, '').slice(0, 60)}.${song.ext || 'm4a'}`,
      caption,
      contextInfo: {
        externalAdReply: {
          title: title.slice(0, 80),
          body: `${song.artist || 'ARIES MD'} · ${fmtDuration(song.duration)}`,
          thumbnailUrl: song.thumbnail || undefined,
          mediaType: 1,
          renderLargerThumbnail: false,
        },
      },
    }, { quoted: ctx.msg });
  } catch (err) {
    if (!timedOut && err && (err.stopped || abort.signal.aborted)) return; // .stop handled it
    try {
      // Plain, honest reason from lib/songSources — never raw yt-dlp text.
      await ctx.reply(timedOut
        ? '❌ *That took too long, so I stopped it.* Try again, or send the audio file / a direct audio link.'
        : `❌ *Couldn't get that song.*\n${(err && err.userMessage) || 'Try a clearer name, e.g. _.play song title artist_, or send the audio file / a direct audio, SoundCloud or downloadable Audius link.'}`);
    } catch { /* reply failed */ }
  } finally {
    activeJobs.delete(ctx.chatId);
  }
}

module.exports = {
  name: 'play',
  category: 'download',
  commands: ['play', 'ytmp3', 'music', 'song', 'mp3', 'stop'],
  aliases: {
    play: ['ytmp3', 'music', 'song', 'mp3'],
  },
  description: 'Play / download a song — .play <song name, direct audio, SoundCloud or downloadable Audius link>. Legal fallbacks if YouTube blocks the panel. Cancel with .stop.',
  execute: async (ctx) => {
    if (ctx.command === 'stop') return handleStop(ctx);
    return handlePlay(ctx);
  },
  _internals: { activeJobs, downloadAudioWithYtDlp, downloadSong, fmtDuration, isUrl, _setDownloaderForTests },
};
