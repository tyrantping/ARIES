'use strict';
/**
 * ARIES MD 1.0.26 FULL — Baileys 7.2.4 upgrade tests + Phase 3 + Phase 5.
 * Owner only, plain replies, nothing faked. Every command says its risk:
 *   SAFE        typed Baileys 7.2.4 API, expected to work
 *   EXPERIMENT  real proto field, no typed send API — WhatsApp may ignore
 *   LONG SHOT   guessed parameters, labelled as guessed
 *   CAPTURE     posts nothing; arms .labcapture to learn the real shape
 *   REAL CHANGE changes your account/chat for real — confirm required
 * Test order and what was left out: FULL-TEST-GUIDE.md
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const labCapture = require('../../lib/labCapture');
const { resolveEffectiveOwnerJid } = require('../../auth/owner');

const ASSETS = path.join(__dirname, '..', '..', 'assets', 'lab');
const cache = {};
const asset = (n) => (cache[n] = cache[n] || fs.readFileSync(path.join(ASSETS, n)));
const plain = (ctx, text) => ctx.reply(text, { plain: true });
const isGroup = (ctx) => !!ctx.isGroup || String(ctx.chatId || '').endsWith('@g.us');
const sentId = (m) => (m && m.key && m.key.id) || '(no id returned)';
const baileys = () => require('@whiskeysockets/baileys');

function errorText(err) {
  if (!err) return 'unknown error';
  const bits = [err.message || String(err)];
  if (err.statusCode) bits.push(`statusCode ${err.statusCode}`);
  if (err.output && err.output.statusCode) bits.push(`status ${err.output.statusCode}`);
  return bits.join(' · ');
}
function meJid(ctx) {
  const me = ctx.sock && ctx.sock.user && ctx.sock.user.id;
  if (me) { const [u, s] = String(me).split('@'); if (s) return `${u.split(':')[0]}@${s}`; }
  try { return resolveEffectiveOwnerJid(ctx.config || {}, ctx.db) || null; } catch { return null; }
}
function phoneJid(token) {
  if (!token || !/^\+?[\d-]+$/.test(String(token))) return null;
  const d = String(token).replace(/[^0-9]/g, '');
  return d.length >= 7 && d.length <= 15 ? `${d}@s.whatsapp.net` : null;
}
const maskJid = (j) => { const d = String(j || '').split('@')[0]; return d.length > 6 ? `${d.slice(0, 4)}•••${d.slice(-3)}` : d; };
const argb = (hex) => (0xFF000000 | parseInt(hex.replace('#', ''), 16)) >>> 0;

async function raw(ctx, jid, content, opts) {
  const { generateWAMessageFromContent } = baileys();
  const msg = generateWAMessageFromContent(jid, content,
    { userJid: (ctx.sock.user && ctx.sock.user.id) || meJid(ctx) });
  await ctx.sock.relayMessage(jid, msg.message, { messageId: msg.key.id, ...(opts || {}) });
  return msg;
}
function quotedKey(ctx) {
  const q = ctx.quoted;
  if (!q || !q.stanzaId) return null;
  const me = meJid(ctx);
  const participant = q.participant || undefined;
  return {
    remoteJid: ctx.chatId, id: q.stanzaId,
    ...(isGroup(ctx) && participant ? { participant } : {}),
    fromMe: !!participant && participant.split(':')[0].split('@')[0] === String(me || '').split('@')[0],
  };
}
function statusAudience(ctx, extra) {
  const me = meJid(ctx);
  const list = [...new Set([me, extra].filter(Boolean))];
  return list.length ? { list, note: `audience ${list.length} (${list.map(maskJid).join(', ')})` } : null;
}
const httpsUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' ? x.toString() : null; } catch { return null; } };

/* ------------------------- 7.2.4 upgrade-only ------------------------- */

async function nativeSchedule(ctx, minutes, text) {
  const when = new Date(Date.now() + minutes * 60000);
  const sent = await ctx.sock.sendMessage(ctx.chatId, { text }, { scheduledTimestamp: when });
  return { sent, when };
}
async function cmdNativeSchedule(ctx) {
  const args = ctx.args || [];
  const minutes = Number(args[0]);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 10080) {
    return plain(ctx, '🧪 Usage: .nativeschedule <minutes 1-10080> <text>\n'
      + 'Example: .nativeschedule 2 ✧ALMEER✧ native schedule test\n'
      + 'SAFE (typed 7.2.4): WhatsApp itself holds the encrypted message and posts it at that time — the bot can even be off. '
      + 'Text / one image / one video, chats and groups only. This is separate from ARIES .schedule, which needs the bot online.');
  }
  const text = args.slice(1).join(' ').trim() || '✧ᴀʟᴍᴇᴇʀ✧ — native scheduled message test';
  const { sent, when } = await nativeSchedule(ctx, minutes, text);
  return plain(ctx, `🧪 SAFE — native scheduled message handed to WhatsApp, id ${sentId(sent)}.\n`
    + `Posts at ${when.toLocaleString('en-KE', { timeZone: 'Africa/Nairobi' })} (Nairobi), in ${minutes} minute(s): "${text}"\n`
    + '📸 Screenshot now (does your phone show a scheduled/clock bubble?) and again when it lands. '
    + 'Strongest proof: stop the bot before the time — if it still posts, WhatsApp really held it.');
}

