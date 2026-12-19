'use strict';
/** tests/song-sources.test.js — 1.0.25 song fallbacks. Fully mocked
 * fetch + yt-dlp, temp cache dirs: no network in the suite.
 * The rules under test: no cookies/evasion, non-downloadable Audius is
 * never ripped, strict relevance (never a random song), SSRF guard,
 * cache + 6h bot-block memory, plain errors that say "send the file". */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { downloadSong, _internals: I } = require('../lib/songSources');

const AUDIO = Buffer.alloc(60000, 0x49);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aries-songs-'));
const BOT = () => { throw new Error("ERROR: [youtube] x: Sign in to confirm you're not a bot. Use --cookies-from-browser ..."); };

function res({ status = 200, json, audio, headers = {}, chunks } = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => h[String(k).toLowerCase()] || null },
    body: chunks ? (async function* () { for (const c of chunks) yield c; })() : null,
    json: json !== undefined ? async () => json : undefined,
    arrayBuffer: async () => (audio || AUDIO).buffer.slice((audio || AUDIO).byteOffset, (audio || AUDIO).byteOffset + (audio || AUDIO).length),
  };
}
const audiusTrack = (o = {}) => ({
  id: 't1', title: 'miss you [free download]', duration: 179,
  is_downloadable: true, is_streamable: true,
  user: { name: 'middle child', handle: 'middlechilddan' },
  artwork: { '480x480': 'https://img.example.com/a.jpg' }, ...o,
});

test('blocked YouTube -> downloadable Audius, block remembered, no cookie text anywhere', async () => {
  const dir = tmp(); const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('/v1/tracks/search')) {
      return res({ json: { data: [
        audiusTrack({ id: 'nope', is_downloadable: false }), // exact but NOT downloadable
        audiusTrack(),
      ] } });
    }
    if (String(url).includes('/v1/tracks/t1/stream')) return res({ headers: { 'content-type': 'audio/mpeg' } });
    throw new Error(`unexpected fetch ${url}`);
  };
  const song = await downloadSong('miss you middle child', { cacheDir: dir, fetchImpl, ytDlp: async () => BOT() });
  assert.equal(song.title, 'miss you [free download]');
  assert.match(song.source, /Audius \(artist marked it downloadable\)/);
  assert.equal(song.ext, 'mp3'); assert.equal(song.cached, false);
  assert.ok(!calls.some((u) => u.includes('nope')), 'non-downloadable stream never touched');
  const block = JSON.parse(fs.readFileSync(path.join(dir, 'youtube-blocked.json'), 'utf8'));
  assert.ok(block.until > Date.now() && block.until <= Date.now() + I.BLOCK_MS + 5000, '6h block persisted');
});

test('non-downloadable + unrelated + artist-only all rejected -> plain send-the-file error', async () => {
  const dir = tmp(); let streams = 0;
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/stream')) { streams += 1; return res({ headers: { 'content-type': 'audio/mpeg' } }); }
    if (u.includes('audius')) return res({ json: { data: [
      audiusTrack({ id: 'a', title: 'Faded - Alan Walker (cover)', is_downloadable: false, user: { name: 'Someone' } }),
      audiusTrack({ id: 'b', title: 'Totally Different Banger', user: { name: 'Nobody' } }),
      audiusTrack({ id: 'c', title: 'Another Song', user: { name: 'Faded Alan Walker' } }), // artist-only = random
    ] } });
    return res({ json: { response: { docs: [] } } }); // Archive: nothing licensed
  };
  await assert.rejects(
    downloadSong('faded alan walker', { cacheDir: dir, fetchImpl, ytDlp: async () => BOT() }),
    (err) => {
      assert.match(err.userMessage, /YouTube is blocking this panel \(bot check\)/);
      assert.match(err.userMessage, /tried Audius downloadable and Internet Archive licensed; no matching legal copy/);
      assert.match(err.userMessage, /Mainstream songs often aren't there/);
      assert.match(err.userMessage, /Send the audio file and reply \.circlepost/);
      assert.doesNotMatch(err.userMessage, /cookie/i);
      assert.equal(err.youtubeBlocked, true);
      assert.deepEqual(err.attempts.map((a) => a.source), ['YouTube', 'Audius', 'Internet Archive']);
      assert.doesNotMatch(JSON.stringify(err.attempts), /cookie/i, 'attempts classified, not raw');
      return true;
    });
  assert.equal(streams, 0, 'nothing was downloaded');
  assert.ok(!fs.readdirSync(dir).some((n) => n.endsWith('.audio')), 'failures are never cached');
});

