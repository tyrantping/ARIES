'use strict';
/**
 * ARIES MD — ✧ALMEER INNER CIRCLE✧ (1.0.24, song fallbacks 1.0.25, owner only).
 *
 * LIVE-PROVEN 2026-12-19: .closefriendstest posted a status the test
 * phone showed with a PURPLE RING, the ✧ALMEER INNER CIRCLE✧ list name,
 * and WhatsApp's own sheet: "You're in …'s custom audience — only people
 * added to ✧ALMEER INNER CIRCLE✧ can see this status." This plugin turns
 * that exact proven shape (ContextInfo.statusAudienceMetadata,
 * audienceType 1, same listEmoji) into a real feature:
 *
 *   .circle add <number…> / remove <number> / list / clear yes / name <name>
 *   .circlepost <text>                  violet text status, circle only
 *   .circlepost [caption]  (reply to an image / video / audio)
 *   .circlesong <song name> [start=0:45]
 *   .circlehelp
 *
 * Honest rules, never bent:
 *   - The audience is the circle you built + you. NEVER all contacts,
 *     never a group. Empty circle = nothing is posted, with instructions.
 *   - A song goes up as a VIDEO status (your exact ALMEER shield logo +
 *     the song), because WhatsApp status has no reliable "song file"
 *     shape a bot can send. WhatsApp's own Help says one status video is
 *     at most 90 seconds, so the clip is cut to 89 seconds and the reply
 *     says exactly which part was posted. start=0:45 picks the part.
 *   - If the song download or ffmpeg fails, a plain honest reason is
 *     shown (1.0.25: never raw yt-dlp cookie text) and nothing is faked.
 *     YouTube bot-block -> cache / downloadable Audius / licensed
 *     Archive via lib/songSources; mainstream songs often are not there,
 *     and sending the file + replying .circlepost always works.
 *   - Numbers are masked in every reply. The list itself lives in
 *     data/aries.json on your panel (values.innerCircle), so it survives
 *     restarts and updates (data/ is protected by .update).
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { resolveEffectiveOwnerJid } = require('../../auth/owner');

const DEFAULT_NAME = '✧ALMEER INNER CIRCLE✧';
const LIST_EMOJI = '✧'; // exactly what the live-proven test sent
const VIOLET = '#7C3AED';
const MAX_MEMBERS = 100; // bot cap: every status is encrypted per person
const STATUS_VIDEO_LIMIT = 90; // WhatsApp Help: one status video, 90s max
const CLIP_SECONDS = 89; // stay safely under it
const LOGO = path.join(__dirname, '..', '..', 'assets', 'calls', 'almeer-logo.jpg');

const plain = (ctx, text) => ctx.reply(text, { plain: true });
const sentId = (m) => (m && m.key && m.key.id) || '(no id returned)';

function errorText(err) {
  if (!err) return 'unknown error';
  const bits = [err.message || String(err)];
  if (err.statusCode) bits.push(`statusCode ${err.statusCode}`);
  if (err.code) bits.push(`code ${err.code}`);
  return bits.join(' · ');
}

function maskDigits(d) {
  const s = String(d || '');
  return s.length > 6 ? `${s.slice(0, 4)}•••${s.slice(-3)}` : s;
}

/** 2547XXXXXXXX / +2547XXXXXXXX / Kenyan 07XXXXXXXX -> digits, else null. */
function phoneDigits(token) {
  if (!token || !/^\+?[\d-]+$/.test(String(token))) return null;
  let digits = String(token).replace(/[^0-9]/g, '');
  // Kenyan local form: 07XX… / 01XX… (10 digits) -> 254…
  if (/^0[17]\d{8}$/.test(digits)) digits = `254${digits.slice(1)}`;
  if (digits.length < 7 || digits.length > 15) return null;
  return digits;
}

function ownerJid(ctx) {
  try {
    const j = resolveEffectiveOwnerJid(ctx.config || {}, ctx.db);
    if (j) return j;
  } catch { /* fall through to the live socket */ }
  const me = ctx.sock && ctx.sock.user && ctx.sock.user.id;
  if (me && String(me).endsWith('@s.whatsapp.net')) {
    const [user, server] = String(me).split('@');
    return `${user.split(':')[0]}@${server}`;
  }
  return null;
}

/* ------------------------------- storage ------------------------------- */