async function cmdStickerPack(ctx) {
  const stickers = [
    ['almeer-shield.webp', ['✧'], 'ALMEER shield'],
    ['almeer-shield-violet.webp', ['💜'], 'ALMEER shield violet'],
    ['almeer-cover.webp', ['🛡️'], 'ALMEER cover'],
    ['lab-a.webp', ['🟣'], 'Violet'], ['lab-b.webp', ['🩵'], 'Teal'], ['lab-c.webp', ['🔥'], 'Ember'],
  ].map(([f, emojis, accessibilityLabel]) => ({ data: asset(f), emojis, accessibilityLabel }));
  const sent = await ctx.sock.sendMessage(ctx.chatId, {
    stickerPack: {
      name: '✧ALMEER✧', publisher: 'ARIES MD', packId: 'aries.almeer.lab',
      description: 'ALMEER shield sticker pack — ARIES MD 1.0.26 test',
      cover: asset('almeer-pack-cover.png'), stickers,
    },
  });
  return plain(ctx, `🧪 SAFE (typed 7.2.4) — sticker pack sent: 6 real 512×512 WebP stickers, id ${sentId(sent)}.\n`
    + '📸 Screenshot the pack bubble, open it, save/add it, then send one shield from your sticker tray. '
    + 'That last step is the pass. Honest: the shield is your exact logo padded square, not cut-out transparent — a transparent version needs a cut-out logo file.');
}

async function cmdSoundSticker(ctx) {
  if (String(ctx.chatId).endsWith('@newsletter') || ctx.chatId === 'status@broadcast') {
    return plain(ctx, '❌ WhatsApp never carries sticker sound in channels or status. Use a chat or group.');
  }
  const sent = await ctx.sock.sendMessage(ctx.chatId, {
    sticker: asset('almeer-shield.webp'), sound: asset('lab-tone.ogg'),
  });
  return plain(ctx, `🧪 SAFE-ish (typed 7.2.4 sticker sound, Ogg Opus ≤1MB/30s) — shield sticker with the 3s lab tone sent, id ${sentId(sent)}.\n`
    + '📸 Screenshot it, then tap/play it on both phones: sound playing from the sticker is the pass; silent sticker = your WhatsApp version drops the sound.');
}

async function cmdUsernameCheck(ctx) {
  const args = ctx.args || [];
  const name = String(args[0] || '').replace(/^@/, '').trim();
  if (!name) {
    let current = '';
    try { if (ctx.sock.getUsername) current = `\nYour current username: ${JSON.stringify(await ctx.sock.getUsername())}`; } catch (e) { current = `\nCurrent username could not be read: ${errorText(e)}`; }
    return plain(ctx, `🧪 Usage: .usernamecheck <name> — CHECK ONLY, claims nothing.${current}\n`
      + 'Only ".usernamecheck <name> claim confirm" actually sets it, and only after a check says it is free.');
  }
  const b = baileys();
  const bad = typeof b.validateUsername === 'function' ? b.validateUsername(name) : null;
  if (bad) return plain(ctx, `❌ "@${name}" breaks WhatsApp's own username rules (${bad}) — not even sent to WhatsApp. Try letters/numbers/periods, with at least one letter.`);
  if (!ctx.sock.checkUsernameAvailability) return plain(ctx, '❌ This Baileys build has no checkUsernameAvailability.');
  const res = await ctx.sock.checkUsernameAvailability(name);
  const wantsClaim = String(args[1] || '').toLowerCase() === 'claim'
    && String(args[2] || '').toLowerCase() === 'confirm';
  const free = res && (res.available === true || res.isAvailable === true);
  if (!wantsClaim) {
    return plain(ctx, `🧪 Username @${name}: ${JSON.stringify(res)}\n`
      + (free ? `✅ Looks free. NOTHING was claimed. To really set it: .usernamecheck ${name} claim confirm\n⚠️ A username is public and changing it later may be limited by WhatsApp. Think first.`
        : 'Nothing was claimed or changed.'));
  }
  if (!free) return plain(ctx, `❌ @${name} did not come back free (${JSON.stringify(res)}), so ARIES refused to claim it.`);
  await ctx.sock.setUsername(name);
  return plain(ctx, `✅ REAL CHANGE done: username set to @${name} (you typed claim confirm).\n📸 Screenshot Settings → your profile on the phone. If WhatsApp shows something else, tell Archie exactly what.`);
}

async function cmdAbout(ctx) {
  const args = ctx.args || [];
  if (String(args[0] || '').toLowerCase() === 'set') {
    const text = args.slice(1).join(' ').trim().slice(0, 139);
    if (!text) return plain(ctx, 'Usage: .abouttest set <text> — sets the NORMAL about line only.');
    await ctx.sock.updateProfileStatus(text);
    return plain(ctx, `✅ Normal about line set to "${text}". This is the old profile about, NOT a timed bubble. 📸 Screenshot your profile.`);
  }
  let current = '(not read)';
  try { const r = await ctx.sock.fetchStatus(meJid(ctx)); current = JSON.stringify(r).slice(0, 400); }
  catch (e) { current = `could not read: ${errorText(e)}`; }
  return plain(ctx, '🧪 About bubble / timed about: NOT in Baileys 7.2.4 — checked its types, there is no bubble or expiry API, only the normal about line. I will not fake one.\n'
    + `Your current about (raw): ${current}\n`
    + 'You can set the normal one with .abouttest set ✧ALMEER✧ — if your phone offers a timed bubble, set one there and tell Archie; a future Baileys may learn it.');
}

/* ------------------------------ Phase 3 ------------------------------- */