test('Internet Archive: CC only, strict item AND file match, licence kept', async () => {
  const dir = tmp(); const calls = [];
  const fetchImpl = async (url) => {
    const u = String(url); calls.push(u);
    if (u.includes('audius')) return res({ json: { data: [] } });
    if (u.includes('advancedsearch')) return res({ json: { response: { docs: [
      { identifier: 'unlicensed', title: 'Neon Skyline', creator: 'Example Artist', licenseurl: 'https://example.com/all-rights' },
      { identifier: 'cc-item', title: 'Neon Skyline', creator: 'Example Artist', licenseurl: 'http://creativecommons.org/licenses/by/4.0/' },
    ] } } });
    if (u.includes('/metadata/cc-item')) return res({ json: { files: [
      { name: '01 Other Track.mp3', size: '4000000', length: '3:00' },
      { name: '02 Neon Skyline.mp3', title: 'Neon Skyline', size: '5000000', length: '3:32' },
      { name: 'huge.mp3', title: 'Neon Skyline', size: String(90 * 1024 * 1024), length: '3:32' },
    ] } });
    if (u.includes('/download/cc-item/')) return res({ headers: { 'content-type': 'audio/mpeg' } });
    throw new Error(`unexpected ${u}`);
  };
  const song = await downloadSong('neon skyline example artist',
    { cacheDir: dir, fetchImpl, ytDlp: async () => { throw new Error('no results'); } });
  assert.match(song.source, /Internet Archive \(Creative Commons/);
  assert.match(song.license, /creativecommons/);
  assert.equal(song.duration, 212);
  assert.ok(calls.some((u) => u.includes('advancedsearch') && new URL(u).searchParams.get('q').includes('licenseurl:(*creativecommons* OR *publicdomain*)')));
  assert.ok(calls.some((u) => u.includes('02%20Neon%20Skyline.mp3')), 'the matching file, not track 1');
  assert.ok(!calls.some((u) => u.includes('unlicensed')));
});

test('direct audio link works; SSRF (private, obfuscated, redirect-into-LAN) refused', async () => {
  const dir = tmp(); let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    if (String(url).includes('redir.example.com')) return res({ status: 302, headers: { location: 'http://127.0.0.1:8080/secret.mp3' } });
    return res({ headers: { 'content-type': 'audio/mpeg' } });
  };
  const song = await downloadSong('https://cdn.example.com/songs/My_New_Track.mp3', { cacheDir: dir, fetchImpl });
  assert.equal(song.title, 'My New Track'); assert.equal(song.source, 'direct link');

  for (const bad of [
    'http://localhost:3000/x.mp3', 'http://127.0.0.1/x.mp3', 'http://2130706433/x.mp3',
    'http://192.168.1.1/x.mp3', 'http://10.0.0.5/x.mp3', 'http://169.254.169.254/latest.mp3',
    'http://[::1]/x.mp3', 'http://[fd00::1]/x.mp3', 'http://nas.local/x.mp3',
    'http://intranet/x.mp3', 'https://user:pass@cdn.example.com/x.mp3', 'http://172.16.0.1/x.mp3',
  ]) {
    const before = calls;
    await assert.rejects(downloadSong(bad, { cacheDir: tmp(), fetchImpl }),
      (e) => /refused/.test(e.userMessage), bad);
    assert.equal(calls, before, `no fetch at all for ${bad}`);
  }
  await assert.rejects(downloadSong('https://redir.example.com/x.mp3', { cacheDir: tmp(), fetchImpl }),
    (e) => /private|refused/i.test(e.userMessage), 'redirect into the LAN dies');
  // A private non-audio link never reaches yt-dlp either.
  let yt = 0;
  await assert.rejects(downloadSong('http://127.0.0.1:9000/video', { cacheDir: tmp(), fetchImpl, ytDlp: async () => { yt += 1; } }));
  assert.equal(yt, 0);
  // Streaming cap: body bigger than the cap is cut, not buffered whole.
  await assert.rejects(downloadSong('https://cdn.example.com/big.mp3', {
    cacheDir: tmp(), maxBytes: 30000,
    fetchImpl: async () => res({ headers: { 'content-type': 'audio/mpeg' }, chunks: [Buffer.alloc(20000), Buffer.alloc(20000)] }),
  }), (e) => /cap/.test(e.userMessage));
  // HTML dressed as .mp3 is refused.
  await assert.rejects(downloadSong('https://cdn.example.com/fake.mp3', {
    cacheDir: tmp(), fetchImpl: async () => res({ headers: { 'content-type': 'text/html' } }),
  }), (e) => /not audio/.test(e.userMessage));
});

