'use strict';
/** tests/call-assistant.test.js — ARIES MD 1.0.15 CALLS.
 *  No socket, no network, no real key: a fake baileys-voip module and fake
 *  Groq/TTS hooks run the whole voicemail and AI-receptionist flow, and the
 *  key store points at a temp directory. What these tests CANNOT prove is
 *  a real WhatsApp call over UDP — that is the live test in CALL-TEST-GUIDE. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');

const PRIVATE = fs.mkdtempSync(path.join(os.tmpdir(), 'aries-calls-'));
process.env.ARIES_PRIVATE_DIR = PRIVATE;
delete process.env.GROQ_API_KEY;

const calls = require('../lib/callAssistant');
const plugin = require('../plugins/lab/calls');
const I = calls._internals;

const ME = '254700000001@s.whatsapp.net';
const CALLER = '254700000002';
const FAKE_KEY = 'gsk_TESTKEYTESTKEYTESTKEY1234wxyz';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeDb() {
  const toggles = {}; const values = {};
  return {
    getToggle: (k, f) => (toggles[k] === undefined ? f : toggles[k]),
    setToggle: (k, v) => { toggles[k] = !!v; return toggles[k]; },
    getValue: (k, f) => (values[k] === undefined ? f : values[k]),
    setValue: (k, v) => { values[k] = v; return v; },
    get: (k, f) => f,
  };
}

function makeCtx(command, opts) {
  opts = opts || {};
  const sent = []; const replies = [];
  const sock = {
    user: { id: '254700000001:5@s.whatsapp.net' },
    sendMessage: async (jid, content, options) => {
      sent.push({ jid, content, options });
      return { key: { id: `C${sent.length}`, remoteJid: jid } };
    },
  };
  return {
    ctx: {
      sock, command, chatId: opts.chatId || ME, isGroup: !!opts.isGroup,
      args: opts.args || [], text: (opts.args || []).join(' '),
      sender: ME, fromMe: true, config: { OWNER_NUMBER: '254700000001' },
      db: opts.db || makeDb(), prefix: '.',
      msg: { key: { id: 'CMD1', remoteJid: opts.chatId || ME, fromMe: true } },
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      reply: async (text, o) => { replies.push({ text: String(text), opts: o }); },
    },
    sent, replies,
  };
}
const run = async (command, opts) => { const h = makeCtx(command, opts); await plugin.execute(h.ctx); return h; };
const lastReply = (h) => h.replies[h.replies.length - 1].text;

function loudChunk() {
  const b = Buffer.alloc(640); // 20ms of 16kHz s16le
  for (let i = 0; i < 320; i += 1) b.writeInt16LE(i % 2 ? 9000 : -9000, i * 2);
  return b;
}

/** A fake baileys-voip: real event shapes, instant playback, scripted audio. */
function makeFakeVoip(opts) {
  opts = opts || {};
  const state = { plays: [], managers: [], call: null, videoPlays: [], acceptOptions: null };
  class FakePlayer extends EventEmitter {
    play(resource) {
      const chunks = [];
      resource.stream.on('data', (c) => chunks.push(c));
      resource.stream.on('end', () => {
        state.plays.push({ bytes: Buffer.concat(chunks).length, inputType: resource.opts.inputType });
        this.emit('idle');
        if (opts.onPlay) opts.onPlay(state.plays.length, state.call);
      });
    }
    stop() { return true; }
  }
  const voip = {
    CallStatus: { Active: 'active', Ended: 'ended' },
    AudioPlayerStatus: { Idle: 'idle' },
    StreamType: { Raw: 'raw' },
    createAudioPlayer: () => new FakePlayer(),
    createAudioResource: (stream, o) => ({ stream, opts: o }),
    VideoStreamType: { H264: 'h264', Raw: 'raw', Arbitrary: 'arbitrary' },
    createVideoPlayer: () => {
      const vp = new EventEmitter();
      vp.isVideoPlayer = true; vp.stopped = false;
      vp.play = (resource) => { state.videoPlays.push(resource); };
      vp.stop = () => { vp.stopped = true; return true; };
      return vp;
    },
    createVideoResource: (stream, o) => ({ stream, opts: o }),
    entersState: async (call) => {
      if (opts.neverActive) throw new Error('timed out waiting for active');
      return call;
    },
    createCallManager: () => {
      const m = new EventEmitter();
      m.destroyed = false;
      m.destroy = async () => { m.destroyed = true; };
      state.managers.push(m);
      return m;
    },
  };
  function makeCall() {
    const call = new EventEmitter();
    call.stream = new Readable({ read() {} });
    call.receiver = { subscribe: () => call.stream, speaking: new EventEmitter() };
    call.subscribe = (p) => {
      if (p.isVideoPlayer) call.videoPlayer = p; else call.player = p;
      return { player: p, unsubscribe() {} };
    };
    call.acceptVideo = async () => { call.videoAccepted = true; };
    call.hungUp = false;
    call.hangup = async () => { call.hungUp = true; call.emit('ended'); };
    call.burst = (delayMs, lengthMs) => {
      setTimeout(() => {
        const until = Date.now() + (lengthMs || 300);
        const timer = setInterval(() => {
          if (Date.now() >= until) { clearInterval(timer); return; }
          call.stream.push(loudChunk());
        }, 20);
      }, delayMs || 30);
    };
    state.call = call;
    return call;
  }
  function makeOffer(o) {
    o = o || {};
    return {
      id: 'CALL1', from: o.from || `${CALLER}:3@s.whatsapp.net`,
      caller: o.caller || `${CALLER}@s.whatsapp.net`, callerPn: o.callerPn,
      name: o.name || 'Tester', isVideo: !!o.isVideo, isGroup: !!o.isGroup,
      rejected: false, accepted: false,
      async accept(o2) { this.accepted = true; state.acceptOptions = o2 || {}; return makeCall(); },
      async reject() { this.rejected = true; },
    };
  }
  return { voip, state, makeOffer };
}

