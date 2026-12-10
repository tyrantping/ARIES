'use strict';
/**
 * ARIES MD — .ai <text>  /  .ai reset | .ai settings | .ai on | .ai off
 * OpenAI-compatible chat completions:
 *   POST {AI_BASE_URL}/chat/completions  (default https://api.openai.com/v1)
 *   Authorization: Bearer {AI_API_KEY}, model {AI_MODEL}
 * Per-chat conversation context: last 10 messages, stored in db when the
 * db exposes get/set, otherwise in a process-local fallback map.
 * Rate limits: max 1 request per user per 5s, max 20 requests per user
 * per day (tracked in db when available, else in-memory).
 * The API key is NEVER included in any reply.
 */

const _mem = new Map(); // fallback store when ctx.db has no get/set
const HISTORY_KEY = (chatId) => 'ai:history:' + chatId;
const COUNT_KEY = (user) => 'ai:count:' + user + ':' + new Date().toISOString().slice(0, 10);
const LAST_KEY = (user) => 'ai:last:' + user;

async function dbGet(ctx, key, def) {
  try {
    if (ctx.db && typeof ctx.db.get === 'function') {
      const v = await ctx.db.get(key);
      return v === undefined || v === null ? def : v;
    }
  } catch (_) {}
  return _mem.has(key) ? _mem.get(key) : def;
}

async function dbSet(ctx, key, val) {
  try {
    if (ctx.db && typeof ctx.db.set === 'function') { await ctx.db.set(key, val); return; }
  } catch (_) {}
  _mem.set(key, val);
}

async function getToggle(ctx, name, def) {
  try {
    if (ctx.db && typeof ctx.db.getToggle === 'function') return !!(await ctx.db.getToggle(name, def));
  } catch (_) {}
  return def;
}

async function setToggle(ctx, name, val) {
  try {
    if (ctx.db && typeof ctx.db.setToggle === 'function') { await ctx.db.setToggle(name, val); return true; }
  } catch (_) {}
  return false;
}

function aiConfig(ctx) {
  const cfg = ctx.config || {};
  return {
    baseUrl: String(cfg.AI_BASE_URL || process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
    apiKey: String(cfg.AI_API_KEY || process.env.AI_API_KEY || ''),
    model: String(cfg.AI_MODEL || process.env.AI_MODEL || 'gpt-4o-mini'),
  };
}

async function chatCompletion(ctx, messages) {
  const { baseUrl, apiKey, model } = aiConfig(ctx);
  if (!apiKey) return { error: 'NO_KEY' };
  let res;
  try {
    res = await fetch(baseUrl + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
      },
      body: JSON.stringify({ model, messages, temperature: 0.7 }),
      signal: AbortSignal.timeout(60000),
    });
  } catch (_) {
    return { error: 'UNREACHABLE' };
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) return { error: 'AUTH' };
    if (res.status === 429) return { error: 'RATE' };
    return { error: 'HTTP_' + res.status };
  }
  const data = await res.json().catch(() => null);
  const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (typeof text !== 'string' || !text.trim()) return { error: 'EMPTY' };
  return { text: text.trim() };
}

function aiErrorReply(code) {
  switch (code) {
    case 'NO_KEY': return '❌ AI is not configured — set AI_API_KEY on the host (and optionally AI_BASE_URL / AI_MODEL).';
    case 'UNREACHABLE': return '❌ Could not reach the AI provider. Please try again later.';
    case 'AUTH': return '❌ The AI provider rejected the configured key. Check AI_API_KEY on the host.';
    case 'RATE': return '❌ The AI provider is rate-limiting requests right now. Try again in a bit.';
    case 'EMPTY': return '❌ The AI provider returned an empty reply. Try again.';
    default: return '❌ The AI request failed (' + code + '). Please try again.';
  }
}

module.exports = {
  name: 'ai',
  category: 'ai',
  commands: ['ai'],
  aliases: {},
  description: 'Chat with AI. Usage: .ai <text> | .ai reset | .ai settings | .ai on | .ai off',
  execute: async (ctx) => {
    try {
      const sub = ((ctx.args && ctx.args[0]) || '').toLowerCase();
      const cfg = aiConfig(ctx);

      if (sub === 'settings') {
        const on = await getToggle(ctx, 'ai', false);
        await ctx.reply(
          '🤖 *AI Settings*\n\n' +
          'Enabled: ' + (on ? 'ON' : 'OFF') + '\n' +
          'Provider: ' + cfg.baseUrl + '\n' +
          'Model: ' + cfg.model + '\n' +
          'API key: ' + (cfg.apiKey ? 'set ✅' : 'NOT SET ❌') + '\n' +
          'History: last 10 messages per chat\n' +
          'Limits: 1 request / 5s, 20 / day per user\n\n' +
          'Toggle with .ai on / .ai off'
        );
        return;
      }
      if (sub === 'on' || sub === 'off') {
        await setToggle(ctx, 'ai', sub === 'on');
        await ctx.reply(sub === 'on' ? '✅ AI chat is now ON in this chat.' : '❌ AI chat is now OFF in this chat.');
        return;
      }
      if (sub === 'reset') {
        await dbSet(ctx, HISTORY_KEY(ctx.chatId), []);
        await ctx.reply('🔄 AI conversation history for this chat has been cleared.');
        return;
      }

      // Normal chat: everything after .ai is the prompt.
      const prompt = (ctx.text || '').trim();
      if (!prompt) {
        await ctx.reply('❌ Usage: .ai <your message>\nExample: .ai What is the capital of Kenya?\n\nSubcommands: .ai reset | .ai settings | .ai on | .ai off');
        return;
      }
      if (!cfg.apiKey) { await ctx.reply(aiErrorReply('NO_KEY')); return; }

      // Per-chat enable toggle: default ON when no toggle system is present,
      // OFF only when explicitly disabled via .ai off.
      const enabled = await getToggle(ctx, 'ai', true);
      if (!enabled) { await ctx.reply('❌ AI chat is OFF in this chat. Turn it on with .ai on'); return; }

      // Rate limits.
      const userKey = String(ctx.sender || 'unknown');
      const now = Date.now();
      const last = Number(await dbGet(ctx, LAST_KEY(userKey), 0));
      if (now - last < 5000) {
        await ctx.reply('⏳ Slow down — one AI request every 5 seconds. Try again in a moment.');
        return;
      }
      const count = Number(await dbGet(ctx, COUNT_KEY(userKey), 0));
      if (count >= 20) {
        await ctx.reply('❌ You have used your 20 AI requests for today. Try again tomorrow.');
        return;
      }
      await dbSet(ctx, LAST_KEY(userKey), now);
      await dbSet(ctx, COUNT_KEY(userKey), count + 1);

      const history = (await dbGet(ctx, HISTORY_KEY(ctx.chatId), [])) || [];
      const messages = [
        { role: 'system', content: 'You are ARIES MD, a helpful WhatsApp assistant. Answer concisely and clearly.' },
        ...history.slice(-10),
        { role: 'user', content: prompt },
      ];
      const result = await chatCompletion(ctx, messages);
      if (result.error) { await ctx.reply(aiErrorReply(result.error)); return; }

      const newHistory = [...history.slice(-9), { role: 'user', content: prompt }, { role: 'assistant', content: result.text }].slice(-10);
      await dbSet(ctx, HISTORY_KEY(ctx.chatId), newHistory);
      await ctx.reply('🤖 ' + result.text);
    } catch (err) {
      try { await ctx.reply('❌ AI request failed. Please try again.'); } catch (_) {}
    }
  },
};
