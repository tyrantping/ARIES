'use strict';
/**
 * ARIES MD LAB — 1.0.14 tests + 1.0.22 Phase 1 (owner only, one plugin, category "lab").
 *
 * Live tests for WhatsApp features Baileys 7.2.0 can send but ARIES has
 * never proven on a phone. Nothing here is a finished feature and nothing
 * is faked:
 *   - Shapes that Baileys 7.2.0 really builds are sent for real
 *     (group status, status mention, image poll, event, voice-note
 *     waveform, colour/audio status, document cover, own member tag,
 *     carousel, copy button, album) and the reply says what was sent,
 *     where, what to screenshot, and the EXACT error if WhatsApp or
 *     Baileys refused.
 *   - The status poll is a labelled EXPERIMENT: Baileys only tags the
 *     association (STATUS_POLL), it does not implement the child shape
 *     WhatsApp's own app uses, so WhatsApp may ignore or drop it.
 *   - Status question / Add Yours are NOT sent at all. There is no known
 *     child shape to send, so those commands arm .labcapture and explain
 *     how to capture a real one first. A placeholder that pretends to
 *     post one would be a lie.
 *
 * Safe defaults: chat tests go to the chat you type them in (use your own
 * test chat/group). Status tests go to YOU ONLY unless you add one test
 * number, e.g. `.statustest color 2547XXXXXXXX` — the audience size is
 * always printed, and a whole group is never added behind your back.
 * All lab replies are plain text (never a Rich card). Owner gate is the
 * loader's ownerOnly, same as .statusdiag.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const labCapture = require('../../lib/labCapture');
const labResponses = require('../../lib/labResponses');
const statusDiary = require('../../lib/statusDiary');
const { resolveEffectiveOwnerJid } = require('../../auth/owner');

const ASSETS = path.join(__dirname, '..', '..', 'assets', 'lab');
const cache = {};
function asset(name) {
  if (!cache[name]) cache[name] = fs.readFileSync(path.join(ASSETS, name));
  return cache[name];
}
let sleep = (ms) => new Promise((r) => setTimeout(r, ms)); // let: tests shorten .livetest
const plain = (ctx, text) => ctx.reply(text, { plain: true });
const isGroupChat = (ctx) => !!ctx.isGroup || String(ctx.chatId || '').endsWith('@g.us');
const sentId = (m) => (m && m.key && m.key.id) || '(no id returned)';

function errorText(err) {
  if (!err) return 'unknown error';
  const bits = [err.message || String(err)];
  if (err.statusCode) bits.push(`statusCode ${err.statusCode}`);
  if (err.output && err.output.statusCode) bits.push(`status ${err.output.statusCode}`);
  if (err.code) bits.push(`code ${err.code}`);
  return bits.join(' · ');
}

function maskJid(jid) {
  const d = String(jid || '').split('@')[0].split(':')[0];
  return d.length > 6 ? `${d.slice(0, 4)}•••${d.slice(-3)}` : d;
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

/** A phone token like 2547XXXXXXXX / +2547XXXXXXXX -> JID, else null. */
function phoneJid(token) {
  if (!token || !/^\+?[\d-]+$/.test(String(token))) return null;
  const digits = String(token).replace(/[^0-9]/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return `${digits}@s.whatsapp.net`;
}

/**
 * Status audience: you, plus at most the one test number you named.
 * Never contacts, never a group. Returns { list, note } or null.
 */
function statusAudience(ctx, extraJid) {
  const me = ownerJid(ctx);
  const list = [];
  if (me) list.push(me);
  if (extraJid && !list.includes(extraJid)) list.push(extraJid);
  if (!list.length) return null;
  const note = extraJid && extraJid !== me
    ? `audience ${list.length} (you + ${maskJid(extraJid)})`
    : `audience ${list.length} (you only — nobody else can see this test; add a test number if you want a second phone to confirm it)`;
  return { list, note, me };
}

const NO_AUDIENCE = '❌ I could not work out your own number, so I sent nothing. '
  + 'That means no detected owner and no live socket identity — check .owner first.';

// 64 bars, 0–100: a designed ALMEER signature (twin peaks, cross, twin
// peaks), NOT an analysis of the tone. The audio itself is a real 3-second
// Ogg/Opus tone; only the bar heights are artwork.
const WAVEFORM = new Uint8Array([
  12, 22, 38, 58, 82, 100, 82, 58, 38, 22, 14, 14, 46, 46, 46, 46,
  14, 90, 90, 90, 90, 18, 18, 18, 100, 18, 18, 18, 90, 90, 90, 90,
  14, 46, 46, 46, 46, 14, 14, 22, 38, 58, 82, 100, 82, 58, 38, 22,
  12, 70, 20, 70, 20, 100, 20, 70, 20, 70, 12, 30, 55, 80, 55, 25,
]);
const TONE_SECONDS = 3; // assets/lab/lab-tone.ogg, measured 3.01s at build time

function baileysVersion() {
  try { return require('@whiskeysockets/baileys/package.json').version; } catch { return 'unknown (package.json not readable)'; }
}

const LAB_LIST = [
  ['.lab', 'this list + capture state'],
  ['.groupstatus <text>', 'group status (in a group; ".groupstatus image" for a picture)'],
  ['.mentionstatus [number]', 'status that mentions a person, or this group if no number'],
  ['.imagepoll', 'poll whose options are pictures'],
  ['.eventtest', 'event with place + video call link'],
  ['.waveart', 'voice note with designed waveform bars'],
  ['.statustest color|audio|poll|question|addyours [number]', 'status experiments'],
  ['.covertest', 'PDF with an ALMEER cover thumbnail'],
  ['.tagtest [text|clear]', 'your own member tag in a group'],
  ['.cardtest', 'swipeable carousel cards'],
  ['.copytest [text]', 'copy-button card'],
  ['.albumtest', '3 pictures as one album'],
  ['.labcapture on|off|show|clear', 'record the real shape of incoming special messages'],
  ['— 1.0.22 Phase 1 —', 'new tests below (PHASE1-TEST-GUIDE.md)'],
  ['.sheettest', 'tappable list sheet; tap a row and ARIES says what you picked'],
  ['.accounthealth', 'is WhatsApp restricting this number? raw answer + plain verdict'],
  ['.livetest', 'one message edited live every 3 seconds (scoreboard)'],
  ['.datepoll [s]', 'EXPERIMENT: poll options carrying real dates (s = seconds variant)'],
  ['.loctest', 'Send location button; share a pin and ARIES reads it back'],
  ['.addresstest', 'LONG SHOT: address form button (not in Baileys 7.2.0)'],
  ['.sharehistory <number>', 'in a group: share recorded group history to one member'],
  ['— 1.0.23 Phase 2 Status Empire —', 'PHASE2-TEST-GUIDE.md'],
  ['.closefriendstest <number> [custom]', 'EXPERIMENT: purple-ring inner-circle status, test number only'],
  ['.statuslinktest <number> [url]', 'EXPERIMENT: immersive status link card'],
  ['.statusviewers', 'own-status diary since boot (views/reactions/replies WhatsApp delivered)'],
  ['.statusdiary', 'same diary, summary'],
  ['.channelstats [channel jid/link code]', 'channel subscribers + views/reactions seen since boot'],
  ['.channelstatuscapture', 'capture-first: learn real channel-status shape'],
  ['.collage [number]', 'ALMEER collage status'],
];

/* ------------------------------ handlers ------------------------------ */

async function cmdLab(ctx) {
  const s = labCapture.status();
  await plain(ctx, [
    '🧪 *ARIES MD LAB — 1.0.26* (owner only) · new FULL tests: .fulllab',
    `Baileys: ${baileysVersion()} · capture: ${s.enabled ? 'ON' : 'off'} · seen ${s.seen} · kept ${s.kept} · stored ${s.stored}/${s.max}`,
    '',
    ...LAB_LIST.map(([c, d]) => `${c}\n   ${d}`),
    '',
    'Safe defaults: chat tests land in THIS chat, so use your own test chat/group. '
      + 'Status tests go to you only unless you add one test number. '
      + 'Order, screenshots and what each outcome means: LAB-TEST-GUIDE.md (1.0.14) and PHASE1-TEST-GUIDE.md (1.0.22) in the bot file.',
    '_Commands are rate limited (10 per 10 seconds) — pace the tests._',
  ].join('\n'));
}

async function cmdGroupStatus(ctx) {
  if (!isGroupChat(ctx)) {
    return plain(ctx, '❌ .groupstatus only works inside a group — a group status belongs to a group. '
      + 'Open your test group (just you and a second number is enough) and send it there. Nothing was sent.');
  }
  const args = ctx.args || [];
  const wantImage = String(args[0] || '').toLowerCase() === 'image';
  const text = (wantImage ? args.slice(1) : args).join(' ') || '✧ᴀʟᴍᴇᴇʀ✧ — ARIES MD lab group status';
  const content = wantImage ? { image: asset('almeer-status.jpg'), caption: text } : { text };
  const sent = await ctx.sock.sendMessage(ctx.chatId, content, { groupStatus: true });
  await plain(ctx, `🧪 Group status sent (${wantImage ? 'picture' : 'text'}: "${text}") to this group, id ${sentId(sent)}.\n`
    + '📸 Screenshot: the group\'s status ring / status tray on your phone, and the status opened. '
    + 'If it only appears as a normal group message, or nowhere, screenshot that too — that is the answer.');
}

async function cmdMentionStatus(ctx) {
  const target = phoneJid((ctx.args || [])[0]);
  let mention;
  let what;
  if (target) { mention = target; what = `person ${maskJid(target)}`; }
  else if (isGroupChat(ctx)) { mention = ctx.chatId; what = 'this group'; }
  else {
    return plain(ctx, '❌ Give me a number to mention (`.mentionstatus 2547XXXXXXXX`), or run it inside a group to mention that group. Nothing was sent.');
  }
  const aud = statusAudience(ctx, target);
  if (!aud) return plain(ctx, NO_AUDIENCE);
  const sent = await ctx.sock.sendMessage('status@broadcast',
    { image: asset('almeer-status.jpg'), caption: '✧ᴀʟᴍᴇᴇʀ✧ — lab status mention' },
    { statusJidList: aud.list, statusMentions: [mention] });
  await plain(ctx, `🧪 Status mention sent: mentioning ${what}, ${aud.note}, id ${sentId(sent)}.\n`
    + (target ? '' : '⚠️ Group members were NOT added to the audience (no spam), so WhatsApp may strip the mention or the group may never be notified — that is exactly what this test finds out.\n')
    + '📸 Screenshot: My Status opened (is the mention chip there?), and if you named a test number, that phone\'s mention notice.');
}

async function cmdImagePoll(ctx) {
  const options = [
    ['Violet', 'lab-a.png'], ['Teal', 'lab-b.png'], ['Ember', 'lab-c.png'],
  ].map(([value, file]) => ({ value, buf: asset(file) }));
  const poll = await ctx.sock.sendMessage(ctx.chatId, {
    poll: {
      name: '✧ᴀʟᴍᴇᴇʀ✧ — which colour?',
      values: options.map((o) => o.value),
      selectableCount: 1,
      contentType: 'IMAGE',
      optionImageHashes: options.map((o) => crypto.createHash('sha256').update(o.buf).digest()),
    },
  });
  if (!poll || !poll.key) throw new Error('Baileys returned no poll message to attach the pictures to');
  for (const o of options) {
    await sleep(250);
    await ctx.sock.sendMessage(ctx.chatId, {
      image: o.buf, caption: o.value,
      association: { type: 'MEDIA_POLL', parent: poll },
    });
  }
  await plain(ctx, `🧪 Image poll sent to this chat (3 options, poll id ${sentId(poll)}, pictures attached one by one).\n`
    + '📸 Screenshot: the poll as it renders — pictures inside the options is a pass; '
    + 'a plain text poll plus 3 loose pictures means WhatsApp ignored the link. Vote once and screenshot that too.');
}

async function cmdEvent(ctx) {
  const start = new Date(Date.now() + 24 * 3600 * 1000);
  start.setMinutes(0, 0, 0);
  const end = new Date(start.getTime() + 2 * 3600 * 1000);
  const sent = await ctx.sock.sendMessage(ctx.chatId, {
    event: {
      name: '✧ᴀʟᴍᴇᴇʀ✧ LAB event',
      description: 'ARIES MD 1.0.14 lab test — not a real event. Delete it after the screenshot.',
      startDate: start,
      endDate: end,
      location: {
        degreesLatitude: -1.286389, degreesLongitude: 36.817223,
        name: 'Nairobi', address: 'Nairobi, Kenya',
      },
      call: 'video',
      extraGuestsAllowed: true,
    },
  });
  const link = sent && sent.message && sent.message.eventMessage
    ? sent.message.eventMessage.joinLink : null;
  const linkNote = !link
    ? '⚠️ No call link came back in the sent message.'
    : /undefined|null$/.test(String(link))
      ? `⚠️ The call link looks BROKEN (no token from WhatsApp): ${link}`
      : '✅ A call link with a token came back (not printed here — anyone with it could join).';
  await plain(ctx, `🧪 Event sent to this chat for ${start.toISOString()} (2 hours, Nairobi, video call), id ${sentId(sent)}.\n${linkNote}\n`
    + '📸 Screenshot: the event card, and it opened (date, place, call button, RSVP). Tap Interested/Going from a second phone if you can.');
}

async function cmdWaveart(ctx) {
  const sent = await ctx.sock.sendMessage(ctx.chatId, {
    audio: asset('lab-tone.ogg'),
    ptt: true,
    seconds: TONE_SECONDS,
    mimetype: 'audio/ogg; codecs=opus',
    waveform: WAVEFORM,
  });
  await plain(ctx, `🧪 Voice note sent: real 3-second tone, 64 designed bars (artwork, not the sound), id ${sentId(sent)}.\n`
    + '📸 Screenshot: the voice note BEFORE playing it — do the bars show the pattern, or does WhatsApp redraw them from the audio? '
    + 'Then play it: four rising tones means the audio itself is fine.');
}

function captureFirstText(kind) {
  return [
    `🧪 Status ${kind}: NOT sent — on purpose.`,
    '',
    'Baileys 7.2.0 can tag a message as a status ' + kind + ', but it does not build the inside of one, '
      + 'and I have never seen a real one arrive. Sending a guess would look like a feature and prove nothing.',
    '',
    '✅ Capture is now ON (in memory only, secrets stripped). Do this:',
    `1. On your phone, post a real status ${kind} from WhatsApp itself — or better, have a second number post one to you, because your own status may never be delivered back to the bot.`,
    '2. Wait a few seconds, then send .labcapture show',
    '3. Screenshot / copy what it prints and send it to Archie. That real shape is what the next build will copy.',
    '',
    'If nothing is kept, that is also a real result: WhatsApp is not delivering it to a linked device. .labcapture off when you are done.',
  ].join('\n');
}

async function cmdStatusTest(ctx) {
  const args = ctx.args || [];
  const mode = String(args[0] || '').toLowerCase();
  if (mode === 'question' || mode === 'addyours' || mode === 'add-yours') {
    labCapture.setEnabled(true);
    return plain(ctx, captureFirstText(mode === 'question' ? 'question' : 'Add Yours'));
  }
  if (!['color', 'colour', 'audio', 'poll'].includes(mode)) {
    return plain(ctx, '🧪 Usage: .statustest color|audio|poll|question|addyours [test number] [text]\n'
      + 'color/audio/poll post to you only unless you add one test number. question/addyours are capture-first (nothing fake is posted).');
  }
  const extra = phoneJid(args[1]);
  const text = (extra ? args.slice(2) : args.slice(1)).join(' ');
  const aud = statusAudience(ctx, extra);
  if (!aud) return plain(ctx, NO_AUDIENCE);

  if (mode === 'color' || mode === 'colour') {
    const body = text || '✧ᴀʟᴍᴇᴇʀ✧\nARIES MD LAB';
    const sent = await ctx.sock.sendMessage('status@broadcast', { text: body },
      { statusJidList: aud.list, backgroundColor: '#7C3AED', font: 6 });
    return plain(ctx, `🧪 Colour status sent (violet #7C3AED, font 6), ${aud.note}, id ${sentId(sent)}.\n`
      + '📸 Screenshot: My Status opened — violet background and the styled font is a pass; plain/black means WhatsApp dropped the colour or font.');
  }
  if (mode === 'audio') {
    const sent = await ctx.sock.sendMessage('status@broadcast', {
      audio: asset('lab-tone.ogg'), ptt: true, seconds: TONE_SECONDS,
      mimetype: 'audio/ogg; codecs=opus', waveform: WAVEFORM,
    }, { statusJidList: aud.list, backgroundColor: '#7C3AED' });
    return plain(ctx, `🧪 Audio status sent (3-second tone, violet), ${aud.note}, id ${sentId(sent)}.\n`
      + '📸 Screenshot: My Status opened — does it play, and is the background violet or plain?');
  }
  // poll — the one true experiment
  const parent = await ctx.sock.sendMessage('status@broadcast',
    { image: asset('almeer-status.jpg'), caption: text || '✧ᴀʟᴍᴇᴇʀ✧ — lab status poll' },
    { statusJidList: aud.list });
  if (!parent || !parent.key) throw new Error('Baileys returned no status message to attach the poll to');
  await sleep(400);
  let child;
  try {
    child = await ctx.sock.sendMessage('status@broadcast', {
      poll: { name: 'Which colour?', values: ['Violet', 'Teal', 'Ember'], selectableCount: 1 },
      association: { type: 'STATUS_POLL', parent },
    }, { statusJidList: aud.list });
  } catch (err) {
    return plain(ctx, `🧪⚠️ Status poll EXPERIMENT half-sent: the picture status went out (${aud.note}, id ${sentId(parent)}), `
      + `but the poll child was REFUSED.\nExact error: ${errorText(err)}\n`
      + 'That refusal is the result — screenshot this message. The picture status is a normal status; delete it if you like.');
  }
  return plain(ctx, `🧪 Status poll EXPERIMENT sent: picture status ${sentId(parent)} + poll child ${sentId(child)}, ${aud.note}.\n`
    + '⚠️ Baileys only tags the link (STATUS_POLL); it does not build WhatsApp\'s own status-poll inside, so WhatsApp may show the poll, '
    + 'show two separate statuses, or drop the poll silently.\n'
    + '📸 Screenshot: My Status (how many items?), the status opened, and a test phone voting if you added a number.');
}

async function cmdCover(ctx) {
  const sent = await ctx.sock.sendMessage(ctx.chatId, {
    document: asset('ALMEER-LAB-GUIDE.pdf'),
    mimetype: 'application/pdf',
    fileName: 'ALMEER-LAB-GUIDE.pdf',
    caption: '✧ᴀʟᴍᴇᴇʀ✧ — lab document cover test (real 1-page PDF)',
    pageCount: 1,
    title: 'ALMEER LAB GUIDE',
    jpegThumbnail: asset('almeer-thumb.jpg'),
    thumbnailWidth: 240,
    thumbnailHeight: 240,
  });
  await plain(ctx, `🧪 PDF sent with an ALMEER cover thumbnail, id ${sentId(sent)}.\n`
    + '📸 Screenshot: the document bubble BEFORE downloading — ALMEER cover showing is a pass, a grey PDF icon means WhatsApp ignored the thumbnail. '
    + 'Then open it: it is a real 1-page guide.');
}

async function cmdTag(ctx) {
  if (!isGroupChat(ctx)) {
    return plain(ctx, '❌ .tagtest only works inside a group — a member tag belongs to a group. Nothing was sent.');
  }
  if (!ctx.sock || typeof ctx.sock.updateMemberLabel !== 'function') {
    return plain(ctx, '❌ This Baileys build has no updateMemberLabel, so I cannot set a tag. Nothing was sent.');
  }
  const raw = (ctx.args || []).join(' ').trim();
  const clearing = raw.toLowerCase() === 'clear';
  const label = clearing ? '' : Array.from(raw || '✧ᴀʟᴍᴇᴇʀ✧').slice(0, 30).join('');
  const result = await ctx.sock.updateMemberLabel(ctx.chatId, label);
  await plain(ctx, clearing
    ? `🧪 Tag clear sent for you in this group (WhatsApp answered: ${JSON.stringify(result) || 'nothing'}). 📸 Screenshot your name in the group — tag gone or still there?`
    : `🧪 Your own member tag set to "${label}" in this group (WhatsApp answered: ${JSON.stringify(result) || 'nothing'}).\n`
      + 'This only ever tags YOU, never anyone else. 📸 Screenshot a message of yours in the group and the members list. '
      + 'Undo with .tagtest clear (that is also a test — WhatsApp may refuse an empty tag).');
}

async function cmdCards(ctx) {
  const cards = [
    ['Violet', 'lab-a.png'], ['Teal', 'lab-b.png'], ['Ember', 'lab-c.png'],
  ].map(([name, file], i) => ({
    header: { image: asset(file), title: name },
    body: `✧ᴀʟᴍᴇᴇʀ✧ ${name} — card ${i + 1} of 3`,
    footer: 'ARIES MD LAB',
    buttons: [{ type: 'quick_reply', id: `lab_${name.toLowerCase()}`, text: `Pick ${name}` }],
  }));
  const sent = await ctx.sock.sendMessage(ctx.chatId, {
    interactive: { body: '✧ᴀʟᴍᴇᴇʀ✧ — swipe the cards', carousel: { cardType: 1, cards } },
  });
  await plain(ctx, `🧪 Carousel sent (3 cards, quick-reply buttons only), id ${sentId(sent)}.\n`
    + '⚠️ Interactive cards are a business shape; on a personal account WhatsApp may show nothing, or "update WhatsApp".\n'
    + '📸 Screenshot whatever arrives — cards, a broken bubble, or silence. If a button shows, tap it and screenshot what comes back.');
}

async function cmdCopy(ctx) {
  const code = (ctx.args || []).join(' ').trim() || '✧ᴀʟᴍᴇᴇʀ✧';
  const sent = await ctx.sock.sendMessage(ctx.chatId, {
    interactive: {
      body: '✧ᴀʟᴍᴇᴇʀ✧ — tap Copy and paste it anywhere',
      footer: 'ARIES MD LAB',
      nativeFlow: { buttons: [{ type: 'cta_copy', text: 'Copy', code }] },
    },
  });
  await plain(ctx, `🧪 Copy-button card sent (copies: ${code}), id ${sentId(sent)}.\n`
    + '⚠️ Same business-shape warning as .cardtest: a personal account may not render it.\n'
    + '📸 Screenshot the card, then tap Copy and paste into the chat box and screenshot that.');
}

async function cmdAlbum(ctx) {
  const album = await ctx.sock.sendMessage(ctx.chatId,
    { album: { expectedImageCount: 3, expectedVideoCount: 0 } });
  if (!album || !album.key) throw new Error('Baileys returned no album message to attach the pictures to');
  const files = [['Violet', 'lab-a.png'], ['Teal', 'lab-b.png'], ['Ember', 'lab-c.png']];
  for (const [name, file] of files) {
    await sleep(250);
    await ctx.sock.sendMessage(ctx.chatId, {
      image: asset(file), caption: `✧ᴀʟᴍᴇᴇʀ✧ ${name}`,
      association: { type: 'MEDIA_ALBUM', parent: album },
    });
  }
  await plain(ctx, `🧪 Album sent (3 pictures, album id ${sentId(album)}).\n`
    + '📸 Screenshot: one grouped album bubble is a pass; 3 loose pictures (with or without a strange empty bubble) means WhatsApp ignored the album link.');
}

async function cmdCapture(ctx) {
  const args = ctx.args || [];
  const mode = String(args[0] || '').toLowerCase();
  if (mode === 'on') {
    labCapture.setEnabled(true);
    return plain(ctx, '🧪 Capture ON. In memory only, secrets stripped, ordinary chats counted but never stored, '
      + 'cleared on restart.\nNow make the real thing happen (e.g. a second number posts a status poll / question / Add Yours, '
      + 'or sends an album or image poll), wait a few seconds, then .labcapture show');
  }
  if (mode === 'off') {
    labCapture.setEnabled(false);
    const s = labCapture.status();
    return plain(ctx, `🧪 Capture OFF. Kept ${s.kept} of ${s.seen} seen; ${s.stored} still in memory until .labcapture clear or a restart.`);
  }
  if (mode === 'clear') {
    labCapture.clear();
    return plain(ctx, '🧪 Capture emptied (counters reset). It is still ' + (labCapture.isEnabled() ? 'ON.' : 'off.'));
  }
  if (mode === 'show') {
    const s = labCapture.status();
    const rows = labCapture.list(args[1] || 3);
    if (!rows.length) {
      return plain(ctx, `🧪 Nothing kept yet (capture ${s.enabled ? 'ON' : 'OFF — turn it on first'}, seen ${s.seen}, kept ${s.kept}).\n`
        + 'If seen is rising but kept stays 0, WhatsApp is not delivering that kind of message to this linked device — that is a real answer, not a bot bug.');
    }
    await plain(ctx, `🧪 Capture: ${s.enabled ? 'ON' : 'off'} · seen ${s.seen} · kept ${s.kept} · showing last ${rows.length} of ${s.stored}. `
      + 'Copy these to Archie exactly as they are.');
    for (const [i, row] of rows.entries()) {
      let body = JSON.stringify(row, null, 1);
      if (body.length > 3200) body = body.slice(0, 3200) + `\n…<truncated, ${body.length} chars total — ask for .labcapture show 1>`;
      await plain(ctx, `— capture ${i + 1}/${rows.length} · ${row.topKeys.join(', ') || '(no keys)'}\n\`\`\`\n${body}\n\`\`\``);
    }
    return undefined;
  }
  const s = labCapture.status();
  return plain(ctx, `🧪 .labcapture on|off|show [n]|clear — now ${s.enabled ? 'ON' : 'off'}, seen ${s.seen}, kept ${s.kept}, stored ${s.stored}/${s.max}.`);
}

/* ------------------------- 1.0.22 Phase 1 ------------------------- */
/**
 * Seven more owner-only live tests. Verified against the installed
 * Baileys 7.2.0 before building: typed single_select / send_location,
 * getInteractiveResponse, sendGroupHistory, fetchAccountReachoutTimelock,
 * fetchNewChatMessageCap, message edit. Two are honest experiments:
 * .datepoll (proto carries optionDatetime, the typed helper strips it,
 * so the raw message is built by hand) and .addresstest (address_message
 * is NOT a 7.2.0 button; the generic name+params path is the long shot).
 */

const SHEET_SECTIONS = [
  {
    title: '✧ᴀʟᴍᴇᴇʀ✧ Music',
    rows: [
      { id: 'lab_sheet_play', title: 'Play a song', description: 'Would open .play' },
      { id: 'lab_sheet_alma', title: 'ALMA MUSIC', description: 'Your sound. Your world.' },
    ],
  },
  {
    title: 'ARIES MD',
    rows: [
      { id: 'lab_sheet_status', title: 'Status tools', description: 'Auto view / auto react' },
      { id: 'lab_sheet_calls', title: 'Call assistant', description: 'The AI receptionist' },
      { id: 'lab_sheet_lab', title: 'Lab', description: 'More experiments' },
    ],
  },
];

async function cmdSheet(ctx) {
  // single_select is a call-to-action button: it must be ALONE, never
  // mixed with quick_reply (WhatsApp drops mixed sets).
  const sent = await ctx.sock.sendMessage(ctx.chatId, {
    interactive: {
      body: '✧ᴀʟᴍᴇᴇʀ✧ — tap Open menu and pick one row',
      footer: 'ARIES MD LAB 1.0.22',
      nativeFlow: {
        buttons: [{ type: 'single_select', title: 'Open menu', sections: SHEET_SECTIONS }],
      },
    },
  });
  labResponses.arm(ctx.chatId, 'sheet', { messageId: sent && sent.key && sent.key.id });
  await plain(ctx, `🧪 List sheet sent (2 sections, 5 rows), id ${sentId(sent)}. This chat is armed for 10 minutes.\n`
    + '📸 Screenshot: (1) the card with the Open menu button, (2) the sheet opened, '
    + '(3) after you tap a row — ARIES should answer here saying exactly what you picked. '
    + 'That answer is the real pass. No card at all, or a card whose tap answers nothing, is also a result — screenshot it.');
}

const HISTORY_MIN = 3;

async function cmdShareHistory(ctx) {
  if (!isGroupChat(ctx)) {
    return plain(ctx, '❌ .sharehistory only works inside a group. Nothing was sent.');
  }
  const target = phoneJid((ctx.args || [])[0]);
  if (!target) {
    return plain(ctx, '🧪 Usage: .sharehistory 2547XXXXXXXX — the ONE member who should receive the history. '
      + 'They must already be in this group, and WhatsApp only allows this for group admins. Nothing was sent.');
  }
  if (!ctx.sock || typeof ctx.sock.sendGroupHistory !== 'function') {
    return plain(ctx, '❌ This Baileys build has no sendGroupHistory. Nothing was sent.');
  }
  const messages = labResponses.groupMessages(ctx.chatId);
  if (messages.length < HISTORY_MIN) {
    return plain(ctx, `🧪 Not enough history yet: ARIES has recorded ${messages.length} message(s) in this group since it last started `
      + `(in memory only, max ${labResponses.MAX_PER_GROUP} per group, view-once never recorded). `
      + 'Baileys has no message store and a restart empties this one, so there is no older history to share — I will not pretend otherwise.\n'
      + 'Send a few messages in this group first (from both phones if you can), then retry .sharehistory. Nothing was sent now.');
  }
  // Membership is checked by WhatsApp/Baileys against the live roster
  // (LID groups included); a non-member comes back as an exact error.
  const result = await ctx.sock.sendGroupHistory(ctx.chatId, [target], messages, {});
  const shared = result && Array.isArray(result.sharedMessageKeys) ? result.sharedMessageKeys.length : null;
  await plain(ctx, `🧪 Group history sent to ${maskJid(target)} only: offered ${messages.length} recorded message(s)`
    + `${shared === null ? '' : `, WhatsApp bundled ${shared}`}, bundle id ${sentId(result && result.bundle)}.\n`
    + (result && result.noticeError
      ? `⚠️ The history bundle went out, but the group notice failed (that does not undo the bundle): ${errorText(result.noticeError)}\n`
      : `Notice: ${result && result.notice ? `sent (${sentId(result.notice)})` : 'none returned'}.\n`)
    + '📸 Screenshot on the RECEIVING phone: do the old messages appear in the group, with a history notice? '
    + 'Best proof is a number that joined after those messages were sent. Nothing appearing is also the answer.');
}

function rawLine(label, value) {
  let s;
  try { s = JSON.stringify(value); } catch { s = String(value); }
  return `${label}: ${s === undefined ? '(nothing returned)' : s}`;
}

function healthVerdict(lock, cap) {
  const bits = [];
  if (lock && lock.isActive) {
    bits.push(`🔴 RESTRICTED: WhatsApp has an active reach-out time lock on this number`
      + `${lock.enforcementType ? ` (${lock.enforcementType})` : ''}`
      + `${lock.timeEnforcementEnds ? `, ending ${new Date(lock.timeEnforcementEnds).toISOString()}` : ''}. `
      + 'Messaging new people (and possibly calls) can be blocked until then — slow right down, do not mass-message.');
  } else if (lock) {
    bits.push('🟢 No active reach-out time lock.');
  }
  const status = cap && cap.capping_status;
  if (status === 'CAPPED') bits.push('🔴 New-chat cap: CAPPED — WhatsApp is limiting messages to new chats right now.');
  else if (status === 'FIRST_WARNING' || status === 'SECOND_WARNING') {
    bits.push(`🟠 New-chat cap: ${status} — a warning, not yet capped. Ease off new numbers.`);
  } else if (status === 'NONE') bits.push('🟢 New-chat cap: NONE.');
  else if (cap) bits.push('⚪ New-chat cap: WhatsApp returned no capping_status (sparse answer — common on personal accounts, not proof either way).');
  return bits;
}

async function cmdAccountHealth(ctx) {
  // Two separate questions, wrapped separately: one refusing must not
  // hide the other's answer. Raw values are printed, never dressed up.
  let lock = null; let lockError = null; let cap = null; let capError = null;
  try {
    if (typeof ctx.sock.fetchAccountReachoutTimelock !== 'function') throw new Error('fetchAccountReachoutTimelock missing in this Baileys');
    lock = await ctx.sock.fetchAccountReachoutTimelock();
  } catch (err) { lockError = err; }
  try {
    if (typeof ctx.sock.fetchNewChatMessageCap !== 'function') throw new Error('fetchNewChatMessageCap missing in this Baileys');
    cap = await ctx.sock.fetchNewChatMessageCap();
  } catch (err) { capError = err; }
  const verdict = healthVerdict(lock, cap);
  await plain(ctx, [
    '🧪 *Account health* — what WhatsApp itself says about this number',
    '',
    ...(verdict.length ? verdict : ['⚪ Neither question got an answer — see the exact errors below.']),
    '',
    lockError ? `Reach-out lock: ❌ ${errorText(lockError)}` : rawLine('Reach-out lock (raw)', lock),
    capError ? `New-chat cap: ❌ ${errorText(capError)}` : rawLine('New-chat cap (raw)', cap),
    '',
    'Honest limits: these are WhatsApp\'s business/reach-out signals. A personal account often gets '
      + 'empty or sparse answers, and green here is NOT a promise the number can never be banned — '
      + 'it only means no lock/cap is reported right now.',
    '📸 Screenshot this whole message.',
  ].join('\n'));
}

/** A wall-clock time in Nairobi (UTC+3, no daylight saving), days ahead. */
function nairobiAt(daysAhead, hour, minute, now) {
  const n = new Date((now || Date.now()) + 3 * 3600 * 1000); // Nairobi wall clock, read as UTC
  return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + daysAhead,
    hour - 3, minute || 0, 0, 0);
}