const FAST = {
  activeMs: 2000, voicemailMaxMs: 6000, voicemailSilenceMs: 220, voicemailWaitMs: 2500,
  utteranceMaxMs: 6000, utteranceSilenceMs: 220, utteranceWaitMs: 2500,
  pollMs: 10, playbackSlackMs: 3000, maxCallMs: 30000, answerDelayMs: 0,
};

function callDeps(fake, db, extra) {
  const sent = [];
  const sock = {
    user: { id: '254700000001:5@s.whatsapp.net' },
    sendMessage: async (jid, content) => { sent.push({ jid, content }); return { key: { id: 'X' } }; },
    ...((extra && extra.sock) || {}),
  };
  return {
    sent,
    deps: {
      sock, db, voip: fake.voip, config: { OWNER_NUMBER: '254700000001' },
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      timings: FAST,
    },
  };
}

function resetHooks() {
  I.hooks.voip = undefined; I.hooks.transcribe = null; I.hooks.chat = null;
  I.hooks.tts = null; I.hooks.fetch = null;
  I.hooks.validateKey = async (k) => (String(k).startsWith('gsk_')
    ? { ok: true, status: 'validated', checkedAt: new Date().toISOString(), message: 'Groq accepted this key.' }
    : { ok: false, status: 'wrong-service', checkedAt: new Date().toISOString(), message: 'Groq keys start with gsk_.' });
  delete process.env.GROQ_API_KEY;
  calls.removeSavedKey();
  I.resetDiag();
}

/* ------------------------------------------------------------- unit bits */

test('WAV header is a real 16kHz mono s16le RIFF', () => {
  const pcm = Buffer.alloc(32000); // exactly 1s
  const wav = I.pcmToWav(pcm);
  assert.equal(wav.length, 32044);
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString(), 'WAVE');
  assert.equal(wav.readUInt32LE(4), 36 + 32000);
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 32000);
  assert.equal(I.pcmSeconds(pcm), 1);
});

test('TTS chunking stays under the limit and keeps every word', () => {
  const text = `${'ALMEER will call you back as soon as he is free. '.repeat(12)}Asante sana.`;
  const pieces = I.chunkText(text, 180);
  assert.ok(pieces.length > 2);
  assert.ok(pieces.every((p) => p.length <= 180), pieces.map((p) => p.length).join(','));
  assert.equal(pieces.join(' ').replace(/\s+/g, ' '), text.replace(/\s+/g, ' ').trim());
  assert.deepEqual(I.chunkText('   '), []);
  const long = I.chunkText('x'.repeat(500), 180);
  assert.ok(long.every((p) => p.length <= 180));
  assert.equal(I.cleanForSpeech('*Hello* [END] https://x.y/z'), 'Hello');
});

test('resample 24k -> 16k, clamp, RMS, Swahili sniff, key scrub', () => {
  const src = new Float32Array(24000).fill(0.5);
  const pcm = I.floatToPcm16(src, 24000, 16000);
  assert.equal(pcm.length, 16000 * 2);
  assert.ok(Math.abs(pcm.readInt16LE(100) - 16384) <= 2);
  assert.equal(I.floatToPcm16(new Float32Array([5, -5]), 16000, 16000).readInt16LE(0), 32767);
  assert.equal(I.rmsLevel(Buffer.alloc(640)), 0);
  assert.ok(I.rmsLevel(loudChunk()) > 0.2);
  assert.equal(I.detectSwahili('Habari yako, nataka kuongea na ALMEER tafadhali'), true);
  assert.equal(I.detectSwahili('Hello, is ALMEER there please?'), false);
  assert.ok(!I.scrub(`bad key ${FAKE_KEY} here`, FAKE_KEY).includes('TESTKEY'));
  assert.ok(!I.scrub('gsk_SOMEOTHERSECRETVALUE123').includes('SOMEOTHER'));
});

