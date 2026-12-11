'use strict';

/**
 * lib/richThemes.js — ARIES MD Rich HTML themes (1.0.8).
 *
 * Six ARIES-owned looks for Rich HTML cards — same theme names as the
 * reference bot's theme system, but ARIES's own palettes and CSS
 * (nothing copied from the reference: no RIOT values, branding, or
 * watermark). The existing dark/gold menu look is preserved as
 * 'classic', so the current appearance stays available as a choice.
 *
 *   hacker  — terminal green on near-black, monospace
 *   classic — ARIES dark/gold (the 1.0.5 menu look), serif
 *   neon    — magenta/cyan glow on deep violet
 *   vapor   — pink/cyan sunset gradient
 *   arcade  — chunky yellow/red on deep indigo, monospace
 *   glass   — translucent panels on a blue/violet gradient
 *
 * Static-first by design (WhatsApp Rich HTML sandbox research):
 * the theme CSS contains NO backdrop-filter/blur, NO animation, and
 * NO network/remote references — only colours, fonts, borders and
 * static shadows, so mid-tier phones keep full frame rate. The only
 * motion ARIES cards have is the shared transform/opacity .fade.
 *
 * Storage: the owner's choice lives in the DB under key 'richTheme'
 * (default 'auto' — a random theme each time). See resolveThemeName.
 *
 * Contract (other workers depend on these exact names):
 *   THEME_NAMES    = ['hacker','classic','neon','vapor','arcade','glass']
 *   getTheme(name) -> theme object { name, label, tagline, accent,
 *                     accent2, bg, panel, panel2, text, muted, line,
 *                     font, css } or null for unknown names
 *   resolveThemeName(db) -> concrete theme name: reads DB key
 *                     'richTheme' (default 'auto'); 'auto' returns a
 *                     random pick from THEME_NAMES; a stored valid
 *                     name returns itself; a stored invalid name
 *                     falls back to 'auto' behaviour (random pick).
 *                     `db` is the ARIES database (sync getValue);
 *                     if getValue returns a promise, a Promise of
 *                     the name is returned instead.
 *   themedShell(themeName, innerHtml) -> string: the inner HTML
 *                     wrapped in the theme's static CSS shell — a
 *                     <style> block plus a wrapper div for fragments,
 *                     or (for a full HTML document) the <style>
 *                     injected into <head> and a data-aries-theme
 *                     attribute on <body>. Safe to call on plain
 *                     card HTML.
 */

const THEME_NAMES = ['hacker', 'classic', 'neon', 'vapor', 'arcade', 'glass'];

const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Courier New',monospace";
const SERIF = "Georgia,'Times New Roman',serif";
const SANS = "system-ui,-apple-system,'Segoe UI',sans-serif";

/**
 * Build the static theme CSS for one palette. Every rule is scoped
 * under [data-aries-theme="<name>"] so it overrides the card's base
 * styles (higher specificity than the base .card/.head rules) without
 * touching layout, and applies identically whether the attribute
 * sits on <body> (full document) or on the themedShell wrapper div
 * (fragment). No backdrop-filter, no blur, no animation.
 */
function buildThemeCss(t) {
  const s = `[data-aries-theme="${t.name}"]`;
  return (
    `${s}{background:${t.bg};color:${t.text};font-family:${t.font}}` +
    `${s} .card{background:${t.panel};border:1px solid ${t.line}}` +
    `${s} .head{background:${t.panel2};border-bottom:1px solid ${t.line}}` +
    `${s} .head h1{color:${t.accent}}` +
    `${s} .head p{color:${t.muted}}` +
    `${s} .crosses{color:${t.accent}}` +
    `${s} .page h2{color:${t.accent}}` +
    `${s} .cmd{border-bottom:1px solid ${t.line}}` +
    `${s} .cmd b{color:${t.text}}` +
    `${s} .cmd span{color:${t.muted}}` +
    `${s} .cmd .x{color:${t.accent}}` +
    `${s} .nav button{background:${t.accent};color:${t.onAccent}}` +
    `${s} .dots i.on{background:${t.accent}}` +
    `${s} .foot{color:${t.muted}}` +
    `${s} .clock{color:${t.muted}}` +
    `${s} .note{color:${t.text};background:${t.panel2};border-color:${t.line}}` +
    `${s} .copybtn{background:${t.panel2};color:${t.text};border-color:${t.line}}` +
    `${s} .track span{color:${t.muted}}` +
    t.extra
  );
}

