'use strict';
/**
 * ARIES MD 1.0.21 — CALLS (owner only, category "lab").
 *
 * The owner controls for lib/callAssistant.js:
 *   .addkey <key>            save a Groq API key (DM only, see below)
 *   .addkey status|remove
 *   .callassistant on|off|status|delay <0-30>|minutes <1-15>
 *   .callassistant audience everyone|contacts|allowlist
 *   .callallow <number> | list | remove <number>
 *   .callblock <number> | list | remove <number>   (.callunblock <number>)
 *   .calldiag
 *
 * .addkey safety, in order: the command message is deleted for everyone
 * FIRST (before anything else happens), groups are refused outright, the
 * answer is sent as a plain message that does NOT quote the command (a
 * quote would carry the key text inside it), and only "••••" + the last 4
 * characters are ever shown. The full key is never logged or echoed.
 */

const calls = require('../../lib/callAssistant');

const plain = (ctx, text) => ctx.reply(text, { plain: true });
const isGroupChat = (ctx) => !!ctx.isGroup || String(ctx.chatId || '').endsWith('@g.us');

async function addkey(ctx) {
  const args = ctx.args || [];
  const first = String(args[0] || '');
  const sub = first.toLowerCase();
  const carriesKey = !!first && sub !== 'status' && sub !== 'remove' && sub !== 'help';

  // Delete the command message before doing anything else with it.
  let deleted = false;
  if (carriesKey && ctx.msg && ctx.msg.key) {
    try {
      await ctx.sock.sendMessage(ctx.chatId, { delete: ctx.msg.key });
      deleted = true;
    } catch { deleted = false; }
  }
  // Never ctx.reply here: it quotes the command, and the quote would
  // contain the key. A bare send carries nothing.
  const say = async (text) => {
    try { await ctx.sock.sendMessage(ctx.chatId, { text }); } catch { /* nothing safer to fall back to */ }
  };

  if (isGroupChat(ctx)) {
    await say('🔐 .addkey only works in a private chat with yourself — never in a group.\n'
      + (carriesKey
        ? (deleted
          ? 'I deleted that message for everyone, and nothing was saved. If anyone saw it first, make a fresh key at console.groq.com before using it.'
          : '⚠️ I could NOT delete that message. Delete it for everyone right now, and make a fresh key at console.groq.com — treat that one as seen.')
        : 'Nothing was saved.'));
    return;
  }

  if (sub === 'status') {
    const info = calls.getKeyInfo();
    if (!info) {
      await say('🔑 No Groq key set. Calls will run plain voicemail.\nAdd one here in this private chat: .addkey <your key>');
      return;
    }
    const v = await calls.validateGroqKey(info.key);
    await say(`🔑 Groq key: ${calls.maskKey(info.key)} (${info.source === 'env' ? 'from the GROQ_API_KEY environment variable — that one wins over any saved key' : 'saved with .addkey'})\n`
      + (v.ok
        ? `✅ Validated: Groq accepted it. Calls will run the AI receptionist.${v.models ? `\n🧠 Models this key can use: chat ${v.models.chat || 'NONE'} · ears ${v.models.stt || 'NONE'}` : ''}`
        : `❌ NOT a working Groq key. ${v.message}\nCalls stay on voicemail until you add a real gsk_ key from console.groq.com.`));
    return;
  }

  if (sub === 'remove') {
    const removed = calls.removeSavedKey();
    const info = calls.getKeyInfo();
    await say([
      removed ? '🗑️ Saved Groq key removed.' : 'There was no saved key to remove.',
      info
        ? `⚠️ A key is still active from the GROQ_API_KEY environment variable (${calls.maskKey(info.key)}). Remove it on the host if you want voicemail mode.`
        : 'Calls are back to plain voicemail.',
    ].join('\n'));
    return;
  }

  if (!first || sub === 'help') {
    await say([
      '🔑 *.addkey* — give the call assistant its AI brain',
      '',
      '.addkey <key> — save a Groq key (free at console.groq.com)',
      '.addkey status — which key is active, masked',
      '.addkey remove — forget the saved key',
      '',
      'Only in this private chat. The message with the key is deleted for everyone the moment it arrives, and the key itself is never shown, logged, or put in the database.',
      'No key = voicemail. Key = AI receptionist that talks, then sends you the transcript.',
    ].join('\n'));
    return;
  }

  if (args.length !== 1 || !calls.looksLikeKey(first)) {
    await say('⚠️ That does not look like an API key (one token, no spaces, at least 20 characters). Nothing was saved'
      + (deleted ? ', and the message was deleted.' : '. Please delete that message yourself.'));
    return;
  }

  // Ask Groq first. A wrong-service or refused key is never saved as good
  // (that is exactly how a Grok key silently broke the AI in 1.0.16).
  const validation = await calls.validateGroqKey(first);
  if (!validation.ok) {
    await say([
      validation.status === 'unreachable'
        ? '⚠️ I could not check that key, so nothing was saved.'
        : '❌ That is not a working Groq key, so nothing was saved.',
      validation.message,
      'The right place: console.groq.com → API Keys → Create API Key. Groq keys start with gsk_. Grok (xAI, xai-…) is a different company and will never work here.',
      deleted ? 'Your message was deleted for everyone.' : '⚠️ Please delete that message yourself.',
    ].join('\n'));
    return;
  }

  try {
    calls.saveKey(first, validation);
  } catch (err) {
    await say(`⚠️ The key could not be saved on this host: ${err.message}\n`
      + 'You can set GROQ_API_KEY in the host environment instead — that works exactly the same.');
    return;
  }
  const info = calls.getKeyInfo();
  await say([
    `🔑 Key saved ${calls.maskKey(first)} — ✅ validated, Groq accepted it`,
    deleted ? 'The message with the key was deleted for everyone.' : '⚠️ I could not delete the message with the key — please delete it yourself now.',
    info && info.source === 'env'
      ? `Note: GROQ_API_KEY is also set on the host (${calls.maskKey(info.key)}) and that one wins.`
      : 'Calls will now run the AI receptionist.',
    validation.models
      ? `🧠 Models chosen from this key's own list: chat ${validation.models.chat || 'NONE LISTED'} · ears ${validation.models.stt || 'NONE LISTED'}${validation.models.chatFallbacks && validation.models.chatFallbacks.length ? ` (backup: ${validation.models.chatFallbacks[0]})` : ''}`
      : '🧠 Models will be discovered from this key at the next call.',
    'Next: .callallow <number>, then .callassistant on',
  ].join('\n'));
}