test('voice clips are real even-length 16kHz PCM', () => {
  const dir = path.join(__dirname, '..', 'assets', 'calls');
  for (const name of ['greeting.pcm', 'greeting-ai.pcm', 'filler.pcm', 'goodbye.pcm', 'tone.pcm']) {
    const b = fs.readFileSync(path.join(dir, name));
    assert.equal(b.length % 2, 0, name);
    assert.ok(b.length > 16000, `${name} is ${b.length} bytes`);
    assert.ok(I.rmsLevel(b.subarray(0, 32000)) > 0.001 || I.rmsLevel(b) > 0.01, `${name} is not silence`);
  }
});

test('numbers: country code required, local 07 refused', () => {
  assert.equal(calls.normaliseNumber('+254 700-000-002'), CALLER);
  assert.equal(calls.normaliseNumber('00254700000002'), CALLER);
  assert.equal(calls.normaliseNumber('0700000002'), null);
  assert.equal(calls.normaliseNumber('hello'), null);
  assert.equal(calls.normaliseNumber('123'), null);
});

/* ---------------------------------------------------------------- addkey */

test('.addkey in a DM deletes the message first, saves masked, never quotes or echoes', async () => {
  resetHooks();
  const h = await run('addkey', { args: [FAKE_KEY] });
  assert.deepEqual(h.sent[0].content, { delete: h.ctx.msg.key }, 'delete is the FIRST send');
  assert.equal(h.replies.length, 0, 'never ctx.reply — a quote would carry the key');
  assert.ok(h.sent.every((s) => !s.options || !s.options.quoted));
  const text = h.sent.map((s) => (s.content && s.content.text) || '').join('\n');
  assert.match(text, /Key saved ••••wxyz/);
  assert.ok(!text.includes(FAKE_KEY) && !text.includes('TESTKEY'));
  assert.equal(calls.getKeyInfo().source, 'saved');
  const mode = fs.statSync(I.keyFile()).mode & 0o777;
  assert.equal(mode, 0o600);
  const status = await run('addkey', { args: ['status'] });
  assert.match(status.sent[0].content.text, /••••wxyz/);
  assert.ok(!status.sent[0].content.text.includes('TESTKEY'));
  resetHooks();
});

test('.addkey refuses groups (and deletes), rejects junk, env wins, remove works', async () => {
  resetHooks();
  const g = await run('addkey', { args: [FAKE_KEY], chatId: '123@g.us', isGroup: true });
  assert.deepEqual(g.sent[0].content, { delete: g.ctx.msg.key });
  assert.match(g.sent[1].content.text, /never in a group/);
  assert.equal(calls.getKeyInfo(), null, 'a group key is never saved');

  const junk = await run('addkey', { args: ['short'] });
  assert.match(junk.sent.map((s) => s.content.text || '').join(' '), /does not look like/);
  assert.equal(calls.getKeyInfo(), null);

  await run('addkey', { args: [FAKE_KEY] });
  process.env.GROQ_API_KEY = 'gsk_ENVKEYENVKEYENVKEY9999env1';
  assert.equal(calls.getKeyInfo().source, 'env');
  const removed = await run('addkey', { args: ['remove'] });
  assert.match(removed.sent[0].content.text, /environment variable/);
  delete process.env.GROQ_API_KEY;
  assert.equal(calls.getKeyInfo(), null);
  resetHooks();
});

/* ------------------------------------------------------ controls + loader */

test('allowlist and toggle commands, off by default', async () => {
  resetHooks();
  const db = makeDb();
  assert.equal(calls.isEnabled(db), false);
  let h = await run('callallow', { db, args: ['0700000002'] });
  assert.match(lastReply(h), /country code/);
  assert.deepEqual(calls.getAllowlist(db), []);
  h = await run('callallow', { db, args: [`+${CALLER}`] });
  assert.match(lastReply(h), /added/);
  assert.match(lastReply(h), /still OFF/);
  h = await run('callassistant', { db, args: ['on'] });
  assert.match(lastReply(h), /ON/);
  assert.match(lastReply(h), /never rejected/);
  assert.equal(calls.isEnabled(db), true);
  h = await run('callallow', { db, args: ['list'] });
  assert.match(lastReply(h), new RegExp(CALLER));
  h = await run('callallow', { db, args: ['remove', CALLER] });
  assert.deepEqual(calls.getAllowlist(db), []);
  h = await run('callassistant', { db, args: ['off'] });
  assert.equal(calls.isEnabled(db), false);
  assert.ok(h.replies.every((r) => r.opts && r.opts.plain === true));
});

test('loader registers the 4 call commands owner-only in Lab', () => {
  const loader = require('../lib/pluginLoader');
  loader.load();
  for (const c of ['addkey', 'callassistant', 'callallow', 'calldiag']) {
    const entry = loader.getCommand(c);
    assert.ok(entry, `.${c} registered`);
    assert.equal(entry.ownerOnly, true, `.${c} owner only`);
    assert.equal(entry.category, 'lab');
  }
});

