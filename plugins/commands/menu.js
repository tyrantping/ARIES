'use strict';
/**
 * ARIES MD — .menu [1|2]
 *
 * Menu appearance (DB setting 'menuAppearance', default 2):
 *   1 = normal text menu
 *   2 = Rich HTML menu card (static-first, sandbox-safe)
 * .menu with no arg uses the saved appearance; .menu 1 / .menu 2 use that
 * appearance once without changing the saved one. Change the saved one
 * with .menuappearance 1|2. .richmenu always forces Rich HTML.
 *
 * Categories (1.0.5) are rebuilt from the plugin loader on every call,
 * so a command added by .update or .evolve generate appears in the menu
 * automatically — no hardcoded list to update. The hardcoded
 * MENU_CATEGORIES below is only a fallback for when the loader is
 * unavailable or returns nothing. Rows show ONLY the command name
 * (no <args>, no description). The ✚ "Chromate cross" motif is used as
 * the menu bullet/separator (category headers in text, ✚ bullets and a
 * ✚ header pattern in the Rich card, dark/gold ARIES theme).
 */

const MENU_CATEGORIES = [
  { name: 'General', commands: [
    { cmd: 'menu', desc: 'this menu' },
    { cmd: 'help', desc: 'help for a command' },
    { cmd: 'ping', desc: 'latency check' },
    { cmd: 'alive', desc: 'bot is alive' },
    { cmd: 'info', desc: 'bot & system info' },
    { cmd: 'owner', desc: 'owner contact' },
    { cmd: 'settings', desc: 'toggle states' },
    { cmd: 'sticker', desc: 'image/video to sticker' },
    { cmd: 'toimage', desc: 'sticker to image' },
    { cmd: 'weather <city>', desc: 'weather' },
    { cmd: 'calc <expr>', desc: 'calculator' },
    { cmd: 'shorturl <url>', desc: 'shorten a link' },
  ] },
  { name: 'Download', commands: [
    { cmd: 'instagram <url>', desc: 'Instagram media' },
    { cmd: 'facebook <url>', desc: 'Facebook video' },
    { cmd: 'tiktok <url>', desc: 'TikTok video' },
    { cmd: 'youtube <url>', desc: 'YouTube media' },
    { cmd: 'mediafire <url>', desc: 'MediaFire file' },
  ] },
  { name: 'Group', commands: [
    { cmd: 'kick @user', desc: 'remove member' },
    { cmd: 'add <number>', desc: 'add member' },
    { cmd: 'promote @user', desc: 'promote' },
    { cmd: 'demote @user', desc: 'demote' },
    { cmd: 'tagall [text]', desc: 'mention all' },
    { cmd: 'groupinfo', desc: 'group details' },
  ] },
  { name: 'AI', commands: [
    { cmd: 'ai <text>', desc: 'chat with AI' },
    { cmd: 'imagine <prompt>', desc: 'generate an image' },
    { cmd: 'summarize', desc: 'summarise quoted text' },
  ] },
  { name: 'Status', commands: [
    { cmd: 'autoview on|off', desc: 'auto-view status' },
    { cmd: 'autoreact on|off [emoji]', desc: 'auto-react to status' },
    { cmd: 'antidelete on|off', desc: 'anti-delete' },
    { cmd: 'antiedit on|off', desc: 'anti-edit' },
    { cmd: 'viewoncewatch on|off', desc: 'view-once watch' },
    { cmd: 'chatbot on|off', desc: 'AI chatbot' },
  ] },
  { name: 'Owner', commands: [
    { cmd: 'vv', desc: 'retrieve quoted view-once media' },
    { cmd: 'evolve status', desc: 'update proposals' },
    { cmd: 'menuappearance 1|2', desc: 'menu style' },
  ] },
];

/** Display order for the main categories; anything else is appended alphabetically. */
const CATEGORY_ORDER = ['General', 'Download', 'Group', 'AI', 'Status', 'Owner'];

/** Loader category (lowercase) -> display category. */
function displayCategory(loaderCategory) {
  const c = String(loaderCategory || 'general').toLowerCase();
  switch (c) {
    case 'general': return 'General';
    case 'download': return 'Download';
    case 'group': return 'Group';
    case 'ai': return 'AI';
    case 'settings': return 'Status';
    case 'evolve': return 'Owner';
    case 'viewonce': return 'Owner';
    case 'owner': return 'Owner';
    case 'richhtml': return 'Rich HTML';
    default: return c.charAt(0).toUpperCase() + c.slice(1);
  }
}