function dbOf(ctx) {
  if (ctx.db && typeof ctx.db.getValue === 'function') return ctx.db;
  return require('../../lib/database');
}

function loadCircle(ctx) {
  let raw = null;
  try { raw = dbOf(ctx).getValue('innerCircle', null); } catch { raw = null; }
  const members = raw && Array.isArray(raw.members)
    ? [...new Set(raw.members.map((m) => String(m).replace(/[^0-9]/g, '')).filter((m) => m.length >= 7 && m.length <= 15))].slice(0, MAX_MEMBERS)
    : [];
  const name = raw && typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 60) : DEFAULT_NAME;
  return { name, members };
}

function saveCircle(ctx, circle) {
  dbOf(ctx).setValue('innerCircle', { name: circle.name, members: circle.members });
  return circle;
}

/** The proven shape — byte-for-byte the same fields as the live test. */
function audienceMeta(circle) {
  return { audienceType: 1, listName: circle.name, listEmoji: LIST_EMOJI };
}

/**
 * Who can see it: you + the circle. Returns null (and the caller posts
 * NOTHING) when the circle is empty or your own number is unknown.
 */
function circleAudience(ctx, circle) {
  const me = ownerJid(ctx);
  if (!me) return { error: '❌ I could not work out your own number, so I posted nothing. Check .owner first.' };
  if (!circle.members.length) {
    return {
      error: `🟣 Your circle is empty, so I posted nothing.\n`
        + `Add people first, for example:\n.circle add 2547XXXXXXXX\n`
        + `Then post again. Only the people you add (plus you) can ever see these statuses — never all contacts.`,
    };
  }
  const list = [me];
  for (const d of circle.members) {
    const jid = `${d}@s.whatsapp.net`;
    if (!list.includes(jid)) list.push(jid);
  }
  return { list, me, note: `${circle.members.length} in the circle + you` };
}

const doneLine = (circle, aud, what, sent) =>
  `🟣 Posted to ${circle.name}: ${what}\n`
  + `👥 Only ${aud.note} can see it (purple ring). Status id ${sentId(sent)}.`;

/* ------------------------------ .circle ------------------------------ */

const HELP = [
  '🟣 *✧ALMEER INNER CIRCLE✧ — how to use it*',
  '',
  '*1. Build your circle (once):*',
  '.circle add 2547XXXXXXXX',
  '.circle add 2547XXXXXXXX 2547YYYYYYYY   (several at once, 07… also works)',
  '.circle list',
  '.circle remove 2547XXXXXXXX',
  '.circle name ✧MY PEOPLE✧   (rename; .circle name default puts it back)',
  '.circle clear yes',
  '',
  '*2. Post to them only:*',
  '.circlepost Studio tonight. New song coming.   (violet text status)',
  'Reply to a photo with:  .circlepost',
  'Reply to a video with:  .circlepost watch this',
  'Reply to a song/audio with:  .circlepost   (goes up as logo + song)',
  '',
  '*3. Post a song by name:*',
  '.circlesong faded alan walker',
  '.circlesong faded alan walker start=0:45   (start at the chorus)',
  '.circlesong <direct .mp3 link / SoundCloud link / downloadable Audius link>',
  'If YouTube is bot-blocking this panel I try downloadable Audius and licensed Internet Archive — mainstream songs often are not there. The always-works route: send the song file here, then reply to it with .circlepost.',
  '',
  'They see a purple ring and your circle name. Nobody outside the circle sees anything — never all contacts.',
  `Honest limit: WhatsApp allows one status video of at most ${STATUS_VIDEO_LIMIT} seconds, so a song is posted as a ${CLIP_SECONDS}-second clip (the reply tells you which part). Use start= to choose the best part.`,
].join('\n');