test('.calldiag tells the truth, masks the key, names the UDP limit', async () => {
  resetHooks();
  calls.saveKey(FAKE_KEY);
  const db = makeDb();
  calls.addAllowed(db, CALLER);
  const h = await run('calldiag', { db });
  const text = lastReply(h);
  assert.match(text, /call diagnostics/);
  assert.match(text, /baileys-voip/);
  assert.match(text, /node-datachannel/);
  assert.match(text, /••••wxyz/);
  assert.ok(!text.includes('TESTKEY'));
  assert.match(text, /UDP/);
  assert.match(text, /Allowlist: 1/);
  resetHooks();
});

/* ----------------------------------------------------------- who is rung */

test('caller resolution: PN, callerPn, LID mapping, never LID digits', async () => {
  assert.equal(await I.resolveCallerDigits({ caller: `${CALLER}@s.whatsapp.net` }, {}), CALLER);
  assert.equal(await I.resolveCallerDigits(
    { caller: '999888777@lid', callerPn: `${CALLER}@s.whatsapp.net` }, {}), CALLER);
  assert.equal(await I.resolveCallerDigits({ caller: '999888777@lid', from: '999888777:2@lid' }, {}), null);
  const sock = { signalRepository: { lidMapping: { getPNForLID: async () => `${CALLER}@s.whatsapp.net` } } };
  assert.equal(await I.resolveCallerDigits({ caller: '999888777@lid' }, sock), CALLER);
});

test('off / not allowlisted / group / unresolved: left ringing, NEVER rejected', async () => {
  resetHooks();
  const fake = makeFakeVoip();
  const db = makeDb();
  const { deps } = callDeps(fake, db);

  let offer = fake.makeOffer();
  assert.equal(await I.handleIncoming(offer, deps), 'assistant-off');
  assert.equal(offer.accepted, false); assert.equal(offer.rejected, false);

  calls.setEnabled(db, true);
  offer = fake.makeOffer();
  assert.equal(await I.handleIncoming(offer, deps), 'not-on-allowlist');
  assert.equal(offer.rejected, false);

  calls.addAllowed(db, CALLER);
  offer = fake.makeOffer({ isGroup: true });
  assert.equal(await I.handleIncoming(offer, deps), 'group-call');
  offer = fake.makeOffer({ caller: '999888777@lid', from: '999888777:2@lid' });
  assert.equal(await I.handleIncoming(offer, deps), 'caller-number-unresolved');
  assert.equal(offer.accepted, false); assert.equal(offer.rejected, false);
  assert.equal(I.diag.callsAnswered, 0);
  resetHooks();
});

/* ------------------------------------------------------------- call flow */

test('voicemail end to end: greeting, tone, record, goodbye, WAV to the owner', async () => {
  resetHooks();
  const fake = makeFakeVoip({ onPlay: (n, call) => { if (n === 2) call.burst(30, 400); } });
  const db = makeDb();
  calls.setEnabled(db, true); calls.addAllowed(db, CALLER);
  const { deps, sent } = callDeps(fake, db);
  const offer = fake.makeOffer();
  assert.equal(await I.handleIncoming(offer, deps), 'answered');
  assert.equal(offer.rejected, false);
  assert.equal(fake.state.plays.length, 3, 'greeting + tone + goodbye');
  assert.ok(fake.state.plays.every((p) => p.inputType === 'raw' && p.bytes > 0));
  assert.equal(fake.state.call.hungUp, true);
  assert.match(sent[0].content.text, /ALMEER voicemail/);
  assert.match(sent[0].content.text, new RegExp(`\\+${CALLER}`));
  assert.equal(sent[0].jid, ME);
  assert.equal(sent[1].content.mimetype, 'audio/wav');
  assert.equal(sent[1].content.ptt, false);
  assert.equal(sent[1].content.audio.subarray(0, 4).toString(), 'RIFF');
  assert.ok(sent[1].content.audio.length > 4000);
  assert.equal(I.diag.lastCall.result, 'voicemail with audio');
  resetHooks();
});

test('silent call with no frames says UDP, sends no fake audio', async () => {
  resetHooks();
  const fake = makeFakeVoip();
  const db = makeDb();
  calls.setEnabled(db, true); calls.addAllowed(db, CALLER);
  const { deps, sent } = callDeps(fake, db);
  deps.timings = { ...FAST, voicemailWaitMs: 300 };
  assert.equal(await I.handleIncoming(fake.makeOffer(), deps), 'answered');
  assert.equal(sent.length, 1);
  assert.match(sent[0].content.text, /NO audio frames/);
  assert.match(sent[0].content.text, /UDP/);
  resetHooks();
});

