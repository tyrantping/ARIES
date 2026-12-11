'use strict';
/**
 * ARIES MD — .richvariant [genai|foa] (owner only)
 *
 * Switches the Rich HTML ENVELOPE shape used by sendRichHtml
 * (1.0.7: the variant selects the shape, not just a typename):
 *   genai — the full proven shape (default): a GenAIUnifiedResponse
 *           with response_id, whose section holds a
 *           GenAISingleLayoutViewModel with the FOA HTML primitive,
 *           plus messageContextInfo.botMetadata carrying the same
 *           response_id. This is the shape that renders on the
 *           user's phone.
 *   foa   — the old 1.0.4 flat-JSON envelope (legacy fallback):
 *           bare sections JSON with the FOA primitive, no
 *           messageContextInfo, no forwarding contextInfo. Current
 *           Android clients show "Update WhatsApp" for it.
 * With no argument it reports the current variant. The setting is
 * persisted in the DB ('richVariant') and survives restarts.
 * Owner check uses the shared lib/permissions check, like the evolve
 * plugins (auto-detected owner, digits + LID).
 */

const { FOA_TYPENAME, GENAI_TYPENAME, resolveRichVariant } = require('../../lib/richHtmlSend');
const { requireOwner } = require('../../lib/permissions');

async function currentVariant(ctx) {
  try {
    if (ctx.db && typeof ctx.db.getValue === 'function') {
      return resolveRichVariant(await ctx.db.getValue('richVariant', 'genai'));
    }
  } catch (_) { /* fall through to the default */ }
  return 'genai';
}

function describe(variant) {
  return variant === 'foa'
    ? `*foa* — flat 1.0.4 envelope with \`${FOA_TYPENAME}\` (legacy fallback; current Android shows "Update WhatsApp" for it)`
    : `*genai* — \`${GENAI_TYPENAME}\` envelope + \`${FOA_TYPENAME}\` primitive (default; the proven shape that renders on the user's phone)`;
}

module.exports = {
  name: 'richvariant',
  category: 'owner',
  commands: ['richvariant'],
  aliases: {},
  description: 'Owner only. Switch the Rich HTML card variant. Usage: .richvariant [genai|foa] — no argument shows the current variant.',
  ownerOnly: true,
  execute: async (ctx) => {
    try {
      const gate = requireOwner(ctx.sender, ctx.config || {}, ctx.db, ctx.sock);
      if (!gate.ok) {
        await ctx.reply('❌ ' + (gate.reason || 'This command is for the bot owner only.'));
        return;
      }
      const arg = String((ctx.args && ctx.args[0]) || '').trim().toLowerCase();
      if (!arg) {
        const cur = await currentVariant(ctx);
        await ctx.reply(
          '🧬 *Rich HTML variant:* ' + describe(cur) + '\n\n' +
          'Usage: .richvariant genai|foa\n' +
          'Test the current variant with .richtest — if the card renders, keep it; if WhatsApp says "Update WhatsApp", switch to the other one.'
        );
        return;
      }
      if (arg !== 'genai' && arg !== 'foa') {
        await ctx.reply('❌ Unknown variant "' + arg + '". Usage: .richvariant genai|foa');
        return;
      }
      if (ctx.db && typeof ctx.db.setValue === 'function') {
        await ctx.db.setValue('richVariant', arg);
      }
      await ctx.reply('✅ Rich HTML variant is now ' + describe(arg) + '.\nTest it with .richtest.');
    } catch (err) {
      try { await ctx.reply('❌ Could not change the Rich HTML variant.'); } catch (_) {}
      if (ctx.logger && typeof ctx.logger.error === 'function') ctx.logger.error(err);
    }
  },
};