const audienceLines = (db) => [
  `📞 Who the assistant may answer: *${calls.audienceLabel(calls.getAudience(db))}*`,
  '',
  '• *allowlist* (the default) — only your .callallow numbers. Updating never switches this by itself.',
  '• *contacts* — numbers the bot really knows, plus the allowlist.',
  '• *everyone* — any 1:1 voice or video caller, even a stranger, even a hidden number.',
  '',
  `⚠️ Contacts, honestly: ${calls.CONTACTS_SOURCE_TEXT}. The bot knows ${calls.knownNumberSet(db).size} number(s) right now — .calldiag shows it.`,
  'In every mode: group calls are never answered, .callblock numbers are left ringing, your phone rings first for the delay, one call at a time, about 3 minutes, she says she is ALMEER\'s AI assistant, and contacts/everyone callers first hear that the call is recorded and transcribed. A hidden (LID) number cannot be matched against the blocklist — WhatsApp hid it.',
  'Free Groq is guarded: near ~90 counted AI turns in a Nairobi day, or after a Groq 429, later calls take voicemail and you are told once.',
  '',
  'Change it: .callassistant audience everyone',
  'Or: .callassistant audience contacts · .callassistant audience allowlist',
];

async function audienceCommand(ctx) {
  const raw = (ctx.args || [])[1];
  if (raw === undefined) { await plain(ctx, audienceLines(ctx.db).join('\n')); return; }
  const saved = calls.setAudience(ctx.db, raw);
  if (!saved) {
    await plain(ctx, '⚠️ Choose one: .callassistant audience everyone | contacts | allowlist');
    return;
  }
  const on = calls.isEnabled(ctx.db);
  const lines = [`✅ Audience set to *${saved}* — ${calls.audienceLabel(saved)}.`];
  if (saved === 'everyone') {
    lines.push('Any 1:1 voice or video caller will be answered after your delay — strangers and hidden (LID) numbers included. Group calls and .callblock numbers still ring on your phone, never rejected. She identifies as ALMEER\'s AI assistant, callers hear the recording notice first, calls stay about 3 minutes, and private details about you are never revealed.',
      '⚠️ Two honest limits: a hidden number cannot be blocklisted (WhatsApp hid it), and free Groq is roughly ~100 AI turns a day — near the guard, later calls take voicemail and you get one DM.');
  } else if (saved === 'contacts') {
    lines.push(`⚠️ Contacts means ${calls.CONTACTS_SOURCE_TEXT}.`,
      `The bot knows ${calls.knownNumberSet(ctx.db, ctx.sock).size} number(s) right now. If someone you expect is not answered, .callallow their number or have them message you once in a 1:1 chat.`);
  } else {
    lines.push('Only your .callallow numbers, exactly like before. Everyone else rings on your phone.');
  }
  lines.push(on ? 'The assistant is ON, so this applies from the next call.'
    : '⚠️ The assistant is still OFF — turn it on with .callassistant on');
  await plain(ctx, lines.join('\n'));
}

