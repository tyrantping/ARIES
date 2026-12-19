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
 * TEXT MENU (1.0.8) — exact layout, one plain text message:
 *   HEADER + readMore + CATEGORIES + FOOTER
 * The header is a fixed ✠-framed block whose {placeholders} are filled
 * with live values (package.json version, config prefix, process
 * uptime, live connection state, linked bot number, effective owner).
 * readMore is 4001 × U+200E so WhatsApp collapses the long list.
 * Categories carry Fraktur titles (✠ 𝕲𝖊𝖓𝖊𝖗𝖆𝖑: …) with one command
 * per line below the title (" ⇛ " + prefix + command), one blank line
 * between categories, and the ✠ divider + ".help" footer.
 *
 * Categories (1.0.5+) are rebuilt from the plugin loader on every call,
 * so a command added by .update or .evolve generate appears in the menu
 * automatically — no hardcoded list to update. The hardcoded
 * MENU_CATEGORIES below is only a fallback for when the loader is
 * unavailable or returns nothing. Rows show ONLY the command name
 * (no <args>, no description). A name with no registered command is
 * never printed — the loader build can only list what exists.
 * COMMAND_CATEGORY_OVERRIDES places new commands whose plugin category
 * does not already put them in the right bucket (e.g. .play → Download).
 */

const readMore = String.fromCharCode(8206).repeat(4001);

/** Live version, read from package.json — never hardcoded. */
let PACKAGE_VERSION = 'unknown';
try {
  const pkg = require('../../package.json');
  if (pkg && pkg.version) PACKAGE_VERSION = String(pkg.version);
} catch (_) { /* falls back to cfg.version, then 'unknown' */ }

/** Display category -> exact Fraktur title line of the text menu. */
const TEXT_CATEGORY_TITLES = {
  General: '✠ 𝕲𝖊𝖓𝖊𝖗𝖆𝖑:',
  Download: '✠ 𝕯𝖔𝖜𝖓𝖑𝖔𝖆𝖉:',
  Group: '✠ 𝕲𝖗𝖔𝖚𝖕:',
  AI: '✠ 𝕬𝕴:',
  Status: '✠ 𝕾𝖙𝖆𝖙𝖚𝖘:',
  Owner: '✠ 𝕺𝖜𝖓𝖊𝖗:',
  Channel: '✠ 𝕮𝖍𝖆𝖓𝖓𝖊𝖑:',
  'Rich HTML': '✠ 𝕽𝖎𝖈𝖍 𝕳𝕿𝕸𝕷:',
  Lab: '✠ 𝕷𝖆𝖇:',
};

/**
 * Bare command name -> display category. Used when a command's plugin
 * category does not already place it correctly. Covers the commands
 * other 1.0.8 workers are adding; they appear automatically once
 * registered, and are simply absent until then.
 */
const COMMAND_CATEGORY_OVERRIDES = {
  play: 'Download',
  ytmp3: 'Download',
  music: 'Download',
  song: 'Download',
  mp3: 'Download',
  stop: 'Download',
  schedule: 'Owner',
  schedulemsg: 'Owner',
  sendlater: 'Owner',
  remind: 'General',
  reminder: 'General',
  richtheme: 'Rich HTML',
  statusdiag: 'Status',
  addstatus: 'Status',
  liststatus: 'Status',
  delstatus: 'Status',
  setatime: 'Status',
  statusqueue: 'Status',
  clearstatusqueue: 'Status',
  testpost: 'Status',
};

const MENU_CATEGORIES = [
  { name: 'General', commands: [
    { cmd: 'alive' }, { cmd: 'calc' }, { cmd: 'calculator' },
    { cmd: 'getsettings' }, { cmd: 'help' }, { cmd: 'info' },
    { cmd: 'menu' }, { cmd: 'menuappearance' }, { cmd: 'owner' },
    { cmd: 'ping' }, { cmd: 'runtime' }, { cmd: 'settings' },
    { cmd: 'shorturl' }, { cmd: 'sticker' }, { cmd: 'toimage' },
    { cmd: 'translate' }, { cmd: 'uptime' }, { cmd: 'weather' },
  ] },
  { name: 'Download', commands: [
    { cmd: 'facebook' }, { cmd: 'instagram' }, { cmd: 'mediafire' },
    { cmd: 'tiktok' }, { cmd: 'youtube' },
  ] },
  { name: 'Group', commands: [
    { cmd: 'add' }, { cmd: 'demote' }, { cmd: 'groupinfo' },
    { cmd: 'hidetag' }, { cmd: 'kick' }, { cmd: 'promote' },
    { cmd: 'tagall' },
  ] },
  { name: 'AI', commands: [
    { cmd: 'ai' }, { cmd: 'imagine' }, { cmd: 'summarize' },
  ] },
  { name: 'Status', commands: [
    { cmd: 'antidelete' }, { cmd: 'antiedit' },
    { cmd: 'autodeletestatus' }, { cmd: 'autoreact' }, { cmd: 'autoview' },
    { cmd: 'chatbot' }, { cmd: 'outofview' }, { cmd: 'viewoncewatch' },
  ] },
  { name: 'Owner', commands: [
    { cmd: 'checkupdate' }, { cmd: 'evolve status' }, { cmd: 'richvariant' },
    { cmd: 'update' }, { cmd: 'vv' },
  ] },
  { name: 'Channel', commands: [
    { cmd: 'channelinfo' }, { cmd: 'channeltools' },
  ] },
  { name: 'Rich HTML', commands: [
    { cmd: 'richmenu' }, { cmd: 'richplayer' }, { cmd: 'richtest' },
    { cmd: 'richvideo' },
  ] },
];