function datePollOptions(now) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi', weekday: 'short', day: 'numeric', month: 'short',
    hour: 'numeric', minute: '2-digit', hour12: true,
  });
  return [[1, 19], [2, 19], [3, 15]].map(([d, h]) => {
    const ms = nairobiAt(d, h, 0, now);
    // The name carries the date in words on purpose: if WhatsApp ignores
    // optionDatetime, the poll is still readable — and visibly plain.
    return { optionName: fmt.format(new Date(ms)), ms };
  });
}

async function cmdDatePoll(ctx) {
  const seconds = ['s', 'sec', 'seconds'].includes(String((ctx.args || [])[0] || '').toLowerCase());
  const options = datePollOptions();
  const { generateWAMessageFromContent } = require('@whiskeysockets/baileys');
  const msg = generateWAMessageFromContent(ctx.chatId, {
    messageContextInfo: { messageSecret: crypto.randomBytes(32) },
    pollCreationMessageV3: {
      name: '✧ᴀʟᴍᴇᴇʀ✧ — when shall we meet?',
      selectableOptionsCount: 1,
      pollContentType: 1, // TEXT — the proto has no DATE type; the date rides on each option
      options: options.map((o) => ({
        optionName: o.optionName,
        optionDatetime: seconds ? Math.floor(o.ms / 1000) : o.ms,
      })),
    },
  }, { userJid: ctx.sock.user && ctx.sock.user.id });
  await ctx.sock.relayMessage(ctx.chatId, msg.message, {
    messageId: msg.key.id,
    additionalNodes: [{ tag: 'meta', attrs: { polltype: 'creation' } }],
  });
  await plain(ctx, `🧪 Date poll EXPERIMENT sent (${seconds ? 'seconds' : 'milliseconds'} variant), id ${msg.key.id}.\n`
    + `Options: ${options.map((o) => o.optionName).join(' · ')} (Nairobi time)\n`
    + '⚠️ Baileys\' normal poll helper strips the date off each option, so this message was built raw. '
    + 'WhatsApp may show real date options (calendar look), a plain text poll with the dates as words, or drop it.\n'
    + '📸 Screenshot the poll as it renders, then vote once. Plain text? Try the other unit once: '
    + (seconds ? '.datepoll' : '.datepoll s') + ' — and screenshot that too.');
}