/**
 * True when a registered command is hidden/internal and must not appear
 * in the menu: the evolve subcommand registrations (evolve-generate /
 * evolve-updates / evolve-approve — the dispatcher .evolve is the public
 * entry point), any plugin flagged hidden, or any plugin whose
 * description marks it hidden.
 */
function isHiddenCommand(entry, cmd) {
  if (!entry) return true;
  if (entry.hidden) return true;
  if (/^\s*hidden\b/i.test(String(entry.description || '')) || /\bhidden command\b/i.test(String(entry.description || ''))) return true;
  if (/^evolve-/.test(cmd)) return true;
  return false;
}

/** Bare command name: drop argument placeholders ('<url>', '[text]',
 * '@user', 'on|off', '1|2', ...) but keep a plain-word subcommand
 * (e.g. 'evolve status'). */
function bareCommand(cmd) {
  const parts = String(cmd || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  let out = parts[0];
  if (parts.length > 1 && /^[a-z]+$/i.test(parts[1])) out += ' ' + parts[1];
  return out;
}

/**
 * Build the menu categories from the plugin loader.
 * `loaderOverride` is for tests: pass null to force the hardcoded
 * fallback, or a fake loader object ({ plugins: [...] }).
 * Returns [{ name, commands: [{ cmd }] }] — command-only rows.
 * Falls back to MENU_CATEGORIES (args/descriptions stripped at render
 * time) when the loader is unavailable or returns nothing.
 */
function buildMenuCategories(loaderOverride) {
  let entries = null;
  try {
    if (loaderOverride === null) {
      entries = null;
    } else if (loaderOverride && Array.isArray(loaderOverride.plugins)) {
      entries = loaderOverride.plugins;
    } else {
      const loader = require('../../lib/pluginLoader');
      entries = loader && Array.isArray(loader.plugins) ? loader.plugins : null;
    }
  } catch (_) {
    entries = null;
  }
  if (!entries || entries.length === 0) {
    return MENU_CATEGORIES.map((cat) => ({
      name: cat.name,
      commands: (cat.commands || []).map((c) => ({ cmd: bareCommand(c.cmd) })),
    }));
  }

  const grouped = new Map(); // display category -> Map(cmd -> true), keeps insertion order
  const seen = new Set();
  for (const entry of entries) {
    if (!entry || entry.enabled === false) continue;
    const display = displayCategory(entry.category);
    if (!grouped.has(display)) grouped.set(display, new Map());
    const bucket = grouped.get(display);
    for (const raw of entry.commands || []) {
      const cmd = bareCommand(raw).toLowerCase();
      if (!cmd || seen.has(cmd)) continue;
      if (isHiddenCommand(entry, cmd)) continue;
      seen.add(cmd);
      bucket.set(cmd, true);
    }
  }
  // The evolve dispatcher is shown as its status subcommand, the way
  // the menu has always listed it — one 'evolve status' row, not the
  // bare dispatcher and not the hidden subcommand registrations.
  const ownerBucket = grouped.get('Owner');
  if (ownerBucket && ownerBucket.has('evolve')) {
    ownerBucket.delete('evolve');
    ownerBucket.set('evolve status', true);
  }

  const ordered = [];
  for (const name of CATEGORY_ORDER) {
    if (grouped.has(name)) ordered.push(name);
  }
  const rest = [...grouped.keys()].filter((n) => !CATEGORY_ORDER.includes(n)).sort();
  const names = [...ordered, ...rest];
  return names.map((name) => ({
    name,
    commands: [...grouped.get(name).keys()].sort().map((cmd) => ({ cmd })),
  }));
}

function fmtUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts = [];
  if (d) parts.push(d + 'd');
  if (h) parts.push(h + 'h');
  if (m) parts.push(m + 'm');
  parts.push(sec + 's');
  return parts.join(' ');
}

async function getAppearance(ctx) {
  try {
    if (ctx.db && typeof ctx.db.getValue === 'function') {
      const v = await ctx.db.getValue('menuAppearance', 2);
      const n = Number(v);
      return n === 1 ? 1 : 2;
    }
  } catch (_) {}
  return 2;
}

