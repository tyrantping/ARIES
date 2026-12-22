'use strict';
/** ARIES 1.0.27 VOTEST — owner-only .voauto on|off|status, .vodiag. TEST ONLY. */
const voAuto = require('../../lib/voAutoTest');
module.exports = {
  name: 'voauto', category: 'settings', commands: ['voauto', 'vodiag'], ownerOnly: true,
  description: 'Owner only (1.0.27 test). View-once auto-forward on DM arrival: .voauto on|off|status, .vodiag counts. Official Baileys only; withheld media is reported, never faked.',
  execute: async (ctx) => {
    try {
      if ((ctx.command || '') === 'vodiag') return ctx.reply(voAuto.diagText(ctx.db));
      const arg = String((ctx.args && ctx.args[0]) || 'status').toLowerCase();
      if (arg === 'on' || arg === 'off') {
        try { ctx.db && ctx.db.setToggle && ctx.db.setToggle('voauto', arg === 'on'); } catch { /* reply below still honest */ }
        return ctx.reply(arg === 'on'
          ? '✅ View-once auto-forward ON (test). DM view-once from another number: delivered media forwards here; withheld media gets one “open on your phone” DM.'
          : '⛔ View-once auto-forward OFF. Arrival forwarding/notices stopped (.vv and reply trigger unchanged).');
      }
      return ctx.reply(`👁️ View-once auto-forward: ${voAuto.isOn(ctx.db) ? 'ON' : 'OFF'}\nUsage: .voauto on|off|status · .vodiag\nDM only, official Baileys, no media stored.`);
    } catch { try { return ctx.reply('❌ Could not change view-once auto-forward.'); } catch { return undefined; } }
  },
};