async function cmdLoc(ctx) {
  const sent = await ctx.sock.sendMessage(ctx.chatId, {
    interactive: {
      body: '✧ᴀʟᴍᴇᴇʀ✧ — tap the button and share a pin (Nairobi is fine, it does not have to be where you are)',
      footer: 'ARIES MD LAB 1.0.22',
      nativeFlow: { buttons: [{ type: 'send_location', text: 'Send location' }] },
    },
  });
  labResponses.arm(ctx.chatId, 'location', { messageId: sent && sent.key && sent.key.id });
  await plain(ctx, `🧪 Send-location button sent, id ${sentId(sent)}. This chat is armed for 10 minutes.\n`
    + '📸 Screenshot: (1) the button, (2) what WhatsApp opens when you tap it, (3) after sending a pin — '
    + 'ARIES should read the coordinates back here. Use your own test chat: the pin you send is printed in this chat.');
}

async function cmdAddress(ctx) {
  let sent;
  try {
    // address_message is NOT a typed Baileys 7.2.0 button. The builder
    // does accept a generic { name, params } button, so this is the one
    // honest long shot — labelled, with the exact error if it is refused.
    sent = await ctx.sock.sendMessage(ctx.chatId, {
      interactive: {
        body: '✧ᴀʟᴍᴇᴇʀ✧ — address form test (long shot)',
        footer: 'ARIES MD LAB 1.0.22',
        nativeFlow: {
          buttons: [{ name: 'address_message', params: { display_text: 'Add address', id: 'lab_address' } }],
        },
      },
    });
  } catch (err) {
    return plain(ctx, '🧪❌ .addresstest LONG SHOT refused before/at send.\n'
      + `Exact error: ${errorText(err)}\n`
      + 'address_message is not a Baileys 7.2.0 button, so a refusal was the likely outcome. Screenshot this — it is the result.');
  }
  labResponses.arm(ctx.chatId, 'address', { messageId: sent && sent.key && sent.key.id });
  return plain(ctx, `🧪 Address button LONG SHOT sent, id ${sentId(sent)}. This chat is armed for 10 minutes.\n`
    + '⚠️ address_message is not in Baileys 7.2.0 and is normally a business checkout form, so WhatsApp will most '
    + 'likely show nothing, or a dead button. Do NOT type a real home address into it — a fake Nairobi one is enough.\n'
    + '📸 Screenshot whatever arrives (form, dead button, or silence). If a form opens and you submit a fake address, ARIES should print what came back.');
}