async function cmdComment(ctx) {
  const text = (ctx.args || []).join(' ').trim() || '✧ᴀʟᴍᴇᴇʀ✧ comment under this message';
  let target = quotedKey(ctx);
  let anchorNote = '';
  let secret = null;
  const store = ctx.sock.messageSecretStore;
  if (!target) {
    const anchor = await ctx.sock.sendMessage(ctx.chatId, { text: '✧ᴀʟᴍᴇᴇʀ✧ — comment test anchor. A comment should appear UNDER this message.' });
    if (!anchor || !anchor.key) throw new Error('no anchor message returned');
    target = { remoteJid: ctx.chatId, id: anchor.key.id, fromMe: true };
    secret = anchor.message && anchor.message.messageContextInfo
      && anchor.message.messageContextInfo.messageSecret;
    anchorNote = ' (anchor posted first, since you did not reply to a message)';
  }
  if (!secret && store && typeof store.get === 'function') {
    const parent = await store.get(target).catch(() => null);
    secret = parent && parent.messageSecret;
  }
  const b = baileys();
  secret = typeof b.toMessageSecretBytes === 'function' ? b.toMessageSecretBytes(secret) : secret;
  if (!secret || secret.length !== 32) {
    return plain(ctx, '🧪❌ No 32-byte message secret for that message, so an encrypted comment is impossible — nothing fake sent.\n'
      + 'Why: ARIES only has secrets for messages it sent or received while online on this Baileys. '
      + 'Try .commenttest with no reply (it posts its own anchor), or reply to a fresh message that arrived after this deploy.');
  }
  const me = meJid(ctx);
  const originalSender = target.fromMe ? me : (target.participant || ctx.chatId);
  const plaintext = b.proto.Message.encode({
    messageContextInfo: { messageSecret: crypto.randomBytes(32) },
    commentMessage: { message: { conversation: text }, targetMessageKey: target },
  }).finish();
  const iv = crypto.randomBytes(12);
  const encPayload = b.messageSecretCrypto.encryptAddon(plaintext, secret, iv, target.id,
    { originalSender, addonSender: me }, 'Enc Comment');
  const msg = await raw(ctx, ctx.chatId, {
    messageContextInfo: { messageSecret: crypto.randomBytes(32) },
    encCommentMessage: { targetMessageKey: target, encPayload, encIv: iv },
  });
  return plain(ctx, `🧪 EXPERIMENT — encrypted comment sent${anchorNote}, id ${msg.key.id}, under message ${target.id}.\n`
    + 'Real Baileys 7.2.4 addon crypto ("Enc Comment"), but Baileys only documents RECEIVING comments; the send shape is the mirror of what it decrypts.\n'
    + '📸 Screenshot both phones: a comment/reply count under the message is the pass; nothing visible = WhatsApp or the app ignored it.');
}

async function cmdThread(ctx) {
  const target = quotedKey(ctx);
  if (!target) return plain(ctx, '🧪 Reply to a message with .threadtest — ARIES sends a reply carrying a VIEW_REPLIES thread id for that message.');
  const text = (ctx.args || []).join(' ').trim() || '✧ᴀʟᴍᴇᴇʀ✧ threaded reply test';
  const msg = await raw(ctx, ctx.chatId, {
    messageContextInfo: { messageSecret: crypto.randomBytes(32), threadId: [{ threadType: 1, threadKey: target }] },
    extendedTextMessage: {
      text,
      contextInfo: { stanzaId: target.id, participant: target.participant, quotedMessage: (ctx.quoted && ctx.quoted.message) || { conversation: '' } },
    },
  });
  return plain(ctx, `🧪 EXPERIMENT — threaded reply sent, id ${msg.key.id} (threadType VIEW_REPLIES=1, real proto).\n`
    + '📸 Screenshot: does the original gain a "view replies" / thread entry, or is this just a normal quoted reply? Both are answers.');
}

async function cmdWebview(ctx) {
  const url = httpsUrl((ctx.args || [])[0] || '');
  if (!url) return plain(ctx, '🧪 Usage: .webviewtest https://a-site-you-trust\nLONG SHOT: open_webview is not a typed Baileys button; the parameters below are guessed and labelled guessed.');
  const sent = await ctx.sock.sendMessage(ctx.chatId, {
    interactive: {
      body: '✧ᴀʟᴍᴇᴇʀ✧ — webview long shot', footer: 'ARIES MD 1.0.26',
      nativeFlow: { buttons: [{ name: 'open_webview', params: { display_text: 'Open', url, id: 'lab_webview' } }] },
    },
  });
  return plain(ctx, `🧪 LONG SHOT sent (${url}), id ${sentId(sent)}. open_webview + these params are GUESSED — WhatsApp will most likely show nothing or a dead button.\n📸 Screenshot whatever arrives. A working in-WhatsApp page would be a genuine discovery.`);
}

async function peerProtocol(ctx, protocolMessage) {
  const me = meJid(ctx);
  if (!me) throw new Error('own JID unknown');
  return raw(ctx, me, { protocolMessage }, {
    additionalAttributes: { category: 'peer', push_priority: 'high_force' },
    additionalNodes: [{ tag: 'meta', attrs: { appdata: 'default' } }],
  });
}

async function cmdDraft(ctx) {
  const args = ctx.args || [];
  const mode = String(args[0] || '').toLowerCase();
  const clearing = mode === 'clear';
  const chatJid = mode === 'self' || clearing && String(args[1] || '').toLowerCase() === 'self'
    ? meJid(ctx) : ctx.chatId;
  const text = args.filter((a) => !['clear', 'self'].includes(String(a).toLowerCase())).join(' ').trim()
    || '✧ᴀʟᴍᴇᴇʀ✧ draft from ARIES — edit me';
  const msg = await peerProtocol(ctx, {
    type: 45, // DRAFT_MESSAGE_SYNC
    draftMessageSync: clearing
      ? { chatJid, action: 2, clearReason: 1, editTimestampMs: Date.now() }
      : { chatJid, action: 1, editTimestampMs: Date.now(), draft: { conversation: text } },
  });
  return plain(ctx, clearing
    ? `🧪 EXPERIMENT — draft CLEAR synced for ${chatJid === meJid(ctx) ? 'your own chat' : 'this chat'}, id ${msg.key.id}. 📸 Screenshot the chat box on your phone.`
    : `🧪 EXPERIMENT — draft synced to your own devices for ${chatJid === meJid(ctx) ? 'your own chat' : 'THIS chat'}, id ${msg.key.id}: "${text}"\n`
      + '⚠️ Peer message to YOU only — the other person should see nothing, but test in your own/test chat first (.drafttest self is safest).\n'
      + '📸 Screenshot your phone chat list / chat box: text waiting in the box is the pass. Undo: .drafttest clear');
}