test('cache: second time is instant — no fetch, no yt-dlp; pruning keeps 30', async () => {
  const dir = tmp(); let calls = 0;
  const fetchImpl = async () => { calls += 1; return res({ headers: { 'content-type': 'audio/mpeg' } }); };
  await downloadSong('https://cdn.example.com/a.mp3', { cacheDir: dir, fetchImpl });
  const again = await downloadSong('https://cdn.example.com/a.mp3', {
    cacheDir: dir, fetchImpl: async () => { throw new Error('must not fetch'); },
    ytDlp: async () => { throw new Error('must not yt'); },
  });
  assert.equal(again.cached, true); assert.equal(again.buffer.length, AUDIO.length);
  assert.equal(calls, 1);
  for (let i = 0; i < 34; i += 1) {
    await downloadSong(`https://cdn.example.com/s${i}.mp3`, { cacheDir: dir, fetchImpl });
  }
  assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.audio')).length, 30);
});

test('remembered bot-block skips YouTube entirely (search and YouTube links)', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'youtube-blocked.json'),
    JSON.stringify({ until: Date.now() + 3600000, reason: 'YouTube bot check on this panel' }));
  let yt = 0;
  const fetchImpl = async (url) => (String(url).includes('/search')
    ? res({ json: { data: [audiusTrack()] } })
    : res({ headers: { 'content-type': 'audio/mpeg' } }));
  const song = await downloadSong('miss you middle child',
    { cacheDir: dir, fetchImpl, ytDlp: async () => { yt += 1; throw new Error('x'); } });
  assert.match(song.source, /Audius/); assert.equal(yt, 0, 'YouTube never re-hit while blocked');
  await assert.rejects(downloadSong('https://youtu.be/abc123', { cacheDir: dir, fetchImpl, ytDlp: async () => { yt += 1; } }),
    (e) => /blocking this panel/.test(e.userMessage) && /Send the audio file/.test(e.userMessage));
  assert.equal(yt, 0);
});

test('Audius link: resolve redirect followed; non-downloadable refused, never ripped', async () => {
  let streams = 0;
  const make = (track) => async (url) => {
    const u = String(url);
    if (u.includes('/v1/resolve')) return res({ status: 302, headers: { location: '/v1/tracks/t1?app_name=ARIES' } });
    if (u.includes('/stream')) { streams += 1; return res({ headers: { 'content-type': 'audio/mpeg' } }); }
    if (u.includes('/v1/tracks/t1')) return res({ json: { data: track } });
    throw new Error(u);
  };
  const ok = await downloadSong('https://audius.co/middlechilddan/miss-you-free-download',
    { cacheDir: tmp(), fetchImpl: make(audiusTrack()) });
  assert.match(ok.source, /Audius/); assert.equal(streams, 1);
  await assert.rejects(downloadSong('https://audius.co/x/paid-track',
    { cacheDir: tmp(), fetchImpl: make(audiusTrack({ is_downloadable: false })) }),
  (e) => /not marked downloadable/.test(e.userMessage));
  assert.equal(streams, 1, 'non-downloadable stream never fetched');
});

test('a SoundCloud link you supplied goes to the existing yt-dlp path directly', async () => {
  let seen = null;
  const song = await downloadSong('https://soundcloud.com/artist/track', {
    cacheDir: tmp(),
    fetchImpl: async () => { throw new Error('no fetch'); },
    ytDlp: async (q) => { seen = q; return { buffer: AUDIO, ext: 'mp3', mimetype: 'audio/mpeg', title: 'Track', artist: 'Artist', duration: 200, thumbnail: '' }; },
  });
  assert.equal(seen, 'https://soundcloud.com/artist/track');
  assert.equal(song.title, 'Track'); assert.match(song.source, /your link/);
});

test('.stop during YouTube stops everything — no fallback runs', async () => {
  const ctl = new AbortController();
  let fetches = 0;
  const p = downloadSong('miss you middle child', {
    cacheDir: tmp(), signal: ctl.signal,
    fetchImpl: async () => { fetches += 1; return res({ json: { data: [] } }); },
    ytDlp: async (_q, { signal }) => new Promise((_, reject) => signal.addEventListener('abort',
      () => reject(Object.assign(new Error('stopped'), { stopped: true })), { once: true })),
  });
  setTimeout(() => ctl.abort(), 20);
  await assert.rejects(p, (e) => e.stopped === true);
  assert.equal(fetches, 0);
});

