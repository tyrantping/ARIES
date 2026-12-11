'use strict';
/**
 * ARIES MD — .richmenu
 * Sends the Rich HTML menu card.
 *
 * Uses lib/richHtml.js buildMenuCard when that module exists (it is owned
 * by another part of the build); if it is missing, a small static-first
 * HTML card is built inline here so the command still works.
 *
 * The card is sent as an INLINE Rich HTML card (lib/richHtmlSend.js,
 * GenAI primitive via relayMessage by default), with the plain-text menu as fallback
 * text, so the menu is readable even where the HTML is not rendered.
 * (1.0.3 sent it as an HTML document, which always showed as a file
 * to download instead of rendering in chat.) Static-first: no network
 * calls, no storage, no fetch inside the card — it must render even if
 * all scripts fail.
 */

function loadRichHtml() {
  try {
    return require('../../../lib/richHtml.js');
  } catch (_) {
    return null;
  }
}

function fallbackMenuHtml(cfg, prefix) {
  const name = cfg.BOT_NAME || 'ARIES MD';
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const rows = [
    ['General', prefix + 'menu · ' + prefix + 'ping · ' + prefix + 'alive · ' + prefix + 'info'],
    ['Download', prefix + 'instagram · ' + prefix + 'facebook · ' + prefix + 'tiktok · ' + prefix + 'youtube · ' + prefix + 'mediafire'],
    ['Group', prefix + 'kick · ' + prefix + 'add · ' + prefix + 'promote · ' + prefix + 'demote · ' + prefix + 'tagall · ' + prefix + 'groupinfo'],
    ['AI', prefix + 'ai · ' + prefix + 'imagine · ' + prefix + 'summarize'],
    ['Rich HTML', prefix + 'richmenu · ' + prefix + 'richvideo · ' + prefix + 'richplayer'],
    ['Status', prefix + 'autoview · ' + prefix + 'autoreact · ' + prefix + 'antidelete · ' + prefix + 'chatbot'],
  ];
  const cards = rows.map(([title, cmds]) =>
    '<div style="border:1px solid #c9a227;border-radius:10px;padding:10px 12px;margin:8px 0;">' +
    '<div style="font-weight:700;color:#8a6d00;">' + esc(title) + '</div>' +
    '<div style="margin-top:4px;">' + esc(cmds) + '</div></div>'
  ).join('');
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(name) + ' — Menu</title></head>' +
    '<body style="margin:0;padding:16px;font-family:sans-serif;background:#fff8e1;color:#222;">' +
    '<h1 style="margin:0 0 4px;">♈ ' + esc(name) + '</h1>' +
    '<p style="margin:0 0 12px;color:#555;">Version ' + esc(cfg.version || '1.0.6') + ' · Prefix ' + esc(prefix) + '</p>' +
    cards +
    '<p style="color:#555;">Type ' + esc(prefix) + 'help &lt;command&gt; for details.</p>' +
    '</body></html>';
}

function plainMenu(cfg, prefix) {
  return (
    '♈ *' + (cfg.BOT_NAME || 'ARIES MD') + ' — Menu*\n\n' +
    'General: ' + prefix + 'menu, ' + prefix + 'help, ' + prefix + 'ping, ' + prefix + 'alive, ' + prefix + 'info, ' + prefix + 'settings\n' +
    'Download: ' + prefix + 'instagram, ' + prefix + 'facebook, ' + prefix + 'tiktok, ' + prefix + 'youtube, ' + prefix + 'mediafire\n' +
    'Group: ' + prefix + 'kick, ' + prefix + 'add, ' + prefix + 'promote, ' + prefix + 'demote, ' + prefix + 'tagall, ' + prefix + 'hidetag, ' + prefix + 'groupinfo\n' +
    'AI: ' + prefix + 'ai, ' + prefix + 'imagine, ' + prefix + 'summarize\n' +
    'Rich HTML: ' + prefix + 'richmenu, ' + prefix + 'richvideo, ' + prefix + 'richplayer\n' +
    'Status: ' + prefix + 'autoview, ' + prefix + 'autoreact, ' + prefix + 'antidelete, ' + prefix + 'chatbot\n\n' +
    'Type ' + prefix + 'help <command> for details.'
  );
}

module.exports = {
  name: 'richmenu',
  category: 'richhtml',
  commands: ['richmenu'],
  aliases: {},
  description: 'Send the Rich HTML menu card (plain-text menu included as fallback). Usage: .richmenu',
  execute: async (ctx) => {
    try {
      const cfg = ctx.config || {};
      const prefix = ctx.prefix || cfg.PREFIX || '.';
      const lib = loadRichHtml();
      let html = null;
      if (lib && typeof lib.buildMenuCard === 'function') {
        try {
          // Categories come from the plugin loader via the shared menu
          // builder, so new commands appear here automatically too.
          const menu = require('../../commands/menu');
          const categories = typeof menu.buildMenuCategories === 'function'
            ? menu.buildMenuCategories()
            : undefined;
          html = await lib.buildMenuCard({ botName: cfg.BOT_NAME || 'ARIES MD', version: cfg.version || '1.0.6', prefix, categories });
        } catch (_) { html = null; }
      }
      if (!html || typeof html !== 'string') html = fallbackMenuHtml(cfg, prefix);
      // 1.0.5: inline card (GenAI primitive via relayMessage by default;
      // the variant is persisted in the DB as 'richVariant').
      const { sendRichHtml, getStoredRichVariant } = require('../../../lib/richHtmlSend');
      const variant = await getStoredRichVariant(ctx.db);
      const res = await sendRichHtml(ctx.sock, ctx.chatId, {
        title: (cfg.BOT_NAME || 'ARIES MD') + ' — Menu',
        html,
        fallbackText: plainMenu(cfg, prefix),
        fileName: 'aries-menu.html',
        variant,
      });
      if (!res.ok && res.method !== 'document-fallback') {
        await ctx.reply(plainMenu(cfg, prefix));
      }
    } catch (err) {
      try {
        const cfg = ctx.config || {};
        await ctx.reply(plainMenu(cfg, ctx.prefix || cfg.PREFIX || '.'));
      } catch (_) {}
    }
  },
};