async function cmdTheme(ctx) {
  const clearing = String((ctx.args || [])[0] || '').toLowerCase() === 'clear';
  const setting = clearing
    ? { settingTimestampMs: Date.now(), clearTheme: true }
    : { settingTimestampMs: Date.now(), colorSchemeId: 'almeer-violet',
        solidColor: { backgroundLightArgb: argb('#EDE9FE'), backgroundDarkArgb: argb('#2E1065'),
          isDoodleEnabled: false } };
  const msg = await raw(ctx, ctx.chatId, { protocolMessage: { type: 34, chatThemeSetting: setting } });
  return plain(ctx, `🧪 EXPERIMENT / REAL CHANGE — ${clearing ? 'theme clear' : 'ALMEER violet solid theme (#2E1065 dark / #EDE9FE light)'} sent to this chat, id ${msg.key.id} (ProtocolMessage type 34, real proto).\n`
    + '⚠️ Chat themes can be SHARED: the other side may see a system line or the colour. Test chat first.\n'
    + '📸 Screenshot this chat background on both phones. Undo: .almeertheme clear');
}

async function cmdStickerReact(ctx) {
  const target = quotedKey(ctx);
  if (!target) return plain(ctx, '🧪 Reply to a message with .stickerreact — ARIES attaches the shield sticker to it (STICKER_ANNOTATION).');
  const sent = await ctx.sock.sendMessage(ctx.chatId, {
    sticker: asset('almeer-shield.webp'),
    association: { type: 'STICKER_ANNOTATION', parent: target },
  });
  return plain(ctx, `🧪 EXPERIMENT — shield sticker sent as an annotation on ${target.id}, id ${sentId(sent)}.\n`
    + 'Baileys notes WhatsApp Web only RECEIVES this type, so the phone may show it stuck on the message, as a loose sticker, or not at all.\n📸 Screenshot both phones.');
}

async function cmdTable(ctx) {
  const msg = await raw(ctx, ctx.chatId, {
    richResponseMessage: {
      messageType: 1,
      submessages: [
        { messageType: 2, messageText: '✧ᴀʟᴍᴇᴇʀ✧ — ARIES MD table test (from ALMEER, not Meta AI)' },
        { messageType: 4, tableMetadata: { title: 'ARIES', rows: [
          { items: ['Bot', 'Job', 'Baileys'], isHeading: true },
          { items: ['ARIES', 'Prototype', '7.2.4'] },
          { items: ['RIOT', 'Main bot', '7.2.0'] },
        ] } },
        { messageType: 5, codeMetadata: { codeLanguage: 'javascript',
          codeBlocks: [{ codeContent: "console.log('✧ALMEER✧');" }] } },
      ],
    },
  });
  return plain(ctx, `🧪 EXPERIMENT — BARE rich response (text + table + code) sent, id ${msg.key.id}.\n`
    + 'No Meta AI envelope, no AI branding, nothing pretending to be Meta AI — which is also why WhatsApp may refuse to render it for a normal account.\n'
    + '📸 Screenshot: real table = huge pass; plain text or nothing = the shape is gated.');
}

async function cmdVoText(ctx) {
  const text = (ctx.args || []).join(' ').trim() || '✧ᴀʟᴍᴇᴇʀ✧ view-once text test — can you open this once?';
  const msg = await raw(ctx, ctx.chatId, { extendedTextMessage: { text, viewOnce: true } });
  return plain(ctx, `🧪 EXPERIMENT — view-once TEXT sent, id ${msg.key.id} (extendedTextMessage.viewOnce, real proto).\n📸 Screenshot the other phone before and after opening. If it shows as plain readable text, the flag is ignored — do not trust it for secrets either way.`);
}

async function cmdSpoiler(ctx) {
  const args = ctx.args || [];
  const wrapper = String(args[0] || '').toLowerCase() === 'wrapper';
  const text = (wrapper ? args.slice(1) : args).join(' ').trim() || '✧ᴀʟᴍᴇᴇʀ✧ spoiler secret';
  const content = wrapper
    ? { spoilerMessage: { message: { conversation: text } } }
    : { extendedTextMessage: { text, contextInfo: { isSpoiler: true } } };
  const msg = await raw(ctx, ctx.chatId, content);
  return plain(ctx, `🧪 EXPERIMENT — spoiler (${wrapper ? 'spoilerMessage wrapper' : 'contextInfo.isSpoiler'}) sent, id ${msg.key.id}.\n`
    + `📸 Screenshot before tapping. Plain text? Try the other shape once: ${wrapper ? '.spoilertest' : '.spoilertest wrapper'}`);
}

async function cmdAfterRead(ctx) {
  const args = ctx.args || [];
  const secs = Math.min(86400, Math.max(5, Number(args[0]) || 30));
  const text = (Number(args[0]) ? args.slice(1) : args).join(' ').trim()
    || `✧ᴀʟᴍᴇᴇʀ✧ — this should vanish ${secs}s after you read it`;
  const msg = await raw(ctx, ctx.chatId, {
    extendedTextMessage: { text, contextInfo: { afterReadDuration: secs } },
  });
  return plain(ctx, `🧪 EXPERIMENT — after-read message sent (${secs}s), id ${msg.key.id}.\n📸 Screenshot the other phone on reading and again after ${secs}s. Still there = ignored; never trust it for real secrets.`);
}

async function cmdPtv(ctx) {
  const q = ctx.quoted && ctx.quoted.message;
  let video = asset('almeer-ptv.mp4'); let note = 'generated 3s shield clip';
  if (q && q.videoMessage && !q.videoMessage.viewOnce && ctx.sock.downloadMediaMessage) {
    try {
      const buf = await ctx.sock.downloadMediaMessage(
        { key: { remoteJid: ctx.chatId, id: ctx.quoted.stanzaId, participant: ctx.quoted.participant }, message: q }, 'buffer');
      if (buf && buf.length) { video = Buffer.from(buf); note = 'your quoted video'; }
    } catch { note = 'generated shield clip (quoted video would not download)'; }
  }
  const sent = await ctx.sock.sendMessage(ctx.chatId, { video, ptv: true, mimetype: 'video/mp4' });
  return plain(ctx, `🧪 SAFE-ish — round video note (ptv) sent from ${note}, id ${sentId(sent)}.\n📸 Screenshot: round bubble is the pass; normal rectangle = WhatsApp flattened it (long/non-square clips often do).`);
}