test('media that never goes active: hang up, honest UDP report', async () => {
  resetHooks();
  const fake = makeFakeVoip({ neverActive: true });
  const db = makeDb();
  calls.setEnabled(db, true); calls.addAllowed(db, CALLER);
  const { deps, sent } = callDeps(fake, db);
  assert.equal(await I.handleIncoming(fake.makeOffer(), deps), 'answered');
  assert.match(sent[0].content.text, /media never connected/);
  assert.match(sent[0].content.text, /UDP/);
  assert.equal(fake.state.plays.length, 0);
  resetHooks();
});

test('AI receptionist: two turns, filler, [END] never spoken, transcript + summary', async () => {
  resetHooks();
  calls.saveKey(FAKE_KEY);
  const spoken = [];
  const heard = ['Hello, this is Brian. Is ALMEER there?', 'Tell him the meeting moved to Friday. Goodbye.'];
  I.hooks.transcribe = async () => heard.shift() || '';
  let answers = 0;
  I.hooks.chat = async (messages) => {
    if (/Summarise/.test(messages[0].content)) return 'Brian called. The meeting moved to Friday.';
    answers += 1;
    assert.match(messages[0].content, /never claim to be him/);
    return answers === 1
      ? 'Hello Brian, ALMEER is not around right now. What message shall I give him?'
      : 'Done, I will tell ALMEER the meeting moved to Friday. Goodbye. [END]';
  };
  I.hooks.tts = async (text, lang) => { spoken.push({ text, lang }); return Buffer.alloc(16000); };
  const fake = makeFakeVoip({
    onPlay: (n, call) => { if (n === 1 || n === 3) call.burst(30, 350); },
  });
  const db = makeDb();
  calls.setEnabled(db, true); calls.addAllowed(db, CALLER);
  const { deps, sent } = callDeps(fake, db);
  assert.equal(await I.handleIncoming(fake.makeOffer(), deps), 'answered');
  // greeting-ai, filler, reply 1, filler, reply 2 — no extra goodbye clip
  assert.equal(fake.state.plays.length, 5);
  assert.equal(spoken.length, 2);
  assert.ok(spoken.every((s) => !/\[END\]/.test(s.text)));
  const text = sent.map((s) => s.content.text || '').join('\n');
  assert.match(text, /ALMEER AI call/);
  assert.match(text, /Brian called\. The meeting moved to Friday\./);
  assert.match(text, /Caller: Hello, this is Brian/);
  assert.match(text, /ALMEER AI: Done, I will tell ALMEER/);
  assert.ok(!text.includes('TESTKEY'));
  assert.equal(I.diag.lastCall.result, 'AI call with transcript');
  resetHooks();
});

test('AI pipeline breaks: falls back to a real voicemail, owner told why', async () => {
  resetHooks();
  calls.saveKey(FAKE_KEY);
  I.hooks.transcribe = async () => { throw new Error('Groq transcription HTTP 500'); };
  const fake = makeFakeVoip({
    onPlay: (n, call) => { if (n === 1 || n === 4) call.burst(30, 350); },
  });
  const db = makeDb();
  calls.setEnabled(db, true); calls.addAllowed(db, CALLER);
  const { deps, sent } = callDeps(fake, db);
  assert.equal(await I.handleIncoming(fake.makeOffer(), deps), 'answered');
  assert.match(sent[0].content.text, /could not run/);
  assert.match(sent[0].content.text, /HTTP 500/);
  assert.equal(sent[1].content.mimetype, 'audio/wav');
  resetHooks();
});

test('attach fails soft without the optional package, and disposes the old manager', async () => {
  resetHooks();
  I.hooks.voip = null;
  assert.equal(await calls.attach({}, { db: makeDb(), logger: { warn: () => {} } }), null);
  assert.equal(I.diag.attached, false);

  const fake = makeFakeVoip();
  I.hooks.voip = fake.voip;
  const db = makeDb();
  const first = await calls.attach({ user: {} }, { db, logger: { warn: () => {} }, isCurrent: () => true });
  assert.ok(first);
  assert.equal(I.diag.attached, true);
  await calls.attach({ user: {} }, { db, logger: { warn: () => {} }, isCurrent: () => true });
  assert.equal(fake.state.managers[0].destroyed, true, 'reconnect disposes the old manager');
  await calls.dispose();
  resetHooks();
});

test('debug events are types only — payload secrets can never land in diag', () => {
  resetHooks();
  I.recordEvent('relayAllocated');
  I.recordEvent('mediaConnected');
  const t = I.recordEvent('x'.repeat(500));
  assert.ok(t.length <= 60);
  assert.deepEqual(I.diag.events.map((e) => e.type).slice(0, 2), ['relayAllocated', 'mediaConnected']);
  assert.ok(I.diag.events.every((e) => Object.keys(e).sort().join(',') === 'at,type'));
  resetHooks();
});

