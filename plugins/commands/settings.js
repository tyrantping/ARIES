'use strict';
/**
 * ARIES MD — .settings / .getsettings
 * Lists every feature toggle and its current on/off state from the database.
 * Toggle definitions live here so the list stays in sync with the settings
 * plugins; states are read live via ctx.db.getToggle(name, default).
 */

const TOGGLES = [
  { name: 'ai', def: false, label: 'AI chat (.ai)' },
  { name: 'chatbot', def: false, label: 'Chatbot (master)' },
  { name: 'chatbot_group', def: false, label: 'Chatbot in groups' },
  { name: 'chatbot_private', def: false, label: 'Chatbot in private chats' },
  { name: 'outofview', def: false, label: 'Out-of-view status (delayed read)' },
  { name: 'autoviewstatus', def: true, label: 'Auto-view status' },
  { name: 'autoreactstatus', def: false, label: 'Auto-react to status' },
  { name: 'autodeletestatus', def: false, label: 'Auto-delete own status' },
  { name: 'antidelete', def: false, label: 'Anti-delete' },
  { name: 'antiedit', def: false, label: 'Anti-edit' },
  { name: 'viewoncewatch', def: false, label: 'View-once watch' },
];

async function getToggle(ctx, name, def) {
  try {
    if (ctx.db && typeof ctx.db.getToggle === 'function') {
      const v = await ctx.db.getToggle(name, def);
      return !!v;
    }
  } catch (_) {}
  return def;
}

module.exports = {
  name: 'settings',
  category: 'general',
  commands: ['settings', 'getsettings'],
  aliases: {},
  description: 'List all feature toggles and their on/off state.',
  execute: async (ctx) => {
    try {
      const lines = ['♈ *ARIES MD — Settings*\n'];
      for (const t of TOGGLES) {
        const on = await getToggle(ctx, t.name, t.def);
        lines.push((on ? '✅ ON  ' : '❌ OFF ') + ' — ' + t.label + '  (' + t.name + ')');
      }
      // Extra stored values that are not simple on/off toggles.
      try {
        if (ctx.db && typeof ctx.db.getValue === 'function') {
          const emoji = await ctx.db.getValue('autoreact_emoji', '❤️');
          lines.push('Auto-react emoji: ' + emoji);
        }
      } catch (_) {}
      try {
        if (ctx.db && typeof ctx.db.getValue === 'function') {
          const appearance = await ctx.db.getValue('menuAppearance', 2);
          lines.push('Menu appearance: ' + appearance + (appearance === 2 ? ' (Rich HTML)' : ' (text)') + '  — change with .menuappearance 1|2');
        }
      } catch (_) {}
      lines.push('\nChange a setting with its own command, e.g. .autoview on');
      await ctx.reply(lines.join('\n'));
    } catch (err) {
      try { await ctx.reply('❌ Could not read settings.'); } catch (_) {}
    }
  },
};