async function callassistant(ctx) {
  const sub = String((ctx.args || [])[0] || 'status').toLowerCase();
  if (sub === 'audience' || sub === 'who') return audienceCommand(ctx);
  if (sub === 'delay') {
    const raw = (ctx.args || [])[1];
    if (raw === undefined) {
      await plain(ctx, `📞 Answer delay: *${calls.getAnswerDelay(ctx.db)} seconds*.\n`
        + 'Your phone rings first for that long. If you answer or decline, the bot stands down and never takes the call.\n'
        + 'Change it: .callassistant delay 2  (0 = instant, up to 30)');
      return;
    }
    const saved = calls.setAnswerDelay(ctx.db, raw);
    await plain(ctx, saved === null
      ? '⚠️ Give seconds between 0 and 30. Example: .callassistant delay 3'
      : `✅ Answer delay set to *${saved} seconds*.\n`
        + (saved === 0
          ? 'The bot answers calls in your audience instantly — you will barely see it ring.'
          : `Your phone rings ${saved}s first. Answer it yourself in that window and the bot never touches it; leave it and the assistant picks up.`));
    return;
  }
  if (sub === 'minutes') {
    const raw = (ctx.args || [])[1];
    if (raw === undefined) {
      await plain(ctx, `📞 AI call length: *about ${calls.getCallMinutes(ctx.db)} minutes*, up to 20 AI turns.\n`
        + '3 minutes is the default. She asks name, message and one key detail, confirms, asks "anything else?" once, and closes warmly on okay/sawa/hapana or a short silence — the caller never has to say bye. About 30s before the limit she wraps up, and the limit itself closes between exchanges, never mid-sentence.\n'
        + 'Change it: .callassistant minutes 10  (1 to 15)');
      return;
    }
    const saved = calls.setCallMinutes(ctx.db, raw);
    await plain(ctx, saved === null
      ? '⚠️ Give whole minutes between 1 and 15. Example: .callassistant minutes 10'
      : `✅ AI calls may now run *about ${saved} minutes* (up to 20 turns). The limit is checked between exchanges, so nobody is cut off mid-sentence.`);
    return;
  }
  if (sub === 'on' || sub === 'off') {
    calls.setEnabled(ctx.db, sub === 'on');
    if (sub === 'off') {
      await plain(ctx, '📞 Call assistant OFF. Every call rings on your phone exactly like normal.');
      return;
    }
    const list = calls.getAllowlist(ctx.db);
    const info = calls.getKeyInfo();
    await plain(ctx, [
      '📞 Call assistant ON.',
      `Mode: ${info ? 'AI receptionist (Groq key set)' : 'voicemail (no Groq key — .addkey adds the AI)'}`,
      `Audience: ${calls.audienceLabel(calls.getAudience(ctx.db))} (.callassistant audience everyone|contacts|allowlist)`,
      calls.getAudience(ctx.db) === 'allowlist'
        ? (list.length
          ? `Answering only: ${list.map((d) => `+${d}`).join(', ')}`
          : '⚠️ The allowlist is empty, so NOBODY will be answered yet. Add a number: .callallow 2547XXXXXXXX — or open it up: .callassistant audience everyone')
        : `Blocklist: ${calls.getBlocklist(ctx.db).length} number(s) left ringing in every mode (.callblock <number>). Known contacts: ${calls.knownNumberSet(ctx.db, ctx.sock).size}.`, 
      `Answer delay: ${calls.getAnswerDelay(ctx.db)}s — your phone rings first; answer it yourself and the bot stands down.`,
      `AI conversation: up to 20 turns / about ${calls.getCallMinutes(ctx.db)} minutes (3 by default; .callassistant minutes <1-15>). A complete message earns one "anything else?", then okay/sawa or a short silence closes it warmly — the model itself can never hang up.`,
      'Video calls are answered with the ALMEER logo, no camera. Anyone outside the audience, blocked numbers and group calls are left ringing — never rejected. Calls YOU make are never touched.',
      'Check the host can really do calls with .calldiag before the first test.',
    ].join('\n'));
    return;
  }
  const list = calls.getAllowlist(ctx.db);
  const info = calls.getKeyInfo();
  await plain(ctx, [
    `📞 Call assistant: ${calls.isEnabled(ctx.db) ? '🟢 ON' : '⚪ OFF'}`,
    `Mode: ${info ? `AI receptionist (key ${calls.maskKey(info.key)})` : 'voicemail (no Groq key)'}`,
    `Audience: ${calls.audienceLabel(calls.getAudience(ctx.db))}`,
    `Allowlist: ${list.length ? list.map((d) => `+${d}`).join(', ') : 'empty'} · blocklist: ${calls.getBlocklist(ctx.db).length} · known contacts: ${calls.knownNumberSet(ctx.db, ctx.sock).size}`,
    (() => { const u = calls.getDailyUsage(ctx.db); const q = calls.quotaState(ctx.db);
      return `Today (Nairobi): ${u.aiCalls} AI call(s) · ${u.voicemailCalls} voicemail · ${u.aiTurns}/${q.limit} AI turns${q.exhausted ? ' — AI paused until midnight, voicemail only' : ''}`; })(),
    `Answer delay: ${calls.getAnswerDelay(ctx.db)}s (.callassistant delay <0-30>) · video: ALMEER logo, no camera`,
    `AI length: up to 20 turns / about ${calls.getCallMinutes(ctx.db)} minutes (.callassistant minutes <1-15>)`,
    '',
    '.callassistant on|off|audience everyone|contacts|allowlist|delay|minutes',
    '.callallow <number> · .callblock <number> · .callblock list · .callblock remove <number>',
    '.addkey <key> (private chat only) · .calldiag',
  ].join('\n'));
}