async function cmdLive(ctx) {
  const frames = [
    '✧ᴀʟᴍᴇᴇʀ✧ LIVE\nARIES 0 — 0 LAB\n⏱ 0\'  kick-off…',
    '✧ᴀʟᴍᴇᴇʀ✧ LIVE\nARIES 1 — 0 LAB\n⏱ 23\'  GOAL ⚽',
    '✧ᴀʟᴍᴇᴇʀ✧ LIVE\nARIES 1 — 1 LAB\n⏱ 45\'  half time',
    '✧ᴀʟᴍᴇᴇʀ✧ LIVE\nARIES 2 — 1 LAB\n⏱ 78\'  GOAL ⚽',
    '✧ᴀʟᴍᴇᴇʀ✧ LIVE\nARIES 3 — 1 LAB\n⏱ 90\'  GOAL ⚽',
    '✧ᴀʟᴍᴇᴇʀ✧ FULL TIME\nARIES 3 — 1 LAB\n🏁 One message, edited 5 times. No spam.',
  ];
  const sent = await ctx.sock.sendMessage(ctx.chatId, { text: frames[0] });
  if (!sent || !sent.key) throw new Error('Baileys returned no message key to edit');
  let done = 0;
  for (const frame of frames.slice(1)) {
    await sleep(3000);
    // WhatsApp allows edits for about 20 minutes; this runs in 15 seconds.
    await ctx.sock.sendMessage(ctx.chatId, { text: frame, edit: sent.key });
    done += 1;
  }
  await plain(ctx, `🧪 Live edit test finished: 1 message, ${done} edits, 3 seconds apart, id ${sentId(sent)}.\n`
    + '📸 Screenshot the scoreboard above — FULL TIME with an "Edited" mark is a pass. '
    + 'If you watched it, say whether the score changed in place without new bubbles or notifications. '
    + 'That is what decides live scores / countdowns / download progress in RIOT.');
}