async function cmdAll(ctx) {
  if (!isGroup(ctx)) return plain(ctx, '❌ .all only works in a group. Nothing sent.');
  const args = ctx.args || [];
  if (String(args[0] || '').toLowerCase() !== 'confirm') {
    return plain(ctx, '⚠️ .all is WhatsApp\'s NATIVE mention-everyone: it can alert even MUTED members, and overuse gets numbers reported.\n'
      + 'Nothing sent. If you mean it, in a group that expects it: .all confirm <your message>');
  }
  const text = args.slice(1).join(' ').trim() || '✧ᴀʟᴍᴇᴇʀ✧';
  const sent = await ctx.sock.sendMessage(ctx.chatId, { text: `@all ${text}`, mentionAll: true });
  return plain(ctx, `🧪 REAL — native mention-all sent, id ${sentId(sent)}. 📸 Ask a muted member whether they were alerted; that is the whole test.`);
}

async function cmdStatusSticker(ctx) {
  const args = ctx.args || [];
  const extra = phoneJid(args[0]);
  if (!extra) return plain(ctx, '🧪 Usage: .statussticker 2547XXXXXXXX [https://url] — one explicit test number, never all contacts.');
  const url = httpsUrl(args[1] || 'https://www.whatsapp.com') || 'https://www.whatsapp.com';
  const aud = statusAudience(ctx, extra);
  if (!aud) return plain(ctx, '❌ Own number unknown; nothing sent.');
  if (!ctx.sock.waUploadToServer) return plain(ctx, '❌ Socket has no waUploadToServer, so the status image cannot be prepared with annotations.');
  const { prepareWAMessageMedia } = baileys();
  const prepared = await prepareWAMessageMedia(
    { image: asset('almeer-status.jpg'), caption: '✧ᴀʟᴍᴇᴇʀ✧ — tap the sticker' },
    { upload: ctx.sock.waUploadToServer, jid: 'status@broadcast' });
  if (!prepared.imageMessage) throw new Error('media preparation returned no imageMessage');
  prepared.imageMessage.interactiveAnnotations = [{
    polygonVertices: [{ x: 0.2, y: 0.68 }, { x: 0.8, y: 0.68 }, { x: 0.8, y: 0.82 }, { x: 0.2, y: 0.82 }],
    embeddedAction: true, shouldSkipConfirmation: false,
    tapAction: { title: '✧ALMEER✧', tapUrl: url },
  }];
  const msg = await raw(ctx, 'status@broadcast', prepared, { statusJidList: aud.list });
  return plain(ctx, `🧪 EXPERIMENT — tappable status annotation sent, ${aud.note}, id ${msg.key.id}, tap → ${url}\n`
    + 'Honest: interactiveAnnotations/tapAction are real proto; the 0-1 polygon coordinates are the likely scale, not proven.\n'
    + '📸 Screenshot the test phone status, then tap the lower third.');
}

async function cmdA2ui(ctx) {
  labCapture.setEnabled(true);
  return plain(ctx, '🧪 A2UI / Bloks widget: CAPTURE ONLY, nothing sent — on purpose.\n'
    + 'The proto field exists (interactiveMessage.bloksWidget) but its data is an opaque server-built blob. Inventing bytes would prove nothing and could look like a broken fake.\n'
    + '✅ Capture ON. If a business/Meta AI chat sends you a widget card, open it, wait seconds, then .labcapture show and send Archie the shape (secrets are stripped). Nothing kept = it is not delivered to this linked device.');
}

/* ------------------------------ Phase 5 ------------------------------- */

async function rawPoll(ctx, jid, poll, variant, opts) {
  const field = variant === 'v3' ? 'pollCreationMessageV3' : 'pollCreationMessageV5';
  return raw(ctx, jid, {
    messageContextInfo: { messageSecret: crypto.randomBytes(32) },
    [field]: { selectableOptionsCount: 1, pollContentType: 1, ...poll },
  }, { additionalNodes: [{ tag: 'meta', attrs: { polltype: 'creation' } }], ...(opts || {}) });
}
const QUIZ = {
  name: '✧ᴀʟᴍᴇᴇʀ✧ QUIZ — capital of Kenya?', pollType: 1,
  options: ['Mombasa', 'Nairobi', 'Kisumu'].map((optionName) => ({ optionName })),
  correctAnswer: { optionName: 'Nairobi' },
};

async function cmdQuiz(ctx) {
  const v3 = String((ctx.args || [])[0] || '').toLowerCase() === 'v3';
  const msg = await rawPoll(ctx, ctx.chatId, QUIZ, v3 ? 'v3' : 'v5');
  return plain(ctx, `🧪 EXPERIMENT — QUIZ poll sent (${v3 ? 'V3' : 'V5'}, PollType QUIZ=1, correctAnswer Nairobi), id ${msg.key.id}.\n`
    + `📸 Screenshot, then vote WRONG on the second phone: does WhatsApp mark it wrong / reveal the answer? Plain poll? Try ${v3 ? '.quiztest' : '.quiztest v3'} once.`);
}

async function cmdChannelQuiz(ctx) {
  const jid = String((ctx.args || [])[0] || '');
  if (!jid.endsWith('@newsletter')) {
    return plain(ctx, '🧪 Usage: .channelquiz <channel JID ending @newsletter> [v3]\nYou must be an admin of that channel. This posts to real followers — use your test channel.');
  }
  const v3 = String((ctx.args || [])[1] || '').toLowerCase() === 'v3';
  const msg = await rawPoll(ctx, jid, QUIZ, v3 ? 'v3' : 'v5');
  return plain(ctx, `🧪 EXPERIMENT — channel QUIZ sent to ${jid} (${v3 ? 'V3' : 'V5'}), id ${msg.key.id}.\n📸 Screenshot the channel as a follower, vote wrong, screenshot the result. Delete the post after if it was only a test.`);
}