test('optional deps are pinned, Baileys stays exactly 7.2.0, zero git', () => {
  const pkg = require('../package.json');
  const lock = require('../package-lock.json');
  assert.equal(pkg.version, '1.0.18'); // CALLS: Groq model discovery, honest audio counters
  assert.equal(pkg.dependencies['@whiskeysockets/baileys'], '7.2.0');
  assert.deepEqual(pkg.optionalDependencies, {
    baileys: 'npm:@whiskeysockets/baileys@7.2.0',
    'baileys-voip': '0.1.2',
    'mpg123-decoder': '1.0.3',
    'node-datachannel': '0.33.7',
  });
  assert.equal(lock.packages['node_modules/@whiskeysockets/baileys'].version, '7.2.0');
  assert.equal(lock.packages['node_modules/baileys'].version, '7.2.0');
  assert.equal(lock.packages['node_modules/baileys'].optional, true);
  assert.equal(lock.packages['node_modules/node-datachannel'].optional, true);
  assert.ok(Object.values(lock.packages).every((p) => !/git\+|github:/.test(p.resolved || '')));
  const ignore = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
  assert.match(ignore, /data\/private\//);
});

test('a second call while one is running is left ringing', async () => {
  resetHooks();
  const fake = makeFakeVoip({ onPlay: (n, call) => { if (n === 2) call.burst(30, 500); } });
  const db = makeDb();
  calls.setEnabled(db, true); calls.addAllowed(db, CALLER);
  const { deps } = callDeps(fake, db);
  const first = I.handleIncoming(fake.makeOffer(), deps);
  await sleep(60);
  const second = fake.makeOffer();
  assert.equal(await I.handleIncoming(second, deps), 'already-on-a-call');
  assert.equal(second.rejected, false);
  assert.equal(await first, 'answered');
  resetHooks();
});

/* ------------------------------------------------- 1.0.17: key, video, delay */

test('.addkey validates first: Grok/xAI and refused keys are never saved', async () => {
  resetHooks();
  I.hooks.validateKey = null; // the real validator, fake network below
  let fetched = 0;
  I.hooks.fetch = async () => { fetched += 1; return { status: 401, ok: false, text: async () => '{"error":{"message":"Invalid API Key"}}' }; };

  let h = await run('addkey', { args: ['xai-TESTGROKKEYTESTGROKKEY123456'] });
  let text = h.sent.map((x) => x.content.text || '').join('\n');
  assert.match(text, /not a working Groq key/);
  assert.match(text, /xAI \/ Grok key, not Groq/);
  assert.match(text, /gsk_/);
  assert.equal(fetched, 0, 'another service key is never sent to Groq');
  assert.equal(calls.getKeyInfo(), null);

  h = await run('addkey', { args: [FAKE_KEY] });
  text = h.sent.map((x) => x.content.text || '').join('\n');
  assert.match(text, /Groq refused this key \(HTTP 401/);
  assert.equal(calls.getKeyInfo(), null, 'a 401 key is not saved as good');
  assert.ok(!text.includes('TESTKEY'));

  I.resetDiag();
  I.hooks.fetch = async (url, opts) => {
    assert.match(url, /api\.groq\.com\/openai\/v1\/models/);
    assert.equal(opts.headers.Authorization, `Bearer ${FAKE_KEY}`);
    return { status: 200, ok: true, text: async () => JSON.stringify({ data: [{ id: 'whisper-large-v3-turbo' }, { id: 'openai/gpt-oss-20b' }] }) };
  };
  h = await run('addkey', { args: [FAKE_KEY] });
  assert.match(h.sent.map((x) => x.content.text || '').join('\n'), /validated, Groq accepted/);
  assert.equal(calls.getKeyInfo().validated, true);
  resetHooks();
});

test('a known-bad saved key gives clean voicemail, owner told how to fix it', async () => {
  resetHooks();
  calls.saveKey('xai-OLDWRONGKEYOLDWRONGKEY123456');
  const fake = makeFakeVoip({ onPlay: (n, call) => { if (n === 2) call.burst(30, 350); } });
  const db = makeDb();
  calls.setEnabled(db, true); calls.addAllowed(db, CALLER);
  const { deps, sent } = callDeps(fake, db);
  assert.equal(await I.handleIncoming(fake.makeOffer(), deps), 'answered');
  assert.match(sent[0].content.text, /not a working Groq key/);
  assert.match(sent[0].content.text, /\.addkey/);
  assert.equal(sent[1].content.mimetype, 'audio/wav');
  resetHooks();
});

test('video call: accepted with video, ALMEER logo track subscribed, no camera', async () => {
  resetHooks();
  const fake = makeFakeVoip({ onPlay: (n, call) => { if (n === 2) call.burst(30, 350); } });
  const db = makeDb();
  calls.setEnabled(db, true); calls.addAllowed(db, CALLER);
  const { deps, sent } = callDeps(fake, db);
  assert.equal(await I.handleIncoming(fake.makeOffer({ isVideo: true }), deps), 'answered');
  assert.deepEqual(fake.state.acceptOptions, { video: true, fps: 10 });
  assert.equal(fake.state.videoPlays.length, 1);
  assert.deepEqual(fake.state.videoPlays[0].opts, { width: 360, height: 640, fps: 10, inputType: 'h264' });
  fake.state.videoPlays[0].stream.destroy();
  assert.match(sent[0].content.text, /video call — ALMEER logo shown, no camera/);
  assert.equal(I.diag.lastCall.video, 'logo');
  resetHooks();
});

test('logo asset is a real looped H.264 stream', async () => {
  const file = path.join(__dirname, '..', 'assets', 'calls', 'almeer-logo.h264');
  const data = fs.readFileSync(file);
  assert.ok(data.length > 50000);
  assert.ok(data.includes(Buffer.from([0, 0, 0, 1])), 'Annex-B start codes');
  const stream = I.logoVideoStream();
  let bytes = 0;
  await new Promise((resolve) => {
    stream.on('data', (c) => { bytes += c.length; if (bytes > data.length * 2) { stream.destroy(); resolve(); } });
  });
  assert.ok(bytes > data.length * 2, 'stream loops past the end of the file');
});

test('answer delay: owner answering first wins, bot never steals the call', async () => {
  resetHooks();
  const fake = makeFakeVoip();
  const db = makeDb();
  calls.setEnabled(db, true); calls.addAllowed(db, CALLER);
  assert.equal(calls.getAnswerDelay(db), 3, 'default 3 seconds');
  const { deps } = callDeps(fake, db);
  deps.timings = { ...FAST, answerDelayMs: 400 };
  deps.manager = { ringing: new Map([['CALL1', {}]]) };

  const offer = fake.makeOffer();
  const pending = I.handleIncoming(offer, deps);
  setTimeout(() => I.noteStoppedRinging('CALL1', 'answered-elsewhere'), 80);
  assert.equal(await pending, 'answered-elsewhere');
  assert.equal(offer.accepted, false);
  assert.equal(offer.rejected, false);

  // Caller gives up / ringing map empties during the window: also hands off.
  const offer2 = fake.makeOffer();
  const pending2 = I.handleIncoming(offer2, deps);
  setTimeout(() => deps.manager.ringing.delete('CALL1'), 80);
  assert.equal(await pending2, 'stopped-ringing');
  assert.equal(offer2.accepted, false);
  resetHooks();
});

test('.callassistant delay sets 0-30s and refuses junk; diag shows it all', async () => {
  resetHooks();
  const db = makeDb();
  let h = await run('callassistant', { db, args: ['delay', '2'] });
  assert.match(lastReply(h), /2 seconds/);
  assert.equal(calls.getAnswerDelay(db), 2);
  h = await run('callassistant', { db, args: ['delay', '99'] });
  assert.match(lastReply(h), /between 0 and 30/);
  assert.equal(calls.getAnswerDelay(db), 2);
  h = await run('callassistant', { db, args: ['delay', '0'] });
  assert.match(lastReply(h), /instantly/);
  calls.saveKey(FAKE_KEY, { ok: true, checkedAt: new Date().toISOString() });
  h = await run('calldiag', { db });
  const text = lastReply(h);
  assert.match(text, /validated: ✅ yes/);
  assert.match(text, /Answer delay: 0s/);
  assert.match(text, /ALMEER logo/);
  assert.match(text, /Outgoing calls: never touched/);
  resetHooks();
});

/* ------------------------------------------- 1.0.18: model discovery */

// Groq as a free key sees it in Dec 2026: Llama 3.3/3.1 GONE (enterprise),
// production gpt-oss + Whisper, preview Qwen, plus guards/voices to exclude.
const GROQ_DEC_2026 = [
  'whisper-large-v3', 'openai/gpt-oss-safeguard-20b',
  'meta-llama/llama-prompt-guard-2-86m', 'canopylabs/orpheus-v1-english',
  'qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'allam-2-7b',
  'whisper-large-v3-turbo', 'openai/gpt-oss-20b',
];
const modelsResponse = (ids) => ({
  status: 200, ok: true,
  text: async () => JSON.stringify({ data: ids.map((id) => ({ id })) }),
});

test('discovery: llama absent, gpt-oss-20b chosen, guards/voices excluded', () => {
  const m = I.chooseModels(GROQ_DEC_2026);
  assert.equal(m.chat, 'openai/gpt-oss-20b');
  assert.equal(m.stt, 'whisper-large-v3-turbo');
  assert.deepEqual(m.chatFallbacks.slice(0, 2), ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);
  assert.ok(!JSON.stringify(m).match(/guard|orpheus|safeguard/));
  // Even if a list carries the enterprise Llamas, they never go first.
  const withLlama = I.chooseModels([...GROQ_DEC_2026, 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant']);
  assert.equal(withLlama.chat, 'openai/gpt-oss-20b');
  // A future unknown instruct model still ranks instead of crashing.
  assert.equal(I.chooseModels(['whisper-large-v3', 'newlab/new-9b-instruct']).chat, 'newlab/new-9b-instruct');
  assert.equal(I.chooseModels(['whisper-large-v3']).chat, null);
});

test('reasoning models get low effort and a budget that can still answer', () => {
  const b = I.chatRequestBody('openai/gpt-oss-20b', [{ role: 'user', content: 'hi' }], {});
  assert.equal(b.reasoning_effort, 'low');
  assert.ok(b.max_completion_tokens >= 800, '180 tokens would be eaten by reasoning');
  assert.equal(b.max_tokens, undefined);
  const plain = I.chatRequestBody('allam-2-7b', [], { maxTokens: 160 });
  assert.equal(plain.max_completion_tokens, 160);
  assert.equal(plain.reasoning_effort, undefined);
});

test('.addkey discovers and shows the models this key can use', async () => {
  resetHooks();
  I.hooks.validateKey = null;
  I.hooks.fetch = async (url) => {
    assert.match(url, /\/models$/);
    return modelsResponse(GROQ_DEC_2026);
  };
  const h = await run('addkey', { args: [FAKE_KEY] });
  const text = h.sent.map((x) => x.content.text || '').join('\n');
  assert.match(text, /chat openai\/gpt-oss-20b/);
  assert.match(text, /ears whisper-large-v3-turbo/);
  assert.equal(calls.getKeyInfo().models.chat, 'openai/gpt-oss-20b', 'choice cached with the key');
  const d = await calls.buildDiag(makeDb());
  assert.match(calls.formatDiag(d), /chat openai\/gpt-oss-20b · ears whisper-large-v3-turbo/);
  resetHooks();
});

test('chat 404 mid-call: re-lists, drops the dead model, answers with next', async () => {
  resetHooks();
  I.hooks.validateKey = null;
  const seen = [];
  let lists = 0;
  I.hooks.fetch = async (url, opts) => {
    if (/\/models$/.test(url)) { lists += 1; return modelsResponse(GROQ_DEC_2026); }
    const body = JSON.parse(opts.body);
    seen.push(body.model);
    if (body.model === 'openai/gpt-oss-20b') {
      return { status: 404, ok: false, text: async () => '{"error":{"message":"The model does not exist or you do not have access to it.","code":"model_not_found"}}' };
    }
    return { status: 200, ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: 'ALMEER is not around, I will take your message.' }, finish_reason: 'stop' }] }) };
  };
  const text = await I.chatGroq(FAKE_KEY, [{ role: 'user', content: 'hello' }], {});
  assert.match(text, /take your message/);
  assert.deepEqual(seen, ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']);
  assert.ok(lists >= 2, 're-listed after the 404');
  resetHooks();
});