/* ---------------------- 1.0.23 Phase 2 Status Empire ---------------------- */
async function cmdCloseFriends(ctx){
 const extra=phoneJid((ctx.args||[])[0]);
 if(!extra) return plain(ctx,'❌ Usage: .closefriendstest 2547XXXXXXXX [custom] — one explicit test number only. This is never sent to all contacts and never labels a big audience as Close Friends. Nothing sent.');
 const custom=String((ctx.args||[])[1]||'').toLowerCase()==='custom';
 const aud=statusAudience(ctx,extra); if(!aud) return plain(ctx,NO_AUDIENCE);
 const meta={audienceType:custom?2:1,listName:'✧ALMEER INNER CIRCLE✧',listEmoji:'✧'};
 const sent=await ctx.sock.sendMessage('status@broadcast',
  {text:'✧ALMEER✧\nINNER CIRCLE',contextInfo:{statusAudienceMetadata:meta}},
  {statusJidList:aud.list,backgroundColor:'#7C3AED',font:6});
 return plain(ctx,`🧪 ${custom?'CUSTOM_LIST':'CLOSE_FRIENDS'} EXPERIMENT sent, ${aud.note}, id ${sentId(sent)}.\n⚠️ Real proto field in Baileys 7.2.0 (ContextInfo.statusAudienceMetadata), but WhatsApp may validate against a list created on your phone, or ignore it on a linked device.\n📸 Screenshot on the TEST phone: purple ring + list name is the pass; normal ring = ignored. Try .closefriendstest <number> custom once if close friends is normal.`);
}
async function cmdStatusLink(ctx){
 const args=ctx.args||[]; const extra=phoneJid(args[0]);
 const url=(extra?args[1]:args[0])||'https://www.whatsapp.com';
 if(!/^https:\/\//.test(url)) return plain(ctx,'❌ Give an https:// URL you own or trust. Nothing sent.');
 const aud=statusAudience(ctx,extra); if(!aud) return plain(ctx,NO_AUDIENCE);
 const {generateWAMessageFromContent}=require('@whiskeysockets/baileys');
 const msg=generateWAMessageFromContent('status@broadcast',{
  extendedTextMessage:{text:`✧ALMEER✧\n${url}`,matchedText:url,title:'✧ALMEER✧',description:'ARIES MD Phase 2 immersive link test'},
  statusLinkPreviewMetadata:{style:3}}, {userJid:ctx.sock.user&&ctx.sock.user.id});
 await ctx.sock.relayMessage('status@broadcast',msg.message,{messageId:msg.key.id,statusJidList:aud.list});
 return plain(ctx,`🧪 Immersive status link EXPERIMENT sent (${url}), ${aud.note}, id ${msg.key.id}.\n⚠️ Style IMMERSIVE=3 is real proto; the phone may fall back to a normal link or plain text.\n📸 Screenshot on test phone: full-bleed card = pass.`);
}
function diaryText(){
 const d=statusDiary.snapshot();
 const uniq=(a)=>[...new Set(a.map(x=>maskJid(x.user)))];
 return ['🧪 *Status diary — since this bot last started*',
  `Booted: ${new Date(d.bootAt).toISOString()} · in memory only, restart clears it`,
  `👁 Views delivered: ${d.views.length}${d.views.length?` · ${uniq(d.views).slice(0,20).join(', ')}`:''}`,
  `✧ Reactions: ${d.reactions.length}${d.reactions.length?` · ${d.reactions.slice(-10).map(r=>`${maskJid(r.user)} ${r.text||''}`).join(', ')}`:''}`,
  `💬 Status replies seen: ${d.replies.length}`,
  '','Honest limit: people with read receipts OFF stay hidden. This never reveals hidden viewers, and events while the bot was offline are missing. Zero can simply mean nobody viewed since boot — post a status, view it from the second phone, then check again.'].join('\n');
}
async function cmdStatusViewers(ctx){ return plain(ctx,diaryText()); }
async function cmdChannelStats(ctx){
 const arg=String((ctx.args||[])[0]||'').trim(); const d=statusDiary.snapshot();
 if(!arg) return plain(ctx,'🧪 Usage: .channelstats <channel JID ending @newsletter, or invite code>\nNo channel is configured in ARIES yet. Open your channel on the phone, copy its link/code, or send the @newsletter JID. Views/reactions seen since boot: '+JSON.stringify(d.channel));
 let meta=null,subs=null,errs=[];
 try{ meta=await ctx.sock.newsletterMetadata(arg.endsWith('@newsletter')?'jid':'invite',arg); }catch(e){errs.push('metadata: '+errorText(e));}
 const jid=(meta&&(meta.id||meta.jid))||(arg.endsWith('@newsletter')?arg:null);
 if(jid){ try{ subs=await ctx.sock.newsletterSubscribers(jid); }catch(e){errs.push('subscribers: '+errorText(e));}
   try{ await ctx.sock.subscribeNewsletterUpdates(jid); }catch(e){errs.push('subscribe updates: '+errorText(e));} }
 return plain(ctx,['🧪 *Channel stats*',`Channel: ${jid||'(unresolved)'}`,
  meta?`Name: ${(meta.name&&(meta.name.text||meta.name))||'?'} · raw keys: ${Object.keys(meta).join(', ')}`:'Metadata: none returned',
  subs?`Subscribers: ${subs.subscribers}`:'Subscribers: not returned',
  `Views/reactions delivered since boot: ${JSON.stringify((jid&&d.channel[jid])||{})}`,
  ...(errs.length?['Exact errors: '+errs.join(' · ')]:[]),
  'Events only arrive while the bot is online and subscribed; empty does not mean zero views.'].join('\n'));
}
async function cmdChannelStatusCapture(ctx){
 labCapture.setEnabled(true);
 return plain(ctx,'🧪 Channel status: CAPTURE-FIRST, nothing fake posted.\nBaileys 7.2.0 can receive channel status but has no send API.\n✅ Capture ON. Post a channel status from your phone if WhatsApp offers it (or view a channel that has one), wait seconds, then .labcapture show and copy it to Archie. Nothing kept = WhatsApp is not delivering it to this linked device.');
}
async function cmdCollage(ctx){
 const extra=phoneJid((ctx.args||[])[0]); const aud=statusAudience(ctx,extra); if(!aud) return plain(ctx,NO_AUDIENCE);
 const sent=await ctx.sock.sendMessage('status@broadcast',{image:asset('almeer-collage.jpg'),caption:'✧ALMEER✧'},{statusJidList:aud.list});
 return plain(ctx,`🧪 ALMEER collage status sent, ${aud.note}, id ${sentId(sent)}.\nHonest: bot-rendered grid image, not a native WhatsApp collage shape. 📸 Screenshot test phone.`);
}


const HANDLERS = {
  lab: cmdLab,
  groupstatus: cmdGroupStatus,
  mentionstatus: cmdMentionStatus,
  imagepoll: cmdImagePoll,
  eventtest: cmdEvent,
  waveart: cmdWaveart,
  statustest: cmdStatusTest,
  covertest: cmdCover,
  tagtest: cmdTag,
  cardtest: cmdCards,
  copytest: cmdCopy,
  albumtest: cmdAlbum,
  labcapture: cmdCapture,
  sheettest: cmdSheet,
  sharehistory: cmdShareHistory,
  accounthealth: cmdAccountHealth,
  datepoll: cmdDatePoll,
  loctest: cmdLoc,
  addresstest: cmdAddress,
  livetest: cmdLive,
  closefriendstest: cmdCloseFriends,
  statuslinktest: cmdStatusLink,
  statusviewers: cmdStatusViewers,
  statusdiary: cmdStatusViewers,
  channelstats: cmdChannelStats,
  channelstatuscapture: cmdChannelStatusCapture,
  collage: cmdCollage,
};

module.exports = {
  name: 'lab',
  category: 'lab',
  commands: Object.keys(HANDLERS),
  aliases: {},
  description: 'Owner only. ARIES MD LAB: live tests for group status, status mentions/polls, image polls, events, waveform art, covers, tags, cards, albums, shape capture, and 1.0.22 Phase 1: list sheet, group history, account health, date poll, location/address buttons, live edits. Start with .lab',
  ownerOnly: true,
  execute: async (ctx) => {
    const cmd = String(ctx.command || 'lab').toLowerCase();
    const handler = HANDLERS[cmd] || cmdLab;
    try {
      await handler(ctx);
    } catch (err) {
      // The exact refusal IS the lab result — never swallow it into a
      // generic "something went wrong".
      try {
        await plain(ctx, `🧪❌ .${cmd} was refused / failed.\nExact error: ${errorText(err)}\n`
          + 'Nothing else was sent by this command after that point. Screenshot this message — it is the test result.');
      } catch { /* chat unreachable; the log line below is all that is left */ }
      if (ctx.logger && typeof ctx.logger.error === 'function') {
        try { ctx.logger.error('lab', `.${cmd} failed: ${errorText(err)}`); } catch { /* ignore */ }
      }
    }
  },
  // For tests only; the loader ignores extra fields.
  _internals: { WAVEFORM, TONE_SECONDS, phoneJid, statusAudience, errorText, asset, LAB_LIST, SHEET_SECTIONS, nairobiAt, datePollOptions, healthVerdict, _setSleepForTests: (fn) => { sleep = fn; } },
};