async function cmdPollTest(ctx) {
  const mode = String((ctx.args || [])[0] || '').toLowerCase();
  const base = { name: `✧ᴀʟᴍᴇᴇʀ✧ poll test — ${mode || '?'}`, pollType: 0,
    options: ['Violet', 'Teal', 'Ember'].map((optionName) => ({ optionName })) };
  const shapes = {
    anon: { hideParticipantName: true },
    deadline: { endTime: Date.now() + 10 * 60000 },
    addoption: { allowAddOption: true },
    shuffle: { shuffleOptions: true },
  };
  if (!shapes[mode]) return plain(ctx, '🧪 Usage: .polltest anon|deadline|addoption|shuffle\nOne real proto flag at a time, so the screenshot proves one thing.');
  const msg = await rawPoll(ctx, ctx.chatId, { ...base, ...shapes[mode] }, 'v5');
  const notes = {
    anon: '⚠️ hideParticipantName is NOT true anonymity: WhatsApp and possibly the poll creator may still know. Never promise people an anonymous vote from this.',
    deadline: 'endTime = 10 minutes from now, sent in milliseconds (the unit is not documented in Baileys). Check whether voting really closes.',
    addoption: 'Look for an "add option" entry on the second phone.',
    shuffle: 'Compare option order on two phones.',
  };
  return plain(ctx, `🧪 EXPERIMENT — .polltest ${mode} sent (V5), id ${msg.key.id}.\n${notes[mode]}\n📸 Screenshot both phones, vote, screenshot again.`);
}

async function cmdCommunity(ctx) {
  const args = ctx.args || [];
  if (String(args[0] || '').toLowerCase() !== 'confirm') {
    return plain(ctx, '⚠️ REAL CHANGE: .communitytest creates a REAL WhatsApp community on your account. It is hard to fully undo, every run makes ANOTHER duplicate, and it may notify nobody but will sit in your chats.\n'
      + 'Nothing created. Only if you want one: .communitytest confirm [name]');
  }
  const name = args.slice(1).join(' ').trim() || '✧ALMEER✧';
  const meta = await ctx.sock.communityCreate(name, 'ARIES MD 1.0.26 community test. Delete/leave it on the phone if unwanted.');
  const jid = meta && (meta.id || meta.jid);
  if (jid && ctx.db && ctx.db.setValue) { try { ctx.db.setValue('labCommunityJid', jid); } catch { /* note only */ } }
  return plain(ctx, `🧪 REAL — community "${name}" created, jid ${jid || JSON.stringify(meta).slice(0, 300)}\n`
    + 'Nobody was invited. 📸 Screenshot Communities on your phone. Next, only if you want it: .communitygroup confirm');
}

async function cmdCommunityGroup(ctx) {
  const args = ctx.args || [];
  if (String(args[0] || '').toLowerCase() !== 'confirm') {
    return plain(ctx, '⚠️ REAL CHANGE: creates a real group inside the community from .communitytest (you only, nobody invited). Nothing done. .communitygroup confirm [name]');
  }
  const parent = ctx.db && ctx.db.getValue && ctx.db.getValue('labCommunityJid', null);
  if (!parent) return plain(ctx, '❌ No community recorded yet — run .communitytest confirm first (or it was created before a data wipe).');
  const name = args.slice(1).join(' ').trim() || '✧ALMEER✧ General';
  const meta = await ctx.sock.communityCreateGroup(name, [], parent);
  return plain(ctx, `🧪 REAL — community group "${name}" created inside ${parent}, jid ${(meta && (meta.id || meta.jid)) || JSON.stringify(meta).slice(0, 300)}\n📸 Screenshot the community on your phone.`);
}

async function cmdEventCover(ctx) {
  const start = new Date(Date.now() + 24 * 3600 * 1000); start.setMinutes(0, 0, 0);
  const event = await ctx.sock.sendMessage(ctx.chatId, { event: {
    name: '✧ᴀʟᴍᴇᴇʀ✧ cover test', description: 'ARIES MD 1.0.26 — not a real event.',
    startDate: start, endDate: new Date(start.getTime() + 2 * 3600 * 1000),
  } });
  if (!event || !event.key) throw new Error('no event message returned');
  const cover = await ctx.sock.sendMessage(ctx.chatId, {
    image: asset('almeer-cover.jpg'), caption: '✧ᴀʟᴍᴇᴇʀ✧',
    association: { type: 'EVENT_COVER_IMAGE', parent: event },
  });
  return plain(ctx, `🧪 EXPERIMENT — event ${sentId(event)} + cover image ${sentId(cover)} (EVENT_COVER_IMAGE association).\n`
    + 'Baileys notes this type is absent from WhatsApp Web\'s own enum, so a loose picture under a plain event is likely.\n📸 Screenshot the event card opened.');
}

async function cmdEventLink(ctx) {
  labCapture.setEnabled(true);
  return plain(ctx, '🧪 Shareable event link: CAPTURE ONLY. Baileys 7.2.4 has no MEX schema for event share links, so ARIES cannot mint one and will not invent a URL.\n'
    + '✅ Capture ON. Make an event on your phone, use Share/copy link if WhatsApp offers it, and send Archie the link shape (you can hide the token). .labcapture show after.');
}

