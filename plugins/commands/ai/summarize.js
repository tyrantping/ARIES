'use strict';
/**
 * ARIES MD — .summarize
 * Summarises quoted text, or text given after the command, using the same
 * OpenAI-compatible chat completions provider as .ai.
 * Errors: no text to summarise, or no AI key configured.
 * The API key is never included in any reply.
 */

function getQuotedText(ctx) {
  if (ctx.quoted) {
    if (typeof ctx.quoted === 'string') return ctx.quoted;
    if (ctx.quoted.text) return ctx.quoted.text;
    if (ctx.quoted.message) {
      const m = ctx.quoted.message;
      return (
        (m.conversation) ||
        (m.extendedTextMessage && m.extendedTextMessage.text) ||
        (m.imageMessage && m.imageMessage.caption) ||
        (m.videoMessage && m.videoMessage.caption) ||
        ''
      );
    }
  }
  try {
    const m = ctx.msg && ctx.msg.message;
    const info =
      (m && m.extendedTextMessage && m.extendedTextMessage.contextInfo) ||
      (m && m.imageMessage && m.imageMessage.contextInfo) ||
      (m && m.videoMessage && m.videoMessage.contextInfo);
    const q = info && info.quotedMessage;
    if (q) {
      return (
        q.conversation ||
        (q.extendedTextMessage && q.extendedTextMessage.text) ||
        (q.imageMessage && q.imageMessage.caption) ||
        (q.videoMessage && q.videoMessage.caption) ||
        ''
      );
    }
  } catch (_) {}
  return '';
}

module.exports = {
  name: 'summarize',
  category: 'ai',
  commands: ['summarize'],
  aliases: { summarize: ['summary'] },
  description: 'Summarise quoted text. Usage: reply to a message with .summarize, or .summarize <text>',
  execute: async (ctx) => {
    try {
      const text = (ctx.text || '').trim() || getQuotedText(ctx).trim();
      if (!text) {
        await ctx.reply('❌ Nothing to summarise. Reply to a long message with .summarize, or type .summarize <text>.');
        return;
      }
      if (text.length < 40) {
        await ctx.reply('❌ That text is too short to summarise (' + text.length + ' characters). Give me something longer.');
        return;
      }
      const cfg = ctx.config || {};
      const baseUrl = String(cfg.AI_BASE_URL || process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
      const apiKey = String(cfg.AI_API_KEY || process.env.AI_API_KEY || '');
      const model = String(cfg.AI_MODEL || process.env.AI_MODEL || 'gpt-4o-mini');
      if (!apiKey) {
        await ctx.reply('❌ AI is not configured — set AI_API_KEY on the host to use summarising.');
        return;
      }
      await ctx.reply('📝 Summarising…');
      let res;
      try {
        res = await fetch(baseUrl + '/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + apiKey,
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: 'Summarise the user text concisely. Keep the key facts, names, numbers and decisions. Use short bullet points.' },
              { role: 'user', content: text.slice(0, 12000) },
            ],
            temperature: 0.3,
          }),
          signal: AbortSignal.timeout(60000),
        });
      } catch (_) {
        await ctx.reply('❌ Could not reach the AI provider. Please try again later.');
        return;
      }
      if (!res.ok) {
        await ctx.reply('❌ Summarising failed (HTTP ' + res.status + '). Check the AI provider settings on the host.');
        return;
      }
      const data = await res.json().catch(() => null);
      const summary = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (typeof summary !== 'string' || !summary.trim()) {
        await ctx.reply('❌ The AI provider returned an empty summary. Try again.');
        return;
      }
      await ctx.reply('📝 *Summary*\n\n' + summary.trim());
    } catch (err) {
      try { await ctx.reply('❌ Summarising failed. Please try again.'); } catch (_) {}
    }
  },
};