async function cmdCircle(ctx) {
  const args = ctx.args || [];
  const sub = String(args[0] || '').toLowerCase();
  const circle = loadCircle(ctx);

  if (!sub || sub === 'list') {
    if (!circle.members.length) {
      return plain(ctx, `🟣 *${circle.name}* is empty.\nAdd someone: .circle add 2547XXXXXXXX\nFull guide: .circlehelp`);
    }
    return plain(ctx, [
      `🟣 *${circle.name}* — ${circle.members.length} ${circle.members.length === 1 ? 'person' : 'people'} (+ you)`,
      ...circle.members.map((d, i) => `${i + 1}. ${maskDigits(d)}`),
      '',
      'Post: .circlepost <text> · .circlesong <song name> · or reply to a photo/video/song with .circlepost',
    ].join('\n'));
  }

  if (sub === 'add') {
    const me = ownerJid(ctx);
    const meDigits = me ? me.split('@')[0] : null;
    const tokens = args.slice(1);
    if (!tokens.length) return plain(ctx, '❌ Usage: .circle add 2547XXXXXXXX  (several numbers at once is fine; Kenyan 07… also works)');
    const added = []; const skipped = [];
    for (const t of tokens) {
      const d = phoneDigits(t);
      if (!d) { skipped.push(`${t} (not a number)`); continue; }
      if (d === meDigits) { skipped.push(`${maskDigits(d)} (that is you — always included)`); continue; }
      if (circle.members.includes(d)) { skipped.push(`${maskDigits(d)} (already in)`); continue; }
      if (circle.members.length >= MAX_MEMBERS) { skipped.push(`${maskDigits(d)} (circle full at ${MAX_MEMBERS})`); continue; }
      circle.members.push(d); added.push(maskDigits(d));
    }
    if (added.length) saveCircle(ctx, circle);
    return plain(ctx, [
      added.length ? `🟣 Added to ${circle.name}: ${added.join(', ')}` : '🟣 Nobody new added.',
      ...(skipped.length ? [`Skipped: ${skipped.join(', ')}`] : []),
      `Circle now: ${circle.members.length} ${circle.members.length === 1 ? 'person' : 'people'} + you.`,
      'Next: .circlepost <text>  or  .circlesong <song name>',
    ].join('\n'));
  }

  if (sub === 'remove' || sub === 'del' || sub === 'delete') {
    const d = phoneDigits(args[1]);
    if (!d) return plain(ctx, '❌ Usage: .circle remove 2547XXXXXXXX');
    const before = circle.members.length;
    circle.members = circle.members.filter((m) => m !== d);
    if (circle.members.length === before) return plain(ctx, `🟣 ${maskDigits(d)} was not in the circle. Nothing changed.`);
    saveCircle(ctx, circle);
    return plain(ctx, `🟣 Removed ${maskDigits(d)}. Circle now: ${circle.members.length} + you. They will not see new circle statuses.`);
  }

  if (sub === 'clear') {
    if (String(args[1] || '').toLowerCase() !== 'yes') {
      return plain(ctx, `⚠️ That empties ${circle.name} (${circle.members.length} people). If you mean it: .circle clear yes`);
    }
    circle.members = [];
    saveCircle(ctx, circle);
    return plain(ctx, `🟣 ${circle.name} is empty now. Nothing can be posted to it until you .circle add someone.`);
  }

  if (sub === 'name') {
    const name = args.slice(1).join(' ').trim();
    if (!name) return plain(ctx, `🟣 Circle name: ${circle.name}\nRename: .circle name ✧MY PEOPLE✧`);
    circle.name = name.toLowerCase() === 'default' ? DEFAULT_NAME : name.slice(0, 60);
    saveCircle(ctx, circle);
    return plain(ctx, `🟣 Circle renamed: *${circle.name}*\nThat is the name they will see under the purple ring on new statuses.`);
  }

  return plain(ctx, `❌ I do not know ".circle ${sub}".\n\n${HELP}`);
}

/* --------------------------- quoted media --------------------------- */

function unwrap(message) {
  let m = message;
  for (let i = 0; i < 4 && m; i += 1) {
    const inner = (m.ephemeralMessage && m.ephemeralMessage.message)
      || (m.viewOnceMessage && m.viewOnceMessage.message)
      || (m.viewOnceMessageV2 && m.viewOnceMessageV2.message)
      || (m.documentWithCaptionMessage && m.documentWithCaptionMessage.message);
    if (!inner) break;
    m = inner;
  }
  return m;
}

function quotedMessage(ctx) {
  if (ctx.quoted && ctx.quoted.message) return unwrap(ctx.quoted.message);
  const m = ctx.msg && ctx.msg.message;
  const info = m && ((m.extendedTextMessage && m.extendedTextMessage.contextInfo)
    || (m.imageMessage && m.imageMessage.contextInfo)
    || (m.videoMessage && m.videoMessage.contextInfo));
  return info && info.quotedMessage ? unwrap(info.quotedMessage) : null;
}

