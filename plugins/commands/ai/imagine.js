'use strict';
/**
 * ARIES MD — .imagine <prompt>
 * Image generation via the same OpenAI-compatible provider:
 *   POST {AI_BASE_URL}/images/generations
 * If no key is set, or the provider/model does not support images, the
 * reply says so honestly. The key is never included in any reply.
 * On success the real image is sent as native WhatsApp media.
 */

module.exports = {
  name: 'imagine',
  category: 'ai',
  commands: ['imagine'],
  aliases: {},
  description: 'Generate an image from a prompt. Usage: .imagine <prompt>',
  execute: async (ctx) => {
    try {
      const prompt = (ctx.text || '').trim();
      if (!prompt) {
        await ctx.reply('❌ Usage: .imagine <prompt>\nExample: .imagine a red ram standing on a mountain at sunset');
        return;
      }
      const cfg = ctx.config || {};
      const baseUrl = String(cfg.AI_BASE_URL || process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
      const apiKey = String(cfg.AI_API_KEY || process.env.AI_API_KEY || '');
      const model = String(cfg.AI_IMAGE_MODEL || process.env.AI_IMAGE_MODEL || cfg.AI_MODEL || process.env.AI_MODEL || 'dall-e-3');
      if (!apiKey) {
        await ctx.reply('❌ AI is not configured — set AI_API_KEY on the host to use image generation.');
        return;
      }
      await ctx.reply('🎨 Generating your image…');
      let res;
      try {
        res = await fetch(baseUrl + '/images/generations', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + apiKey,
          },
          body: JSON.stringify({ model, prompt, n: 1, size: '1024x1024' }),
          signal: AbortSignal.timeout(120000),
        });
      } catch (_) {
        await ctx.reply('❌ Could not reach the AI provider. Please try again later.');
        return;
      }
      if (res.status === 404 || res.status === 405) {
        await ctx.reply('❌ Image generation is not configured for this provider — its API has no /images/generations endpoint for the configured model. Check AI_BASE_URL / AI_IMAGE_MODEL.');
        return;
      }
      if (res.status === 401 || res.status === 403) {
        await ctx.reply('❌ The AI provider rejected the configured key. Check AI_API_KEY on the host.');
        return;
      }
      if (res.status === 400) {
        const detail = await res.text().catch(() => '');
        await ctx.reply('❌ Image generation is not configured for this provider/model — the provider rejected the request' + (detail ? ': ' + detail.slice(0, 200) : '.') + ' Try a different AI_IMAGE_MODEL.');
        return;
      }
      if (!res.ok) {
        await ctx.reply('❌ Image generation failed (HTTP ' + res.status + '). Please try again later.');
        return;
      }
      const data = await res.json().catch(() => null);
      const item = data && data.data && data.data[0];
      if (!item || (!item.url && !item.b64_json)) {
        await ctx.reply('❌ The provider returned no image. Try a different prompt.');
        return;
      }
      let buffer;
      if (item.b64_json) {
        buffer = Buffer.from(item.b64_json, 'base64');
      } else {
        const imgRes = await fetch(item.url, { signal: AbortSignal.timeout(60000) });
        if (!imgRes.ok) { await ctx.reply('❌ The image was generated but I could not download it to send it.'); return; }
        buffer = Buffer.from(await imgRes.arrayBuffer());
      }
      if (!buffer || !buffer.length) {
        await ctx.reply('❌ The generated image came back empty.');
        return;
      }
      await ctx.sock.sendMessage(ctx.chatId, {
        image: buffer,
        caption: '🎨 *Imagine*\n"' + prompt.slice(0, 200) + '"',
      });
    } catch (err) {
      try { await ctx.reply('❌ Image generation failed. Please try again.'); } catch (_) {}
    }
  },
};