async function callallow(ctx) {
  const args = ctx.args || [];
  const sub = String(args[0] || 'list').toLowerCase();
  if (sub === 'list') {
    const list = calls.getAllowlist(ctx.db);
    await plain(ctx, list.length
      ? `📞 *Numbers the assistant may answer*\n${list.map((d, i) => `${i + 1}. +${d}`).join('\n')}\n\nEveryone else rings on your phone like normal.`
      : '📞 The call allowlist is empty — nobody is answered.\nAdd one with the full country code: .callallow 2547XXXXXXXX');
    return;
  }
  if (sub === 'remove' || sub === 'del' || sub === 'delete') {
    const digits = calls.normaliseNumber(args[1]);
    if (!digits) {
      await plain(ctx, 'Usage: .callallow remove 2547XXXXXXXX (full country code, no leading 0)');
      return;
    }
    const before = calls.getAllowlist(ctx.db);
    const list = calls.removeAllowed(ctx.db, digits);
    await plain(ctx, before.includes(digits)
      ? `🗑️ +${digits} removed. Their calls ring on your phone again. (${list.length} number(s) left)`
      : `+${digits} was not on the allowlist.`);
    return;
  }
  const digits = calls.normaliseNumber(args[0]);
  if (!digits) {
    await plain(ctx, [
      '⚠️ Give the full number with its country code, no leading 0.',
      'Example: .callallow 2547XXXXXXXX',
      'A local 07… number can never match the number WhatsApp shows for a caller, so it is refused rather than saved as a dead entry.',
    ].join('\n'));
    return;
  }
  const before = calls.getAllowlist(ctx.db);
  const list = calls.addAllowed(ctx.db, digits);
  await plain(ctx, before.includes(digits)
    ? `+${digits} is already on the allowlist.`
    : `✅ +${digits} added (${list.length} number(s)).\n`
      + (calls.isEnabled(ctx.db)
        ? 'The assistant is ON, so their voice and video calls will be answered after the delay.'
        : 'The assistant is still OFF — turn it on with .callassistant on'));
}

