'use strict';
/**
 * ARIES MD 1.0.14 — LAB (owner only, one plugin, category "lab").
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
const { resolveEffectiveOwnerJid } = require('../../auth/owner');

const ASSETS = path.join(__dirname, '..', '..', 'assets', 'lab');
const cache = {};
function asset(name) {
  if (!cache[name]) cache[name] = fs.readFileSync(path.join(ASSETS, name));
  return cache[name];
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
];

/* ------------------------------ handlers ------------------------------ */

async function cmdLab(ctx) {
  const s = labCapture.status();
  await plain(ctx, [
    '🧪 *ARIES MD LAB — 1.0.14* (owner only)',
    `Baileys: ${baileysVersion()} · capture: ${s.enabled ? 'ON' : 'off'} · seen ${s.seen} · kept ${s.kept} · stored ${s.stored}/${s.max}`,
    '',
    ...LAB_LIST.map(([c, d]) => `${c}\n   ${d}`),
    '',
    'Safe defaults: chat tests land in THIS chat, so use your own test chat/group. '
      + 'Status tests go to you only unless you add one test number. '
      + 'Order, screenshots and what each outcome means: LAB-TEST-GUIDE.md in the bot file.',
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
};

module.exports = {
  name: 'lab',
  category: 'lab',
  commands: Object.keys(HANDLERS),
  aliases: {},
  description: 'Owner only. ARIES MD LAB: live tests for group status, status mentions/polls, image polls, events, waveform art, covers, tags, cards, albums, and shape capture. Start with .lab',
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
  _internals: { WAVEFORM, TONE_SECONDS, phoneJid, statusAudience, errorText, asset, LAB_LIST },
};