function textMenu(ctx, appearance, categories) {
  const cfg = ctx.config || {};
  const name = cfg.BOT_NAME || 'ARIES MD';
  const version = cfg.version || '1.0.7';
  const prefix = ctx.prefix || cfg.PREFIX || '.';
  const uptime = fmtUptime(process.uptime() * 1000);
  const connected = ctx.sock && ctx.sock.user ? 'Connected' : 'Unknown';
  const me = ctx.sock && ctx.sock.user ? ctx.sock.user.id.split(':')[0] : '—';
  let owner = 'not set';
  try {
    const { resolveEffectiveOwner } = require('../../auth/owner');
    const eff = resolveEffectiveOwner(cfg, ctx.db);
    if (eff) owner = `+${eff.digits}` + (eff.source === 'detected' ? ' (auto-detected)' : '');
  } catch (_) {
    owner = cfg.OWNER_NUMBER || 'not set';
  }

  const cats = categories || buildMenuCategories();
  const lines = [
    '♈ *' + name + '*',
    '╭─────────────────',
    '│ Version : ' + version,
    '│ Prefix  : ' + prefix,
    '│ Uptime  : ' + uptime,
    '│ Status  : ' + connected,
    '│ Bot No. : ' + me,
    '│ Owner   : ' + owner,
    '│ Menu    : ' + appearance + (appearance === 2 ? ' (Rich HTML)' : ' (text)') + ' — .menuappearance 1|2',
    '╰─────────────────',
    '',
  ];
  for (const cat of cats) {
    lines.push('╭─ ✚ *' + cat.name.toUpperCase() + '* ✚');
    for (const c of cat.commands) lines.push('│ ' + prefix + bareCommand(c.cmd));
    lines.push('╰─────────────────', '');
  }
  lines.push('Type ' + prefix + 'help <command> for details on a command.');
  lines.push('Rich HTML is an undocumented Meta AI card (GenAIUnifiedResponse envelope + FOA HTML primitive — the proven shape that renders on Android; iOS/Web untested) — if it does not render, use .menu 1.');
  return lines.join('\n');
}

async function richMenu(ctx) {
  const cfg = ctx.config || {};
  const prefix = ctx.prefix || cfg.PREFIX || '.';
  const categories = buildMenuCategories();
  let html = null;
  try {
    const lib = require('../../lib/richHtml');
    if (lib && typeof lib.buildMenuCard === 'function') {
      html = lib.buildMenuCard({
        botName: cfg.BOT_NAME || 'ARIES MD',
        version: cfg.version || '1.0.7',
        prefix,
        categories,
      });
    }
  } catch (_) { html = null; }
  if (!html) return false;
  // 1.0.5: send as an INLINE card (GenAI primitive via relayMessage by
  // default; the variant is persisted in the DB as 'richVariant'), not
  // as a downloadable document — the document send always showed as a
  // file ("aries-menu.html") instead of rendering in chat.
  try {
    const { sendRichHtml, getStoredRichVariant } = require('../../lib/richHtmlSend');
    const variant = await getStoredRichVariant(ctx.db);
    const res = await sendRichHtml(ctx.sock, ctx.chatId, {
      title: (cfg.BOT_NAME || 'ARIES MD') + ' — Menu',
      html,
      fallbackText: textMenu(ctx, 2, categories),
      fileName: 'aries-menu.html',
      variant,
    });
    if (res.ok) return true;
    if (res.method === 'document-fallback') return true; // fallback already sent
    return false; // validation failed — caller sends the plain text menu
  } catch (_) {
    return false;
  }
}

module.exports = {
  name: 'menu',
  category: 'general',
  commands: ['menu'],
  aliases: { menu: ['allmenu'] },
  description: 'Show the ARIES MD command menu. Usage: .menu [1|2] — 1 = text, 2 = Rich HTML (saved appearance is used by default).',
  buildMenuCategories,
  textMenu,
  MENU_CATEGORIES,
  execute: async (ctx) => {
    try {
      const arg = (ctx.args && ctx.args[0]) || '';
      let appearance;
      if (arg === '1' || arg === '2') {
        appearance = Number(arg); // one-off, does not change the saved setting
      } else {
        appearance = await getAppearance(ctx);
      }
      if (appearance === 2) {
        const sent = await richMenu(ctx);
        if (sent) return;
        // Rich failed — fall back to text rather than nothing.
        await ctx.reply(textMenu(ctx, 1));
        return;
      }
      await ctx.reply(textMenu(ctx, 1));
    } catch (err) {
      try { await ctx.reply('❌ Could not build the menu. Please try again.'); } catch (_) {}
      if (ctx.logger && typeof ctx.logger.error === 'function') ctx.logger.error(err);
    }
  },
};