/** -> { kind: image|video|audio, media, downloadType } or null */
function mediaOf(message) {
  if (!message) return null;
  if (message.imageMessage) return { kind: 'image', media: message.imageMessage, downloadType: 'image' };
  if (message.videoMessage) return { kind: 'video', media: message.videoMessage, downloadType: 'video' };
  if (message.audioMessage) return { kind: 'audio', media: message.audioMessage, downloadType: 'audio' };
  if (message.documentMessage) {
    const mime = String(message.documentMessage.mimetype || '');
    if (mime.startsWith('audio/')) return { kind: 'audio', media: message.documentMessage, downloadType: 'document' };
    if (mime.startsWith('video/')) return { kind: 'video', media: message.documentMessage, downloadType: 'document' };
    if (mime.startsWith('image/')) return { kind: 'image', media: message.documentMessage, downloadType: 'document' };
  }
  return null;
}

let mediaDownloaderOverride = null;
async function downloadMedia(found) {
  if (mediaDownloaderOverride) return mediaDownloaderOverride(found);
  const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
  const stream = await downloadContentFromMessage(found.media, found.downloadType);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  if (!buffer.length) throw new Error('WhatsApp gave back an empty file for that media');
  return buffer;
}

/* ------------------------- song -> logo video ------------------------- */

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.FFMPEG_PATH || 'ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let errOut = '';
    child.stderr.on('data', (d) => { errOut = (errOut + d).slice(-4000); });
    child.on('error', (err) => reject(Object.assign(err, { ffmpegMissing: err.code === 'ENOENT' })));
    child.on('close', (code) => {
      if (code === 0) return resolve();
      const last = errOut.split('\n').map((l) => l.trim()).filter(Boolean).pop();
      reject(new Error(last || `ffmpeg exited with code ${code}`));
    });
  });
}

/**
 * Your exact ALMEER shield (360x640, the call logo) + the song, cut to a
 * status-sized clip. libx264 first; the plain mpeg4 encoder is the
 * fallback for hosts whose ffmpeg was built without libx264.
 */