async function cmdJoinForm(ctx) {
  if (!isGroup(ctx)) return plain(ctx, '🧪 .joinform is a READ-ONLY probe — run it inside a group you admin. It changes nothing.');
  const out = ['🧪 Join form probe (read only, nothing changed)'];
  try {
    const meta = await ctx.sock.groupMetadata(ctx.chatId);
    out.push(`Group: ${meta.subject || '?'} · members ${(meta.participants || []).length} · join approval: ${meta.joinApprovalMode ?? '(not reported)'} · member add: ${meta.memberAddMode ?? '(not reported)'}`);
    const interesting = Object.keys(meta).filter((k) => /form|question|approval|membership|request/i.test(k));
    out.push(`Form-ish fields Baileys returned: ${interesting.length ? interesting.join(', ') : 'none'}`);
  } catch (e) { out.push(`Metadata error: ${errorText(e)}`); }
  try {
    const reqs = await ctx.sock.groupRequestParticipantsList(ctx.chatId);
    out.push(`Pending join requests: ${Array.isArray(reqs) ? reqs.length : JSON.stringify(reqs).slice(0, 200)}`);
  } catch (e) { out.push(`Requests error: ${errorText(e)}`); }
  labCapture.setEnabled(true);
  out.push('Honest: Baileys 7.2.4 has join-approval on/off but NO membership-form questions API, so ARIES cannot create or read a form. Capture is ON: if your phone can make a form, make one, have the second number request to join, then .labcapture show.');
  return plain(ctx, out.join('\n'));
}

const SHIELD = [
  ['last', 'updateLastSeenPrivacy', 'contacts', 'Last seen'],
  ['online', 'updateOnlinePrivacy', 'match_last_seen', 'Online'],
  ['profile', 'updateProfilePicturePrivacy', 'contacts', 'Profile photo'],
  ['groupadd', 'updateGroupsAddPrivacy', 'contacts', 'Who can add you to groups'],
];
async function cmdPrivacyShield(ctx) {
  const mode = String((ctx.args || [])[0] || 'status').toLowerCase();
  const now = await ctx.sock.fetchPrivacySettings(true);
  const show = (s) => SHIELD.map(([k, , , label]) => `• ${label}: ${s[k] ?? '(not reported)'}`).join('\n')
    + `\n• Status: ${s.status ?? '?'} · Read receipts: ${s.readreceipts ?? '?'} · Calls: ${s.calladd ?? '?'} (shield never touches these)`;
  if (mode === 'status' || !['on', 'off'].includes(mode)) {
    return plain(ctx, `🛡️ *Privacy shield — current settings*\n${show(now)}\n\n`
      + '.privacyshield on sets last seen / photo / group-add to CONTACTS and online to match last seen. '
      + 'It deliberately does NOT touch status, read receipts (your status diary and auto-view need them) or calls (that would break the call assistant), and never uses a blacklist.\n'
      + '.privacyshield off restores what was saved before "on".');
  }
  const done = []; const skipped = [];
  if (mode === 'on') {
    if (ctx.db && ctx.db.setValue) ctx.db.setValue('privacyShieldBefore', now);
    for (const [k, fn, value, label] of SHIELD) {
      try { await ctx.sock[fn](value); done.push(`${label}: ${now[k] ?? '?'} → ${value}`); }
      catch (e) { skipped.push(`${label}: ${errorText(e)}`); }
    }
  } else {
    const before = (ctx.db && ctx.db.getValue && ctx.db.getValue('privacyShieldBefore', null)) || {};
    for (const [k, fn, , label] of SHIELD) {
      const value = before[k] || 'all';
      if (value === 'contact_blacklist') { skipped.push(`${label}: was a custom blacklist — ARIES will not guess that list; set it on the phone`); continue; }
      try { await ctx.sock[fn](value); done.push(`${label}: ${now[k] ?? '?'} → ${value}`); }
      catch (e) { skipped.push(`${label}: ${errorText(e)}`); }
    }
  }
  let after = {};
  try { after = await ctx.sock.fetchPrivacySettings(true); } catch { /* reported below */ }
  return plain(ctx, `🛡️ Privacy shield ${mode.toUpperCase()} — real account change.\n${done.join('\n')}`
    + (skipped.length ? `\n⚠️ Not changed:\n${skipped.join('\n')}` : '')
    + `\n\nWhatsApp now reports:\n${show(after)}\n📸 Screenshot Settings → Privacy to confirm.`);
}

async function cmdLimitSharing(ctx) {
  const mode = String((ctx.args || [])[0] || '').toLowerCase();
  if (!['on', 'off'].includes(mode)) {
    return plain(ctx, '🧪 Usage: .limitsharing on|off — REAL per-chat change (advanced chat privacy / limit sharing). '
      + 'On can block exports, media auto-save and AI features in THIS chat for everyone, and WhatsApp may post a system line. Test chat first.');
  }
  const sent = await ctx.sock.sendMessage(ctx.chatId, { limitSharing: mode === 'on' });
  return plain(ctx, `🧪 REAL — limit sharing ${mode.toUpperCase()} sent for this chat, id ${sentId(sent)} (typed 7.2.4).\n📸 Screenshot the chat info / system line on both phones. Undo: .limitsharing ${mode === 'on' ? 'off' : 'on'}`);
}

async function cmdPhoneTest(ctx) {
  const args = ctx.args || [];
  const mode = String(args[0] || '').toLowerCase();
  if (mode === 'star') {
    const target = quotedKey(ctx);
    if (!target) return plain(ctx, '🧪 Reply to a message with .phonetest star (add "off" to unstar).');
    const on = String(args[1] || '').toLowerCase() !== 'off';
    await ctx.sock.chatModify({ star: { messages: [{ id: target.id, fromMe: !!target.fromMe }], star: on } }, ctx.chatId);
    return plain(ctx, `🧪 SAFE (typed chatModify) — message ${on ? 'STARRED' : 'unstarred'} on your account.\n📸 Screenshot Starred messages on your phone.`);
  }
  if (mode === 'list') {
    const deleting = String(args[1] || '').toLowerCase() === 'delete';
    const id = deleting ? String(args[2] || '') : String(Date.now());
    if (deleting && !id) return plain(ctx, 'Usage: .phonetest list delete <id from the create reply>');
    if (!ctx.sock.appPatch) return plain(ctx, '❌ Socket has no appPatch.');
    await ctx.sock.appPatch({
      syncAction: { labelEditAction: deleting
        ? { name: '✧ALMEER✧', deleted: true, type: 5 }
        : { name: '✧ALMEER✧', color: 5, deleted: false, isActive: true, type: 5, orderIndex: 99 } },
      index: ['label_edit', id], type: 'regular', apiVersion: 3, operation: 0, // SyncdOperation SET
    });
    return plain(ctx, deleting
      ? `🧪 EXPERIMENT — list delete patch sent for id ${id}. 📸 Screenshot your chat-list filters.`
      : `🧪 EXPERIMENT — custom list "✧ALMEER✧" patch sent (label CUSTOM=5, id ${id}).\n`
        + 'Baileys\' typed labels are business labels; consumer Lists may use more than this patch, so it may appear as a label, a list, or nothing.\n'
        + `📸 Screenshot chat-list filters. Undo: .phonetest list delete ${id}`);
  }
  return plain(ctx, '🧪 Usage: .phonetest star [off] (reply to a message) · .phonetest list · .phonetest list delete <id>');
}