function theme(def) {
  return { ...def, css: '' }; // css filled in below, once all defs exist
}

const THEMES = {
  hacker: theme({
    name: 'hacker',
    label: 'Hacker Terminal',
    tagline: 'ROOT ACCESS · ARIES',
    accent: '#2bff88',
    accent2: '#19c8ff',
    onAccent: '#031007',
    bg: '#031007',
    panel: '#041a0c',
    panel2: '#062312',
    text: '#d2ffe2',
    muted: '#57b878',
    line: '#14532d',
    font: MONO,
    extra:
      '[data-aries-theme="hacker"] .card{border-color:#2bff88;box-shadow:0 0 18px rgba(43,255,136,.18)}' +
      '[data-aries-theme="hacker"] .head h1{text-shadow:0 0 10px rgba(43,255,136,.55)}' +
      '[data-aries-theme="hacker"] *{font-family:' + MONO + '}',
  }),
  classic: theme({
    name: 'classic',
    label: 'Classic Gold',
    tagline: 'ARIES ORIGINAL',
    accent: '#d4af37',
    accent2: '#b8860b',
    onAccent: '#241d0d',
    bg: '#14100a',
    panel: '#1a1710',
    panel2: '#241d0d',
    text: '#f5eeda',
    muted: '#b8a86a',
    line: '#c9a227',
    font: SERIF,
    extra:
      // Reproduces the 1.0.5 dark/gold menu look exactly (MENU_CSS).
      '[data-aries-theme="classic"] .card{border-color:#c9a227}' +
      '[data-aries-theme="classic"] .head h1{font-variant:small-caps;letter-spacing:.12em}',
  }),
  neon: theme({
    name: 'neon',
    label: 'Neon Pulse',
    tagline: 'NIGHT CIRCUIT',
    accent: '#ff5ce1',
    accent2: '#22e6ff',
    onAccent: '#160a24',
    bg: '#0a0618',
    panel: '#150b33',
    panel2: '#1d0f45',
    text: '#f3e8ff',
    muted: '#9d8fd0',
    line: '#5b2d8f',
    font: SANS,
    extra:
      '[data-aries-theme="neon"] .card{border-color:#ff5ce1;box-shadow:0 0 18px rgba(255,92,225,.28)}' +
      '[data-aries-theme="neon"] .head h1{color:#ffffff;text-shadow:0 0 8px #ff5ce1,0 0 22px rgba(255,92,225,.7)}',
  }),
  vapor: theme({
    name: 'vapor',
    label: 'Vapor Sunset',
    tagline: 'A E S T H E T I C',
    accent: '#ff7ad9',
    accent2: '#4de3ff',
    onAccent: '#2a0f3d',
    bg: 'linear-gradient(180deg,#241040,#7a3bb0 55%,#ff8fd0 85%,#4de3ff)',
    panel: 'rgba(38,16,74,.88)',
    panel2: 'rgba(52,22,96,.88)',
    text: '#fff0fb',
    muted: '#d9a8e8',
    line: '#a55eea',
    font: SANS,
    extra:
      '[data-aries-theme="vapor"] .card{border:2px solid #4de3ff;border-radius:14px;box-shadow:6px 6px 0 #ff7ad9}' +
      '[data-aries-theme="vapor"] .head h1{font-style:italic;letter-spacing:.16em;text-transform:uppercase}',
  }),
  arcade: theme({
    name: 'arcade',
    label: 'Arcade Cabinet',
    tagline: 'PLAYER 1 READY',
    accent: '#ffd400',
    accent2: '#ff3860',
    onAccent: '#101034',
    bg: '#101034',
    panel: '#181848',
    panel2: '#1f1f58',
    text: '#f2f2ff',
    muted: '#8f8fc8',
    line: '#34348f',
    font: MONO,
    extra:
      '[data-aries-theme="arcade"] .card{border:4px solid #ffd400;border-radius:0;box-shadow:7px 7px 0 #ff3860}' +
      '[data-aries-theme="arcade"] .head h1{text-transform:uppercase;text-shadow:3px 3px 0 #ff3860}' +
      '[data-aries-theme="arcade"] *{font-family:' + MONO + '}',
  }),
  glass: theme({
    name: 'glass',
    label: 'Clear Glass',
    tagline: 'CRYSTAL CLEAR',
    accent: '#a8e6ff',
    accent2: '#c9a8ff',
    onAccent: '#0e2a3d',
    bg: 'linear-gradient(135deg,#16265e,#0e5a68 55%,#3a1a63)',
    panel: 'rgba(255,255,255,.09)',
    panel2: 'rgba(255,255,255,.13)',
    text: '#f0faff',
    muted: '#a9c8dc',
    line: 'rgba(255,255,255,.30)',
    font: SANS,
    extra:
      // Translucency via rgba backgrounds only — deliberately NO
      // backdrop-filter/blur (sandbox rule: blur kills frame rate).
      '[data-aries-theme="glass"] .card{border:1px solid rgba(255,255,255,.32);border-radius:22px;box-shadow:0 12px 40px rgba(0,0,0,.35)}' +
      '[data-aries-theme="glass"] .head h1{color:#ffffff;text-shadow:0 2px 14px rgba(168,230,255,.7)}',
  }),
};

