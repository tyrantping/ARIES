'use strict';
/**
 * ARIES MD 1.0.15 — CALLS (owner only, category "lab").
 *
 * The owner controls for lib/callAssistant.js:
 *   .addkey <key>            save a Groq API key (DM only, see below)
 *   .addkey status|remove
 *   .callassistant on|off|status
 *   .callallow <number> | list | remove <number>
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
    await say(info
      ? `🔑 Groq key: ${calls.maskKey(info.key)} (${info.source === 'env' ? 'from the GROQ_API_KEY environment variable — that one wins over any saved key' : 'saved with .addkey'})\nCalls will run the AI receptionist.`
      : '🔑 No Groq key set. Calls will run plain voicemail.\nAdd one here in this private chat: .addkey <your key>');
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

  try {
    calls.saveKey(first);
  } catch (err) {
    await say(`⚠️ The key could not be saved on this host: ${err.message}\n`
      + 'You can set GROQ_API_KEY in the host environment instead — that works exactly the same.');
    return;
  }
  const info = calls.getKeyInfo();
  await say([
    `🔑 Key saved ${calls.maskKey(first)}`,
    deleted ? 'The message with the key was deleted for everyone.' : '⚠️ I could not delete the message with the key — please delete it yourself now.',
    info && info.source === 'env'
      ? `Note: GROQ_API_KEY is also set on the host (${calls.maskKey(info.key)}) and that one wins.`
      : 'Calls will now run the AI receptionist.',
    'Next: .callallow <number>, then .callassistant on',
  ].join('\n'));
}

async function callassistant(ctx) {
  const sub = String((ctx.args || [])[0] || 'status').toLowerCase();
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
      list.length
        ? `Answering only: ${list.map((d) => `+${d}`).join(', ')}`
        : '⚠️ The allowlist is empty, so NOBODY will be answered yet. Add a number: .callallow 2547XXXXXXXX',
      'Everyone else, group calls and video calls are left ringing on your phone — never rejected.',
      'Check the host can really do calls with .calldiag before the first test.',
    ].join('\n'));
    return;
  }
  const list = calls.getAllowlist(ctx.db);
  const info = calls.getKeyInfo();
  await plain(ctx, [
    `📞 Call assistant: ${calls.isEnabled(ctx.db) ? '🟢 ON' : '⚪ OFF'}`,
    `Mode: ${info ? `AI receptionist (key ${calls.maskKey(info.key)})` : 'voicemail (no Groq key)'}`,
    `Allowlist: ${list.length ? list.map((d) => `+${d}`).join(', ') : 'empty'}`,
    '',
    '.callassistant on|off · .callallow <number> · .callallow list · .callallow remove <number>',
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
        ? 'The assistant is ON, so their voice calls will be answered.'
        : 'The assistant is still OFF — turn it on with .callassistant on'));
}

module.exports = {
  name: 'calls',
  category: 'lab',
  commands: ['addkey', 'callassistant', 'callallow', 'calldiag'],
  aliases: {},
  description: 'Owner only. WhatsApp voice-call assistant: voicemail, or an AI receptionist with a Groq key. Usage: .calldiag · .addkey <key> · .callallow <number> · .callassistant on|off',
  ownerOnly: true,
  execute: async (ctx) => {
    if (ctx.command === 'addkey') return addkey(ctx);
    if (ctx.command === 'callassistant') return callassistant(ctx);
    if (ctx.command === 'callallow') return callallow(ctx);
    if (ctx.command === 'calldiag') {
      const d = await calls.buildDiag(ctx.db);
      return plain(ctx, calls.formatDiag(d));
    }
    return plain(ctx, '📞 .calldiag · .addkey <key> · .callallow <number> · .callassistant on|off|status');
  },
};
