'use strict';

/**
 * lib/richHtml.js — static-first Rich HTML card builder for WhatsApp.
 *
 * WhatsApp's Rich HTML sandbox (Android WebView, air-gapped):
 *   - fetch / XHR / WebSocket always fail
 *   - remote https media never loads
 *   - storage throws, eval/WASM blocked, outbound links suppressed
 *   - <audio> play() rejects; Web Audio works for short clips
 *   - cards >= 500KB are silently dropped; <500KB is the safe target
 *   - scrolling far away destroys the WebView and resets JS state
 *
 * So: page 0 is fully rendered in the server HTML (no display:none-until-JS),
 * JS only enhances (paging, clock, blips) inside try/catch, and video/audio
 * are honest native fallbacks, never promised in-card.
 */

const MAX_CARD_BYTES = 500 * 1024;

// Rich themes (1.0.8): the menu card is themed by INJECTING the theme
// CSS into its <head> and tagging <body data-aries-theme="…"> —
// themedShell's full-document path — rather than wrapping the card in
// another div, because buildMenuCard already returns a complete HTML
// document and a wrapper div around it would be invalid. The theme
// rules are scoped under [data-aries-theme="…"], so they override the
// base MENU_CSS below by specificity and by coming later in <head>,
// without removing it: 'classic' reproduces the 1.0.5 dark/gold look
// exactly, so the current appearance is preserved as a choice.
const { getTheme, resolveThemeName, themedShell } = require('./richThemes');

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const BASE_CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: system-ui, -apple-system, sans-serif; background: #0b141a; color: #e9edef; padding: 14px; }
  .card { max-width: 560px; margin: 0 auto; background: #111b21; border: 1px solid #233138; border-radius: 16px; overflow: hidden; }
  .head { padding: 16px; background: #1f2c34; border-bottom: 1px solid #233138; }
  .head h1 { font-size: 20px; letter-spacing: 1px; }
  .head p { font-size: 12px; color: #8696a0; margin-top: 4px; }
  .page { display: none; padding: 16px; }
  .page.active { display: block; }
  .page h2 { font-size: 16px; margin-bottom: 10px; color: #00a884; }
  .cmd { display: flex; justify-content: space-between; padding: 8px 4px; border-bottom: 1px solid #1f2c34; font-size: 14px; }
  .cmd b { color: #e9edef; }
  .cmd span { color: #8696a0; font-size: 13px; text-align: right; }
  .nav { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-top: 1px solid #233138; }
  .nav button { background: #00a884; color: #06281f; border: 0; border-radius: 999px; padding: 8px 16px; font-weight: 700; font-size: 14px; }
  .nav button:disabled { opacity: .35; }
  .dots { display: flex; gap: 6px; }
  .dots i { width: 8px; height: 8px; border-radius: 50%; background: #374045; display: block; }
  .dots i.on { background: #00a884; }
  .foot { padding: 10px 16px; font-size: 12px; color: #8696a0; text-align: center; }
  .note { font-size: 13px; color: #ffd279; background: #2a2a1a; border: 1px solid #4a4a22; border-radius: 10px; padding: 10px 12px; margin-top: 12px; line-height: 1.5; }
  .clock { font-size: 12px; color: #8696a0; }
  .track { padding: 10px 4px; border-bottom: 1px solid #1f2c34; }
  .track b { font-size: 14px; }
  .track span { display: block; font-size: 12px; color: #8696a0; margin-top: 2px; }
  .copybtn { background: #1f2c34; color: #e9edef; border: 1px solid #374045; border-radius: 8px; padding: 6px 10px; font-size: 12px; }
  .fade { transition: opacity .25s ease, transform .25s ease; }
`;

/** Shared page-switching + clock + blip script. No network, no storage. */
function pageScript(pageCount) {
  return `
<script>
(function () {
  try {
    var pages = document.querySelectorAll('.page');
    var dots = document.querySelectorAll('.dots i');
    var prevBtn = document.getElementById('prevBtn');
    var nextBtn = document.getElementById('nextBtn');
    var idx = 0;
    function show(i) {
      if (i < 0) i = 0;
      if (i >= pages.length) i = pages.length - 1;
      idx = i;
      for (var k = 0; k < pages.length; k++) {
        pages[k].classList.toggle('active', k === idx);
      }
      for (var d = 0; d < dots.length; d++) {
        dots[d].classList.toggle('on', d === idx);
      }
      if (prevBtn) prevBtn.disabled = idx === 0;
      if (nextBtn) nextBtn.disabled = idx === pages.length - 1;
    }
    if (prevBtn) prevBtn.addEventListener('click', function () { show(idx - 1); blip(); });
    if (nextBtn) nextBtn.addEventListener('click', function () { show(idx + 1); blip(); });
    var startX = null;
    document.addEventListener('touchstart', function (e) {
      try { startX = e.touches[0].clientX; } catch (err) { startX = null; }
    }, { passive: true });
    document.addEventListener('touchend', function (e) {
      try {
        if (startX === null) return;
        var dx = e.changedTouches[0].clientX - startX;
        if (dx < -50) show(idx + 1);
        else if (dx > 50) show(idx - 1);
        startX = null;
      } catch (err) { /* ignore */ }
    }, { passive: true });
    window.__ariesShowPage = show;
  } catch (err) { /* static content already visible; paging is enhancement only */ }

  try {
    var clock = document.getElementById('ariesClock');
    if (clock) {
      var tick = function () {
        try { clock.textContent = new Date().toLocaleTimeString(); } catch (err) {}
      };
      tick();
      setInterval(tick, 1000);
    }
  } catch (err) { /* clock is cosmetic */ }
})();

/* Tiny WebAudio blip — user-gesture only, guarded. */
function blip(freq) {
  try {
    window.__ariesAudio = window.__ariesAudio || null;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!window.__ariesAudio) window.__ariesAudio = new AC();
    var ctx = window.__ariesAudio;
    if (ctx.state === 'suspended') ctx.resume();
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq || 660;
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.13);
  } catch (err) { /* audio is optional */ }
}

function copyText(text) {
  try {
    var ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  } catch (err) { /* clipboard is best-effort in the sandbox */ }
}
</script>`;
}

function navHtml(pageCount) {
  let dots = '';
  for (let i = 0; i < pageCount; i++) dots += `<i class="${i === 0 ? 'on' : ''}"></i>`;
  return `
  <div class="nav">
    <button id="prevBtn" disabled>PREV</button>
    <div class="dots">${dots}</div>
    <button id="nextBtn"${pageCount <= 1 ? ' disabled' : ''}>NEXT</button>
  </div>`;
}

/** Bare command name: drop argument placeholders but keep a plain-word
 * subcommand (e.g. 'evolve status'). Mirrors the helper in
 * plugins/commands/menu.js. */
function bareCommand(cmd) {
  const parts = String(cmd || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  let out = parts[0];
  if (parts.length > 1 && /^[a-z]+$/i.test(parts[1])) out += ' ' + parts[1];
  return out;
}

/** Dark/gold ARIES theme for the menu card (1.0.5): the ✚ "Chromate
 * cross" motif — a row of ✚ crosses across the header and a ✚ bullet
 * before every command — on a dark background with gold accents.
 * Overrides BASE_CSS; video/player cards keep the shared theme. */
const MENU_CSS = `
  body { background: #14100a; color: #f5eeda; }
  .card { background: #1a1710; border: 1px solid #c9a227; }
  .head { background: #241d0d; border-bottom: 1px solid #c9a227; }
  .head h1 { color: #d4af37; }
  .head p { color: #b8a86a; }
  .crosses { color: #d4af37; font-size: 13px; letter-spacing: 6px; margin-bottom: 6px; }
  .page h2 { color: #d4af37; }
  .cmd { border-bottom: 1px solid #2e2614; }
  .cmd b { color: #f5eeda; }
  .cmd .x { color: #d4af37; margin-right: 8px; }
  .nav button { background: #d4af37; color: #241d0d; }
  .dots i.on { background: #d4af37; }
  .foot { color: #b8a86a; }
`;

/**
 * Resolve which theme the menu card uses (1.0.8). Precedence:
 *   1. an explicit themeName option (a valid theme name, or 'auto')
 *   2. a db option (any object with getValue, e.g. the ARIES database)
 *   3. the real database's stored 'richTheme' value
 *   4. 'auto' behaviour (random pick) when the DB cannot be read.
 * Always returns a concrete theme name from THEME_NAMES.
 */
function resolveMenuTheme(o) {
  const opt = o && typeof o.themeName === 'string' ? o.themeName.trim().toLowerCase() : '';
  if (opt) {
    if (getTheme(opt)) return opt;
    if (opt === 'auto') return resolveThemeName(null);
    // Unknown explicit name: fall through to the stored choice.
  }
  const db = o && o.db ? o.db : null;
  if (db) {
    const r = resolveThemeName(db);
    return typeof r === 'string' ? r : 'classic';
  }
  try {
    const realDb = require('./database');
    const r = resolveThemeName(realDb);
    if (typeof r === 'string') return r;
  } catch (_) { /* DB unreadable — fall through to auto */ }
  return resolveThemeName(null);
}

/**
 * buildMenuCard({ botName, version, categories, prefix, themeName?, db? })
 * categories: [{ name, commands: [{ cmd, desc }] }]
 * Page 0 is rendered active in the server HTML.
 * Rows show ONLY the command name (1.0.5) — no arguments, no
 * description. A description is rendered only when a caller passes a
 * non-empty desc (kept for backward compatibility with other callers);
 * the menu itself passes none. Command names are bare (anything after
 * the first space is stripped).
 * The card is themed (1.0.8) with the current 'richTheme' choice —
 * see resolveMenuTheme — and the footer names the active theme.
 */
function buildMenuCard(input) {
  const o = input || {};
  const botName = esc(o.botName || 'ARIES MD');
  const version = esc(o.version || '1.0.7');
  const prefix = esc(o.prefix || '.');
  const categories = Array.isArray(o.categories) ? o.categories : [];
  const themeName = resolveMenuTheme(o);
  const theme = getTheme(themeName) || getTheme('classic');

  const pages = categories.map((cat, i) => {
    const rows = (cat.commands || []).map((c) => {
      const bare = bareCommand(c.cmd);
      const desc = c.desc ? `<span>${esc(c.desc)}</span>` : '';
      return `
      <div class="cmd"><span class="x">✚</span><b>${esc(prefix)}${esc(bare)}</b>${desc}</div>`;
    }).join('');
    return `<section class="page${i === 0 ? ' active' : ''}"><h2>✚ ${esc(cat.name)}</h2>${rows || '<p>No commands in this category yet.</p>'}</section>`;
  }).join('');

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${BASE_CSS}${MENU_CSS}</style></head>
<body><div class="card fade">
  <div class="head"><div class="crosses">✚ ✚ ✚ ✚ ✚ ✚ ✚ ✚ ✚ ✚</div><h1>${botName}</h1><p>Version ${version} &middot; Prefix ${prefix} &middot; <span class="clock" id="ariesClock"></span></p></div>
  ${pages || '<section class="page active"><p>No categories yet.</p></section>'}
  ${navHtml(Math.max(categories.length, 1))}
  <div class="foot">Swipe or use PREV / NEXT to browse categories.<br>Theme: ${esc(theme.label)} (${esc(theme.name)}) &middot; change with .richtheme<br>Rich HTML is an undocumented Meta AI card — rendered on Android (Sep 2026 audit); iOS/Web untested. If it does not render, use .menu 1.</div>
</div>${pageScript(Math.max(categories.length, 1))}</body></html>`;
  // Inject the theme (CSS into <head> + data-aries-theme on <body>);
  // the menu card is a full document, so themedShell injects rather
  // than wrapping it in a div. The theme name in the footer above is
  // the resolved concrete theme, not the stored 'auto' setting.
  return themedShell(theme.name, html);
}

/** Video preview card — preview ONLY, honest about native playback. */
function buildVideoPreviewCard(input) {
  const o = input || {};
  const title = esc(o.title || 'Video');
  const note = esc(o.note || '');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${BASE_CSS}</style></head>
<body><div class="card fade">
  <div class="head"><h1>${title}</h1><p>Video preview</p></div>
  <section class="page active">
    <p style="font-size:14px;line-height:1.5;">${note}</p>
    <div class="note">Video plays as a native WhatsApp message below this card &mdash; in-card playback is not supported by WhatsApp's HTML sandbox.</div>
  </section>
</div>${pageScript(1)}</body></html>`;
}

/** Player card — track list only; no <audio>, no download links. */
function buildPlayerCard(input) {
  const o = input || {};
  const title = esc(o.title || 'Player');
  const tracks = Array.isArray(o.tracks) ? o.tracks : [];
  const rows = tracks.map((t) => `
    <div class="track"><b>${esc(t.title || 'Untitled')}</b><span>${esc(t.artist || '')}${t.duration ? ' &middot; ' + esc(t.duration) : ''}</span></div>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${BASE_CSS}</style></head>
<body><div class="card fade">
  <div class="head"><h1>${title}</h1><p>${tracks.length} track${tracks.length === 1 ? '' : 's'}</p></div>
  <section class="page active">${rows || '<p>No tracks.</p>'}
    <div class="note">Audio is sent as a native WhatsApp voice/audio message below this card &mdash; in-card playback is not supported by WhatsApp's HTML sandbox.</div>
  </section>
</div>${pageScript(1)}</body></html>`;
}

/**
 * validateCard(html) — returns { ok, size, violations[] }.
 * Checks: fetch(, XMLHttpRequest, WebSocket, http src/href, backdrop-filter,
 * blur(), conic-gradient animation, size >= 500KB.
 */
function validateCard(html) {
  const violations = [];
  const size = Buffer.byteLength(html || '', 'utf8');
  const h = html || '';
  if (/fetch\s*\(/.test(h)) violations.push('fetch() is not allowed in Rich HTML cards.');
  if (/XMLHttpRequest/.test(h)) violations.push('XMLHttpRequest is not allowed in Rich HTML cards.');
  if (/WebSocket/.test(h)) violations.push('WebSocket is not allowed in Rich HTML cards.');
  if (/\bsrc\s*=\s*["']https?:\/\//i.test(h)) violations.push('Remote src URLs are not allowed (media never loads in the sandbox).');
  if (/\bhref\s*=\s*["']https?:\/\//i.test(h)) violations.push('Remote href URLs are not allowed (outbound links are suppressed).');
  if (/backdrop-filter/i.test(h)) violations.push('backdrop-filter is not allowed (kills frame rate on mid-tier phones).');
  if (/filter\s*:\s*blur/i.test(h)) violations.push('blur() filter is not allowed (kills frame rate).');
  if (/conic-gradient/i.test(h) && /animation/i.test(h)) violations.push('Animated conic-gradient is not allowed.');
  if (size >= MAX_CARD_BYTES) violations.push(`Card is ${size} bytes — must stay under 500KB.`);
  return { ok: violations.length === 0, size, violations };
}

module.exports = {
  buildMenuCard,
  buildVideoPreviewCard,
  buildPlayerCard,
  validateCard,
  MAX_CARD_BYTES,
};