// Fill in each theme's static CSS from its palette.
for (const t of Object.values(THEMES)) t.css = buildThemeCss(t);

/** Theme object for a name, or null when the name is not a theme. */
function getTheme(name) {
  const key = String(name || '').trim().toLowerCase();
  return THEMES[key] || null;
}

function pickRandomTheme(rnd = Math.random) {
  return THEME_NAMES[Math.floor(rnd() * THEME_NAMES.length)];
}

/** Map a stored DB value to a concrete theme name. */
function pickFromStored(stored) {
  const s = String(stored || '').trim().toLowerCase();
  if (THEMES[s]) return s;
  return pickRandomTheme(); // 'auto', unknown, or empty -> random pick
}

/**
 * Resolve the owner's stored theme choice to a concrete theme name.
 * Reads DB key 'richTheme' (default 'auto'). See the header contract.
 */
function resolveThemeName(db) {
  try {
    if (db && typeof db.getValue === 'function') {
      const v = db.getValue('richTheme', 'auto');
      if (v && typeof v.then === 'function') {
        return v.then(pickFromStored, () => pickRandomTheme());
      }
      return pickFromStored(v);
    }
  } catch (_) { /* fall through to 'auto' behaviour */ }
  return pickRandomTheme();
}

/**
 * Wrap inner HTML in a theme's static CSS shell.
 *   - Full HTML document (has a <body>): the <style> is injected
 *     into <head> and <body> gains data-aries-theme="<name>" — no
 *     wrapper div, so the document stays valid and is not
 *     double-styled (the theme rules override the card's base CSS
 *     by specificity + later position).
 *   - Fragment: a <style> block + <div class="aries-theme"
 *     data-aries-theme="<name>"> wrapper around the fragment.
 * An unknown theme name (including 'auto') resolves to a random
 * theme, so this always returns a themed string. Non-string input
 * is treated as empty.
 */
function themedShell(themeName, innerHtml) {
  const theme = getTheme(themeName) || getTheme(pickRandomTheme());
  const styleTag = `<style id="aries-theme-css">${theme.css}</style>`;
  const html = String(innerHtml || '');
  if (/<body[^>]*>/i.test(html)) {
    let out = html;
    if (/<\/head>/i.test(out)) {
      out = out.replace(/<\/head>/i, () => styleTag + '</head>');
    } else {
      out = out.replace(/<body/i, () => styleTag + '<body');
    }
    out = out.replace(/<body([^>]*)>/i, (m, attrs) => {
      const cleaned = String(attrs || '').replace(/\sdata-aries-theme="[^"]*"/i, '');
      return `<body${cleaned} data-aries-theme="${theme.name}">`;
    });
    return out;
  }
  return `${styleTag}<div class="aries-theme" data-aries-theme="${theme.name}">${html}</div>`;
}

module.exports = {
  THEME_NAMES,
  THEMES,
  getTheme,
  resolveThemeName,
  themedShell,
};