async function makeLogoVideo(audioBuffer, ext, { start = 0, seconds = CLIP_SECONDS } = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aries-circle-'));
  try {
    const audioFile = path.join(dir, `song.${String(ext || 'm4a').replace(/[^a-z0-9]/gi, '') || 'm4a'}`);
    const outFile = path.join(dir, 'status.mp4');
    await fsp.writeFile(audioFile, audioBuffer);
    const base = (encoder) => [
      '-y', '-loglevel', 'error',
      '-loop', '1', '-framerate', '10', '-i', LOGO,
      ...(start > 0 ? ['-ss', String(start)] : []), '-i', audioFile,
      '-t', String(seconds),
      '-c:v', encoder, ...(encoder === 'libx264' ? ['-preset', 'veryfast', '-profile:v', 'baseline'] : []),
      '-pix_fmt', 'yuv420p', '-r', '10',
      '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
      '-shortest', '-movflags', '+faststart', outFile,
    ];
    try {
      await runFfmpeg(base('libx264'));
    } catch (err) {
      if (err.ffmpegMissing) throw err;
      await runFfmpeg(base('mpeg4'));
    }
    const buffer = await fsp.readFile(outFile);
    if (buffer.length < 10000) throw new Error('ffmpeg produced an empty video');
    return buffer;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

let videoMakerOverride = null;
let songDownloaderOverride = null;

function fmtTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "0:45" / "45" / "1:02:03" -> seconds, else null. */
function parseStart(token) {
  const m = /^start=([\d:]+)$/i.exec(String(token || ''));
  if (!m) return null;
  const parts = m[1].split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

async function postAudioAsStatus(ctx, circle, aud, { buffer, ext, mimetype, title, start = 0, duration = 0, source = '', cached = false }) {
  const caption = `🎵 ${title}\n${circle.name}`;
  const make = videoMakerOverride || makeLogoVideo;
  let video = null;
  let ffmpegError = null;
  try {
    video = await make(buffer, ext, { start, seconds: CLIP_SECONDS });
  } catch (err) {
    ffmpegError = err;
  }
  if (video) {
    const sent = await ctx.sock.sendMessage('status@broadcast',
      { video, caption, mimetype: 'video/mp4', contextInfo: { statusAudienceMetadata: audienceMeta(circle) } },
      { statusJidList: aud.list });
    const clip = duration > 0
      ? `🎧 Clip: ${fmtTime(start)}–${fmtTime(Math.min(duration, start + CLIP_SECONDS))} of ${fmtTime(duration)}`
        + (duration - start > CLIP_SECONDS ? ` (WhatsApp allows ${STATUS_VIDEO_LIMIT} seconds per status video — add start=0:45 to post a different part)` : '')
      : `🎧 Up to ${CLIP_SECONDS} seconds (WhatsApp status limit ${STATUS_VIDEO_LIMIT}s).`;
    return plain(ctx, `${doneLine(circle, aud, `🎵 ${title} — your ALMEER shield + the song`, sent)}\n${clip}${source ? `\n📡 Source: ${source}${cached ? ' (from cache)' : ''}` : ''}`);
  }
  // No ffmpeg on this host: try the plain audio status shape, labelled.
  const sent = await ctx.sock.sendMessage('status@broadcast',
    { audio: buffer, mimetype: mimetype || 'audio/mp4', ptt: false, contextInfo: { statusAudienceMetadata: audienceMeta(circle) } },
    { statusJidList: aud.list });
  return plain(ctx, `${doneLine(circle, aud, `🎵 ${title} (audio only)`, sent)}\n`
    + `⚠️ Honest: I could not build the logo video here (${errorText(ffmpegError)}), so this went up as a plain audio status — that shape is NOT live-proven yet. Check the second phone and tell Archie what you see.`);
}

/* ---------------------------- .circlepost ---------------------------- */

async function cmdCirclePost(ctx) {
  const circle = loadCircle(ctx);
  const aud = circleAudience(ctx, circle);
  if (aud.error) return plain(ctx, aud.error);
  const text = String(ctx.text || '').trim();
  const found = mediaOf(quotedMessage(ctx));

  if (found) {
    const buffer = await downloadMedia(found);
    const caption = text || (found.media.caption ? String(found.media.caption) : '');
    if (found.kind === 'audio') {
      const title = caption || found.media.fileName || 'ALMEER';
      const ext = String(found.media.mimetype || '').includes('ogg') ? 'ogg'
        : String(found.media.mimetype || '').includes('mpeg') ? 'mp3' : 'm4a';
      return postAudioAsStatus(ctx, circle, aud, {
        buffer, ext, mimetype: found.media.mimetype, title, duration: Number(found.media.seconds) || 0,
      });
    }
    const content = found.kind === 'image'
      ? { image: buffer, caption: caption || undefined }
      : { video: buffer, caption: caption || undefined, mimetype: found.media.mimetype || 'video/mp4' };
    content.contextInfo = { statusAudienceMetadata: audienceMeta(circle) };
    const sent = await ctx.sock.sendMessage('status@broadcast', content, { statusJidList: aud.list });
    const secs = Number(found.media.seconds) || 0;
    const warn = found.kind === 'video' && secs > STATUS_VIDEO_LIMIT
      ? `\n⚠️ That video is ${fmtTime(secs)} — WhatsApp says one status video is at most ${STATUS_VIDEO_LIMIT} seconds, so phones may cut it. Check the second phone.`
      : '';
    return plain(ctx, doneLine(circle, aud, found.kind === 'image' ? '🖼️ photo' : '🎬 video', sent) + warn);
  }

  if (!text) {
    return plain(ctx, '🟣 Usage:\n.circlepost Studio tonight. New song coming.\n'
      + 'Or reply to a photo, video or song with .circlepost\n'
      + 'Or: .circlesong faded alan walker');
  }
  const sent = await ctx.sock.sendMessage('status@broadcast',
    { text, contextInfo: { statusAudienceMetadata: audienceMeta(circle) } },
    { statusJidList: aud.list, backgroundColor: VIOLET, font: 6 });
  return plain(ctx, doneLine(circle, aud, 'violet text status', sent));
}

/* ---------------------------- .circlesong ---------------------------- */

let songBusy = false;

async function cmdCircleSong(ctx) {
  const circle = loadCircle(ctx);
  const aud = circleAudience(ctx, circle);
  if (aud.error) return plain(ctx, aud.error);

  const tokens = String(ctx.text || '').trim().split(/\s+/).filter(Boolean);
  let start = 0;
  const query = tokens.filter((t) => {
    const s = parseStart(t);
    if (s === null) return true;
    start = s;
    return false;
  }).join(' ').trim();
  if (!query) {
    return plain(ctx, '🟣 Usage: .circlesong faded alan walker\n'
      + 'Pick the part: .circlesong faded alan walker start=0:45\n'
      + 'Or a link: direct .mp3, SoundCloud, or downloadable Audius.\n'
      + 'Always works: send the song file here, then reply to it with .circlepost.');
  }
  if (songBusy) return plain(ctx, '⏳ A circle song is already being prepared. Give it a moment.');
  songBusy = true;
  await plain(ctx, `🔍 Getting *${query.slice(0, 80)}* for ${circle.name}…`);
  try {
    const download = songDownloaderOverride
      || require('./download/play')._internals.downloadSong;
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; abort.abort(); }, 270000);
    if (timer.unref) timer.unref();
    let song;
    try {
      song = await download(query, { signal: abort.signal });
    } catch (err) {
      // 1.0.25: plain reason from lib/songSources — never raw yt-dlp
      // text, never cookie instructions. Nothing is posted.
      const why = timedOut
        ? 'That took too long, so I stopped it. Try again, or send the audio file and reply .circlepost.'
        : (err && err.userMessage)
          || 'Could not get that song. Send the audio file and reply .circlepost, or send a direct audio/SoundCloud/Audius link.';
      return plain(ctx, `❌ Nothing was posted.\n${why}`);
    } finally {
      clearTimeout(timer);
    }
    if (!song || !song.buffer || song.buffer.length < 20000) {
      return plain(ctx, '❌ The download came back empty — nothing was posted. Try a clearer song name, or send the file here and reply to it with .circlepost.');
    }
    const duration = Number(song.duration) || 0;
    if (duration > 0 && start >= duration) {
      return plain(ctx, `❌ start=${fmtTime(start)} is past the end of that song (${fmtTime(duration)}). Nothing posted — try a smaller start=.`);
    }
    const title = `${song.title || query}${song.artist ? ` — ${song.artist}` : ''}`;
    return await postAudioAsStatus(ctx, circle, aud, {
      buffer: song.buffer, ext: song.ext, mimetype: song.mimetype, title, start, duration,
      source: song.source || '', cached: Boolean(song.cached),
    });
  } finally {
    songBusy = false;
  }
}

/* ------------------------------- plugin ------------------------------- */

const HANDLERS = {
  circle: cmdCircle,
  circlepost: cmdCirclePost,
  circlesong: cmdCircleSong,
  circlehelp: async (ctx) => plain(ctx, HELP),
};

module.exports = {
  name: 'circle',
  category: 'settings', // shows under Status in the menu
  commands: Object.keys(HANDLERS),
  aliases: {},
  description: 'Owner only. ✧ALMEER INNER CIRCLE✧ purple-ring statuses: .circle add/list/remove, .circlepost <text> or reply to photo/video/song, .circlesong <song name>. Start with .circlehelp',
  ownerOnly: true,
  execute: async (ctx) => {
    const cmd = String(ctx.command || 'circlehelp').toLowerCase();
    const handler = HANDLERS[cmd] || HANDLERS.circlehelp;
    try {
      await handler(ctx);
    } catch (err) {
      try {
        await plain(ctx, `🟣❌ .${cmd} failed — nothing was posted after that point.\nExact error: ${errorText(err)}`);
      } catch { /* chat unreachable */ }
      if (ctx.logger && typeof ctx.logger.error === 'function') {
        try { ctx.logger.error('circle', `.${cmd} failed: ${errorText(err)}`); } catch { /* ignore */ }
      }
    }
  },
  _internals: {
    DEFAULT_NAME, MAX_MEMBERS, CLIP_SECONDS, STATUS_VIDEO_LIMIT, HELP,
    phoneDigits, maskDigits, loadCircle, audienceMeta, circleAudience,
    mediaOf, parseStart, fmtTime, makeLogoVideo,
    _setMediaDownloaderForTests: (fn) => { mediaDownloaderOverride = fn || null; },
    _setSongDownloaderForTests: (fn) => { songDownloaderOverride = fn || null; },
    _setVideoMakerForTests: (fn) => { videoMakerOverride = fn || null; },
  },
};