test('relevance is strict', () => {
  assert.ok(I.relevanceScore('faded alan walker', 'Faded (Alan Walker remix)', 'DJ X') !== null);
  assert.equal(I.relevanceScore('faded alan walker', 'Faded', 'DJ X'), null, 'missing words');
  assert.equal(I.relevanceScore('faded alan walker', 'Spectre', 'Alan Walker Faded'), null, 'title must hit');
  assert.ok(I.relevanceScore('miss you middle child official audio', 'miss you [free download]', 'middle child') !== null);
  assert.equal(I.parseLength('3:32'), 212); assert.equal(I.parseLength('212.4'), 212);
  assert.equal(I.isBotBlock(new Error("Sign in to confirm you're not a bot")), true);
  assert.equal(I.isBotBlock(new Error('Video unavailable')), false);
});

test('.play shows the source; plain failure, no raw text', async () => {
  const play = require('../plugins/commands/download/play');
  const mk = () => {
    const sent = []; const replies = [];
    return { sent, replies, ctx: {
      command: 'play', text: 'miss you middle child', chatId: '1@s.whatsapp.net',
      msg: { key: { id: 'm' } }, config: { MAX_DOWNLOAD_MB: 50 },
      sock: { sendMessage: async (j, c, o) => { sent.push({ j, c, o }); return { key: { id: 's' } }; } },
      reply: async (t) => replies.push(String(t)),
    } };
  };
  try {
    play._internals._setDownloaderForTests(async () => ({
      buffer: AUDIO, ext: 'mp3', mimetype: 'audio/mpeg', title: 'miss you', artist: 'middle child',
      duration: 179, thumbnail: '', source: 'Audius (artist marked it downloadable)', cached: true,
    }));
    const a = mk(); await play.execute(a.ctx);
    assert.match(a.sent[0].c.caption, /Source: Audius .*\(from cache\)/);
    play._internals._setDownloaderForTests(async () => {
      throw Object.assign(new Error('x'), { userMessage: "YouTube is blocking this panel (bot check) — tried Audius downloadable and Internet Archive licensed; no matching legal copy. Mainstream songs often aren't there. Send the audio file and reply .circlepost, or send a direct audio/SoundCloud/Audius link." });
    });
    const b = mk(); await play.execute(b.ctx);
    assert.equal(b.sent.length, 0);
    assert.match(b.replies.join('\n'), /blocking this panel/);
    assert.match(b.replies.join('\n'), /Send the audio file/);
    assert.doesNotMatch(b.replies.join('\n'), /cookie/i);
  } finally { play._internals._setDownloaderForTests(null); }
});

test('.circlesong notes the source; reply-to-audio .circlepost still the logo video', async () => {
  const circle = require('../plugins/commands/circle');
  const C = circle._internals;
  const sent = []; const replies = [];
  const store = { innerCircle: { name: C.DEFAULT_NAME, members: ['254711111111'] } };
  const run = async (command, text = '', extra = {}) => {
    await circle.execute({
      sock: { user: { id: '254700000001:5@s.whatsapp.net' },
        sendMessage: async (jid, content, options) => { sent.push({ jid, content, options }); return { key: { id: `C${sent.length}` } }; } },
      command, chatId: '254700000001@s.whatsapp.net', args: text ? text.split(/\s+/) : [], text,
      config: {}, logger: { error: () => {} }, quoted: extra.quoted || null, msg: {},
      db: { getValue: (k, f) => (k in store ? store[k] : f), setValue: (k, v) => { store[k] = v; } },
      reply: async (t) => replies.push(String(t)),
    });
    return replies[replies.length - 1];
  };
  C._setVideoMakerForTests(async () => Buffer.alloc(50000, 9));
  C._setSongDownloaderForTests(async () => ({
    buffer: AUDIO, ext: 'mp3', mimetype: 'audio/mpeg', title: 'miss you', artist: 'middle child',
    duration: 179, source: 'Audius (artist marked it downloadable)', cached: false,
  }));
  C._setMediaDownloaderForTests(async () => Buffer.alloc(40000, 7));
  try {
    const r = await run('circlesong', 'miss you middle child');
    assert.ok(sent[0].content.video);
    assert.match(r, /Source: Audius/);
    // The always-works route, unchanged: reply to a song file.
    const r2 = await run('circlepost', 'my faded', { quoted: { message: { audioMessage: { mimetype: 'audio/mpeg', seconds: 212 } } } });
    assert.ok(sent[1].content.video, 'your file -> ALMEER logo video');
    assert.match(sent[1].content.caption, /my faded/);
    assert.deepEqual(sent[1].options.statusJidList,
      ['254700000001@s.whatsapp.net', '254711111111@s.whatsapp.net']);
    assert.match(r2, /purple ring/);
    assert.match(await run('circlehelp'), /always-works route: send the song file/);
  } finally {
    C._setVideoMakerForTests(null); C._setSongDownloaderForTests(null); C._setMediaDownloaderForTests(null);
  }
});