async function callblock(ctx) {
  const args = ctx.args || [];
  // .callunblock <number> is the same door, remove implied.
  if (ctx.command === 'callunblock') {
    return callblock({ ...ctx, command: 'callblock', args: ['remove', ...args] });
  }
  const sub = String(args[0] || 'list').toLowerCase();
  if (sub === 'list') {
    const list = calls.getBlocklist(ctx.db);
    await plain(ctx, list.length
      ? `🚫 *Numbers the assistant will never answer*\n${list.map((d, i) => `${i + 1}. +${d}`).join('\n')}\n\nThey ring on your phone like normal in EVERY audience mode — never rejected, never answered. Remove one: .callblock remove <number>`
      : '🚫 The call blocklist is empty.\nBlock a number in every mode: .callblock 2547XXXXXXXX');
    return;
  }
  if (sub === 'remove' || sub === 'del' || sub === 'delete' || sub === 'unblock') {
    const digits = calls.normaliseNumber(args[1]);
    if (!digits) {
      await plain(ctx, 'Usage: .callblock remove 2547XXXXXXXX (full country code, no leading 0)');
      return;
    }
    const before = calls.getBlocklist(ctx.db);
    const list = calls.removeBlocked(ctx.db, digits);
    await plain(ctx, before.includes(digits)
      ? `✅ +${digits} unblocked. Whether they are answered now depends on your audience (${calls.getAudience(ctx.db)}). (${list.length} blocked number(s) left)`
      : `+${digits} was not on the blocklist.`);
    return;
  }
  const digits = calls.normaliseNumber(args[0]);
  if (!digits) {
    await plain(ctx, [
      '⚠️ Give the full number with its country code, no leading 0.',
      'Example: .callblock 2547XXXXXXXX',
      'A local 07… number can never match the number WhatsApp shows for a caller, so it is refused rather than saved as a dead entry.',
    ].join('\n'));
    return;
  }
  const before = calls.getBlocklist(ctx.db);
  const list = calls.addBlocked(ctx.db, digits);
  await plain(ctx, before.includes(digits)
    ? `+${digits} is already blocked.`
    : `🚫 +${digits} blocked (${list.length} number(s)). Their calls ring on your phone like normal in every mode — the blocklist beats everyone, contacts and the allowlist, and the call is never rejected for them to see.`
      + (calls.getAllowlist(ctx.db).includes(digits)
        ? '\nNote: they are also on your .callallow list; the block wins until you .callblock remove them.' : ''));
}

module.exports = {
  name: 'calls',
  category: 'lab',
  commands: ['addkey', 'callassistant', 'callallow', 'callblock', 'calldiag'],
  aliases: { callunblock: 'callblock' },
  description: 'Owner only. WhatsApp voice and video call assistant (ALMEER logo, no camera): voicemail, or an AI receptionist with a validated Groq key, for the allowlist, known contacts, or everyone. Usage: .calldiag · .addkey <key> · .callallow <number> · .callblock <number> · .callassistant on|off|audience everyone|contacts|allowlist|delay <seconds>|minutes <1-15>',
  ownerOnly: true,
  execute: async (ctx) => {
    if (ctx.command === 'addkey') return addkey(ctx);
    if (ctx.command === 'callassistant') return callassistant(ctx);
    if (ctx.command === 'callallow') return callallow(ctx);
    if (ctx.command === 'callblock' || ctx.command === 'callunblock') return callblock(ctx);
    if (ctx.command === 'calldiag') {
      const d = await calls.buildDiag(ctx.db, ctx.sock);
      return plain(ctx, calls.formatDiag(d));
    }
    return plain(ctx, '📞 .calldiag · .addkey <key> · .callallow <number> · .callblock <number> · .callassistant on|off|status|audience');
  },
};