async function cmdChannelOnly(ctx) {
  const args = ctx.args || [];
  const jid = String(args[0] || '');
  if (!jid.endsWith('@newsletter')) {
    return plain(ctx, '🧪 Usage: .channelonly <channel @newsletter JID> [text]\nPosts to real followers of a channel you admin — test channel first.');
  }
  const text = args.slice(1).join(' ').trim() || '✧ᴀʟᴍᴇᴇʀ✧ — subscriber-only test';
  const sent = await ctx.sock.sendMessage(jid, { text }, { newsletterSubscriberOnly: true });
  return plain(ctx, `🧪 SAFE-ish — subscriber-only flag sent with the post, id ${sentId(sent)} (typed 7.2.4 newsletterSubscriberOnly).\n`
    + '⚠️ Honest caveat: WhatsApp may only honour this for channels/accounts where the feature is rolled out, and previews may still leak. '
    + '📸 Screenshot as a follower AND as a non-follower if you can.');
}

async function cmdChannelPin(ctx) {
  return plain(ctx, '🧪 Channel pin: NOT in Baileys 7.2.4 — checked the socket types; there is chat pin and message pin-in-chat, but no newsletter/channel pin call. '
    + 'ARIES will not send a chat pin and call it a channel pin.\nPin it from your phone if WhatsApp offers it; if a future Baileys adds it, this becomes real.');
}

const FULL_LIST = [
  '🧪 *ARIES 1.0.26 FULL* — Baileys 7.2.4, owner only. Order: FULL-TEST-GUIDE.md',
  '', '— 7.2.4 new (safest) —',
  '.nativeschedule <min> <text> · .schedule nativetest', '.stickerpack · .soundsticker',
  '.usernamecheck <name> (check only) · .abouttest',
  '', '— Phase 4 AI —', '.summary [N] [sw|sheng|en] · .transcribe (reply to voice) · .tafsiri [sw|sheng|en] <text>',
  '', '— Phase 3 experiments —',
  '.commenttest · .threadtest · .tabletest · .votext · .spoilertest · .afterread · .ptvtest',
  '.stickerreact · .drafttest self · .almeertheme · .statussticker <number> · .webviewtest <url> · .a2uitest · .all confirm <text>',
  '', '— Phase 5 —',
  '.quiztest · .polltest anon|deadline|addoption|shuffle · .eventcover · .joinform · .phonetest star|list',
  '.channelquiz <jid> · .channelonly <jid> · .channelpin · .eventlink',
  '.privacyshield status|on|off · .limitsharing on|off · .communitytest confirm · .communitygroup confirm',
  '', 'Real-change commands ask for confirm or say so plainly. Screenshot everything — a refusal is a result.',
];
async function cmdFullLab(ctx) { return plain(ctx, FULL_LIST.join('\n')); }

const HANDLERS = {
  fulllab: cmdFullLab, nativeschedule: cmdNativeSchedule, stickerpack: cmdStickerPack,
  soundsticker: cmdSoundSticker, usernamecheck: cmdUsernameCheck, abouttest: cmdAbout,
  commenttest: cmdComment, threadtest: cmdThread, webviewtest: cmdWebview,
  drafttest: cmdDraft, almeertheme: cmdTheme, stickerreact: cmdStickerReact,
  tabletest: cmdTable, votext: cmdVoText, spoilertest: cmdSpoiler, afterread: cmdAfterRead,
  ptvtest: cmdPtv, all: cmdAll, statussticker: cmdStatusSticker, a2uitest: cmdA2ui,
  quiztest: cmdQuiz, channelquiz: cmdChannelQuiz, polltest: cmdPollTest,
  communitytest: cmdCommunity, communitygroup: cmdCommunityGroup, eventcover: cmdEventCover,
  eventlink: cmdEventLink, joinform: cmdJoinForm, privacyshield: cmdPrivacyShield,
  limitsharing: cmdLimitSharing, phonetest: cmdPhoneTest, channelonly: cmdChannelOnly,
  channelpin: cmdChannelPin,
};

module.exports = {
  name: 'full-lab',
  category: 'lab',
  commands: Object.keys(HANDLERS),
  aliases: {},
  description: 'Owner only. ARIES 1.0.26 FULL: Baileys 7.2.4 native schedule/sticker pack/sound sticker/usernames, Phase 3 comments/threads/themes/tables/spoilers, Phase 5 quizzes/communities/privacy. Start with .fulllab',
  ownerOnly: true,
  execute: async (ctx) => {
    const cmd = String(ctx.command || 'fulllab').toLowerCase();
    try { await (HANDLERS[cmd] || cmdFullLab)(ctx); } catch (err) {
      try {
        await plain(ctx, `🧪❌ .${cmd} was refused / failed.\nExact error: ${errorText(err)}\n`
          + 'Screenshot this — the exact refusal is the test result.');
      } catch { /* unreachable */ }
      if (ctx.logger && ctx.logger.error) { try { ctx.logger.error('lab', `.${cmd} failed: ${errorText(err)}`); } catch { /* ignore */ } }
    }
  },
  _internals: { nativeSchedule, quotedKey, argb, QUIZ, SHIELD, FULL_LIST },
};