/** Display order for the main categories; anything else is appended alphabetically. */
// Lab (1.0.14) goes last, after the eight specified categories.
const CATEGORY_ORDER = ['General', 'Download', 'Group', 'AI', 'Status', 'Owner', 'Channel', 'Rich HTML', 'Lab'];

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
 * Only registered commands can appear — a listed-but-unregistered
 * command is omitted automatically.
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
    for (const raw of entry.commands || []) {
      const cmd = bareCommand(raw).toLowerCase();
      if (!cmd || seen.has(cmd)) continue;
      if (isHiddenCommand(entry, cmd)) continue;
      seen.add(cmd);
      const display = COMMAND_CATEGORY_OVERRIDES[cmd] || displayCategory(entry.category);
      if (!grouped.has(display)) grouped.set(display, new Map());
      grouped.get(display).set(cmd, true);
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

/**
 * Live connection state for the header's Status line. Prefers an
 * explicit connection state on the plugin context (ctx.connectionState,
 * e.g. 'open'/'connecting'/'close') when the dispatcher provides one;
 * otherwise reads the socket itself. 'Online' is only reported when
 * the socket is present and actually open — a WebSocket readyState of
 * 1, or (when the socket exposes no state) a live authenticated user,
 * which only exists while the socket is connected. Anything else
 * reports the state that can be determined, never a guessed 'Online'.
 */
function connectionStatus(ctx) {
  const raw = ctx && typeof ctx.connectionState === 'string'
    ? ctx.connectionState.trim().toLowerCase() : '';
  if (raw) {
    if (raw === 'open') return 'Online';
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }
  const sock = ctx && ctx.sock;
  if (!sock) return 'Not connected';
  try {
    if (sock.ws && typeof sock.ws.readyState === 'number') {
      switch (sock.ws.readyState) {
        case 0: return 'Connecting';
        case 1: return 'Online';
        case 2: return 'Closing';
        default: return 'Not connected';
      }
    }
  } catch (_) { /* fall through to the sock.user check */ }
  // No socket state exposed: a command can only be dispatched on a
  // live, authenticated socket, so a present sock.user means Online.
  if (sock.user) return 'Online';
  return 'Not connected';
}

/** Digits of a Baileys user id ('2547…:1@s.whatsapp.net' -> '2547…'). */
function sockUserDigits(sock) {
  try {
    const id = sock && sock.user && sock.user.id;
    if (!id) return '';
    return String(id).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
  } catch (_) {
    return '';
  }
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

/**
 * Build the text menu (appearance 1) as ONE plain text message:
 * HEADER + readMore + CATEGORIES + FOOTER. All header placeholders
 * are live values; nothing in the header is hardcoded.
 */
function textMenu(ctx, appearance, categories) {
  const cfg = (ctx && ctx.config) || {};
  const version = PACKAGE_VERSION !== 'unknown' ? PACKAGE_VERSION : (cfg.version || 'unknown');
  const prefix = (ctx && ctx.prefix) || cfg.PREFIX || '.';
  const uptime = fmtUptime(process.uptime() * 1000);
  const status = connectionStatus(ctx);
  const botNumber = sockUserDigits(ctx && ctx.sock) || 'not linked';
  let owner = 'not set';
  try {
    const { resolveEffectiveOwner } = require('../../auth/owner');
    const eff = resolveEffectiveOwner(cfg, ctx && ctx.db);
    if (eff && eff.digits) owner = eff.digits;
  } catch (_) {
    const envDigits = String(cfg.OWNER_NUMBER || '').replace(/[^0-9]/g, '');
    owner = envDigits || 'not set';
  }
  const menuMode = String(appearance == null ? 1 : appearance) + ' (text)';

  const header = [
    '✠ ┈┈┈┈ ❮ 𝕬𝖗𝖎𝖊𝖘 𝕸𝕯 ❯ ┈┈┈┈ ✠',
    '┊ ✝ Version : ' + version,
    '┊ ✝ Prefix  : ' + prefix,
    '┊ ✝ Uptime  : ' + uptime,
    '┊ ✝ Status  : ' + status,
    '┊ ✝ Bot No. : ' + botNumber,
    '┊ ✝ Owner   : ' + owner,
    '┊ ✝ Menu    : ' + menuMode,
    '✠ ┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈ ✠',
  ].join('\n');

  const cats = categories || buildMenuCategories();
  const blocks = [];
  for (const cat of cats) {
    if (!cat || !Array.isArray(cat.commands) || cat.commands.length === 0) continue;
    const lines = [TEXT_CATEGORY_TITLES[cat.name] || ('✠ ' + cat.name + ':')];
    for (const c of cat.commands) {
      const cmd = bareCommand(c.cmd);
      if (cmd) lines.push(' ⇛ ' + prefix + cmd);
    }
    if (lines.length > 1) blocks.push(lines.join('\n'));
  }

  const footer = [
    '✠ ┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈ ✠',
    'Type .help <command> for details on a command.',
  ].join('\n');

  if (blocks.length === 0) return header + '\n' + readMore + '\n\n' + footer;
  return header + '\n' + readMore + '\n' + blocks.join('\n\n') + '\n\n' + footer;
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
        version: cfg.version || '1.0.8',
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
      fallbackText: textMenu(ctx, 1, categories),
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
  connectionStatus,
  readMore,
  TEXT_CATEGORY_TITLES,
  COMMAND_CATEGORY_OVERRIDES,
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