test('transcription model discovered, 404 retries with the other Whisper', async () => {
  resetHooks();
  I.hooks.validateKey = null;
  const seen = [];
  I.hooks.fetch = async (url, opts) => {
    if (/\/models$/.test(url)) return modelsResponse(GROQ_DEC_2026);
    const model = opts.body.get('model');
    seen.push(model);
    if (model === 'whisper-large-v3-turbo') {
      return { status: 404, ok: false, text: async () => '{"error":{"code":"model_not_found"}}' };
    }
    return { status: 200, ok: true, text: async () => JSON.stringify({ text: 'habari yako' }) };
  };
  assert.equal(await I.transcribeGroq(FAKE_KEY, Buffer.alloc(32000)), 'habari yako');
  assert.deepEqual(seen, ['whisper-large-v3-turbo', 'whisper-large-v3']);
  resetHooks();
});

test('video call audio: receiver first, total frames, silent is not UDP', async () => {
  resetHooks();
  // Caller speaks during the greeting window, then goes quiet: frames
  // exist for the call even if the recording window is empty.
  const fake = makeFakeVoip({ onPlay: (n, call) => { if (n === 1) call.burst(5, 200); } });
  const db = makeDb();
  calls.setEnabled(db, true); calls.addAllowed(db, CALLER);
  const { deps, sent } = callDeps(fake, db);
  deps.timings = { ...FAST, voicemailWaitMs: 500 };
  assert.equal(await I.handleIncoming(fake.makeOffer({ isVideo: true }), deps), 'answered');
  assert.equal(I.diag.lastCall.receiverSubscribed, true);
  assert.ok(I.diag.lastCall.frames > 0, `total frames counted: ${I.diag.lastCall.frames}`);
  assert.equal(I.diag.lastCall.video, 'logo');
  assert.ok(!/blocking the call media|host is blocking/.test(sent[0].content.text),
    `never blame UDP when frames arrived: ${sent[0].content.text}`);
  // The verdicts themselves, exactly.
  assert.match(I.audioVerdict({ framesSeen: 120, loudFrames: 40, receiverSubscribed: true, isVideo: true }, { frames: 0 }),
    /audio path WORKS.*Not UDP/);
  assert.match(I.audioVerdict({ framesSeen: 0, loudFrames: 0, receiverSubscribed: true, isVideo: true }, { frames: 0 }),
    /NO audio frames in the whole video call/);
  resetHooks();
});
