'use strict';
/**
 * ARIES MD — .owner
 * Sends the owner as a WhatsApp contact card (vCard) when OWNER_NUMBER is
 * set, otherwise a plain-text reply. Never invents a number.
 */

module.exports = {
  name: 'owner',
  category: 'general',
  commands: ['owner'],
  aliases: {},
  description: 'Show the owner contact card.',
  execute: async (ctx) => {
    try {
      const cfg = ctx.config || {};
      const ownerNumber = String(
        cfg.OWNER_NUMBER || process.env.OWNER_NUMBER || ''
      ).replace(/[^0-9]/g, '');
      const ownerName = cfg.OWNER_NAME || process.env.OWNER_NAME || 'ARIES MD Owner';

      if (!ownerNumber) {
        await ctx.reply(
          '♈ *' + (cfg.BOT_NAME || 'ARIES MD') + '*\n\n' +
          'No owner number is configured on this bot.\n' +
          'The host needs to set OWNER_NUMBER.'
        );
        return;
      }

      const vcard =
        'BEGIN:VCARD\n' +
        'VERSION:3.0\n' +
        'FN:' + ownerName + '\n' +
        'TEL;type=CELL;type=VOICE;waid=' + ownerNumber + ':+' + ownerNumber + '\n' +
        'END:VCARD';

      await ctx.sock.sendMessage(ctx.chatId, {
        contacts: {
          displayName: ownerName,
          contacts: [{ vcard }],
        },
      });
    } catch (err) {
      try {
        await ctx.reply('❌ Could not send the owner contact. Please try again.');
      } catch (_) {}
    }
  },
};
