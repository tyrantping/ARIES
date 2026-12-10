'use strict';

/* ARIES MD dashboard frontend — plain fetch, no frameworks, no CDN. */

const $ = (id) => document.getElementById(id);
const app = $('app');
const loginView = $('loginView');
const logoutBtn = $('logoutBtn');

function show(el, visible) {
  el.hidden = !visible;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function api(path, options) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...(options || {}),
  });
  if (res.status === 401) {
    showLogin();
    throw new Error('Not logged in.');
  }
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) throw new Error((body && body.error) || `Request failed (${res.status}).`);
  return body;
}

function showLogin() {
  show(app, false);
  show(loginView, true);
  show(logoutBtn, false);
}

function showApp() {
  show(loginView, false);
  show(app, true);
  show(logoutBtn, true);
}

function fmtUptime(seconds) {
  const s = Number(seconds) || 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function setBadge(state) {
  const badge = $('connBadge');
  badge.textContent = state || 'unknown';
  badge.className = 'badge ' + (state === 'open' ? 'badge-ok'
    : state === 'close' || state === 'failed' ? 'badge-bad' : 'badge-unknown');
}

async function loadPublicUrl() {
  // No auth needed (/api/public-url is public). Static-first default:
  // if the fetch fails, fall back to the origin this page was loaded from.
  const fallback = window.location.origin;
  const setAll = (url, source) => {
    document.querySelectorAll('[id="publicUrlLink"]').forEach((a) => {
      a.href = url;
      a.textContent = url;
    });
    document.querySelectorAll('[id="publicUrlText"]').forEach((el) => {
      el.textContent = source ? `Detected via ${source}.` : '';
    });
  };
  setAll(fallback, null);
  try {
    const res = await fetch('/api/public-url');
    if (!res.ok) return;
    const body = await res.json();
    if (body && body.url) setAll(body.url, body.source);
  } catch {
    // Keep the origin fallback; hide nothing — the link still works.
  }
}

async function loadStatus() {
  const st = await api('/api/status');
  $('stBot').textContent = st.botName;
  $('stVersion').textContent = st.version;
  $('stUptime').textContent = fmtUptime(st.uptimeSeconds);
  $('stConn').textContent = st.connection;
  $('stPlugins').textContent = `${st.plugins.enabled}/${st.plugins.count} enabled`;
  $('stCommands').textContent = String(st.commands);
  $('stToggles').textContent = st.toggles.enabled.length
    ? st.toggles.enabled.join(', ') : 'none';
  setBadge(st.connection);
}

async function loadPairing() {
  const p = await api('/api/pairing');
  $('pairIdentity').textContent = `Linking as ${p.identityLabel || 'unknown'}`;
  $('pairStatus').textContent = p.status;
  show($('pairCodeWrap'), !!p.code);
  if (p.code) $('pairCode').textContent = p.code;
  show($('pairQrWrap'), !!p.qr);
  if (p.qr) $('pairQr').src = p.qr;
  show($('pairError'), !!p.error);
  if (p.error) $('pairError').textContent = p.error;
}

async function loadPlugins() {
  const data = await api('/api/plugins');
  const list = $('pluginList');
  const plugins = data.plugins || [];
  if (plugins.length === 0) {
    list.innerHTML = '<p class="empty">No plugins loaded.</p>';
  } else {
    list.innerHTML = '';
    for (const p of plugins) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = `<div class="meta"><div class="name">${esc(p.name)}</div>` +
        `<div class="desc">${esc(p.category || '')} · ${(p.commands || []).map(esc).join(', ')}</div>` +
        (p.description ? `<div class="desc">${esc(p.description)}</div>` : '') + '</div>';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toggle-pill ' + (p.enabled === false ? 'off' : 'on');
      btn.textContent = p.enabled === false ? 'Disabled' : 'Enabled';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await api(`/api/plugins/${encodeURIComponent(p.name)}/toggle`, {
            method: 'POST',
            body: JSON.stringify({ enabled: p.enabled === false }),
          });
          await loadPlugins();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
      const actions = document.createElement('div');
      actions.className = 'actions';
      actions.appendChild(btn);
      row.appendChild(actions);
      list.appendChild(row);
    }
  }
  const errs = data.errors || [];
  show($('pluginErrors'), errs.length > 0);
  if (errs.length > 0) {
    $('pluginErrors').textContent = errs.map((e) => `${e.file}: ${e.error}`).join('\n');
  }
}

async function loadToggles() {
  const data = await api('/api/toggles');
  const toggles = data.toggles || {};
  const list = $('toggleList');
  const names = Object.keys(toggles).sort();
  if (names.length === 0) {
    list.innerHTML = '<p class="empty">No toggles set yet.</p>';
    return;
  }
  list.innerHTML = '';
  for (const name of names) {
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<div class="meta"><div class="name">${esc(name)}</div></div>`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toggle-pill ' + (toggles[name] ? 'on' : 'off');
    btn.textContent = toggles[name] ? 'On' : 'Off';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api('/api/toggles', {
          method: 'POST',
          body: JSON.stringify({ name, enabled: !toggles[name] }),
        });
        await loadToggles();
      } catch (err) {
        alert(err.message);
        btn.disabled = false;
      }
    });
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.appendChild(btn);
    row.appendChild(actions);
    list.appendChild(row);
  }
}

async function loadSettings() {
  const s = await api('/api/settings');
  $('aiProvider').textContent = s.ai.provider || '—';
  $('aiModel').textContent = s.ai.model || '—';
  $('aiKeySet').textContent = s.ai.keySet ? 'SET (value hidden)' : 'NOT SET';
  $('aiBaseSet').textContent = s.ai.baseUrlSet ? 'SET (value hidden)' : 'NOT SET';
  $('setBot').textContent = s.botName;
  $('setPrefix').textContent = s.prefix;
  $('setBrowser').textContent = `${s.waBrowser} (${s.identityLabel})`;
  $('setMaxDl').textContent = `${s.maxDownloadMb} MB`;
  $('setEvolve').textContent = `every ${s.evolveCheckIntervalHours}h`;
}

function proposalRow(p, actions) {
  const row = document.createElement('div');
  row.className = 'row';
  const files = (p.files || []).map((f) => f.path).join(', ');
  const tests = p.testResults
    ? `<div class="desc">Tests: ${esc(JSON.stringify(p.testResults))}</div>` : '';
  const scan = p.securityScan
    ? `<div class="desc">Security scan: ${esc(JSON.stringify(p.securityScan))}</div>` : '';
  row.innerHTML = `<div class="meta"><div class="name">${esc(p.title || p.id)}</div>` +
    `<div class="desc">${esc(p.id)} · ${esc(p.status)} · ${esc(files)}</div>` +
    (p.description ? `<div class="desc">${esc(p.description)}</div>` : '') +
    tests + scan + '</div>';
  if (actions) {
    const wrap = document.createElement('div');
    wrap.className = 'actions';
    for (const a of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn' + (a.danger ? ' btn-danger' : '');
      btn.textContent = a.label;
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await api(`/api/evolve/${encodeURIComponent(p.id)}/${a.action}`, { method: 'POST', body: '{}' });
          await loadEvolve();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
      wrap.appendChild(btn);
    }
    row.appendChild(wrap);
  }
  return row;
}

async function loadEvolve() {
  const data = await api('/api/evolve/proposals');
  $('evolveSummary').textContent =
    `Dashboard version ${data.version} · ${data.pluginCount} plugins loaded. ` +
    (data.note || '');
  $('evolveUpdates').textContent = data.updatesAvailable
    ? `Available updates: ${data.updatesAvailable}`
    : 'Available updates: none reported yet.';
  const byStatus = (status) => (data.proposals || []).filter((p) => p.status === status);
  const fill = (el, items, actions) => {
    const box = $(el);
    box.innerHTML = '';
    if (items.length === 0) {
      box.innerHTML = '<p class="empty">None.</p>';
      return;
    }
    for (const p of items) box.appendChild(proposalRow(p, actions));
  };
  fill('evolvePending', byStatus('pending'), [
    { label: 'Approve', action: 'approve' },
    { label: 'Reject', action: 'reject', danger: true },
  ]);
  fill('evolveApproved', byStatus('approved'), [
    { label: 'Rollback', action: 'rollback', danger: true },
  ]);
  fill('evolveRejected', byStatus('rejected'), null);
  const hist = $('evolveHistory');
  hist.innerHTML = '';
  const history = data.history || [];
  if (history.length === 0) {
    hist.innerHTML = '<p class="empty">No history yet.</p>';
  } else {
    for (const h of history.slice(-20).reverse()) {
      const row = document.createElement('div');
      row.className = 'row';
      row.innerHTML = `<div class="meta"><div class="name">${esc(h.type || 'event')}</div>` +
        `<div class="desc">${esc(h.proposalId || '')} · ${esc(h.title || '')} · ` +
        `${h.createdAt || h.at ? new Date(h.createdAt || h.at).toLocaleString() : ''}</div></div>`;
      hist.appendChild(row);
    }
  }
}

async function loadLogs() {
  const data = await api('/api/logs');
  $('logPre').textContent = (data.lines || []).join('\n') || 'No log lines yet.';
}

async function loadDiagnostics() {
  const d = await api('/api/diagnostics');
  $('dgNode').textContent = d.node;
  $('dgPlatform').textContent = `${d.platform} (${d.arch})`;
  $('dgBaileys').textContent = d.versions.baileys;
  $('dgExpress').textContent = d.versions.express;
  $('dgPluginErrors').textContent = d.pluginErrors.length === 0
    ? 'none' : d.pluginErrors.map((e) => e.error).join('; ');
}

async function loadAll() {
  await Promise.all([
    loadStatus().catch((e) => { if (e.message !== 'Not logged in.') console.error(e); }),
    loadPairing().catch(() => {}),
    loadPlugins().catch(() => {}),
    loadToggles().catch(() => {}),
    loadSettings().catch(() => {}),
    loadEvolve().catch(() => {}),
    loadLogs().catch(() => {}),
    loadDiagnostics().catch(() => {}),
  ]);
}

$('loginForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const errBox = $('loginError');
  show(errBox, false);
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: $('password').value }),
    });
    if (!res.ok) {
      show(errBox, true);
      errBox.textContent = 'Wrong password. Try again.';
      return;
    }
    $('password').value = '';
    showApp();
    await loadAll();
  } catch {
    show(errBox, true);
    errBox.textContent = 'Login failed. Is the bot running?';
  }
});

logoutBtn.addEventListener('click', async () => {
  try { await fetch('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
  showLogin();
});

$('refreshStatusBtn').addEventListener('click', () => loadStatus().catch((e) => alert(e.message)));
$('refreshPairBtn').addEventListener('click', () => loadPairing().catch((e) => alert(e.message)));
$('refreshEvolveBtn').addEventListener('click', () => loadEvolve().catch((e) => alert(e.message)));
$('refreshLogsBtn').addEventListener('click', () => loadLogs().catch((e) => alert(e.message)));
$('refreshDiagBtn').addEventListener('click', () => loadDiagnostics().catch((e) => alert(e.message)));

$('toggleForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const name = $('toggleName').value.trim();
  if (!name) return;
  try {
    await api('/api/toggles', { method: 'POST', body: JSON.stringify({ name, enabled: true }) });
    $('toggleName').value = '';
    await loadToggles();
  } catch (err) {
    alert(err.message);
  }
});

// Try to resume an existing session; otherwise show the login form.
(async () => {
  loadPublicUrl();
  try {
    await api('/api/status');
    showApp();
    await loadAll();
  } catch {
    showLogin();
  }
  // Pairing state changes while the user watches; status every 30s.
  setInterval(() => { loadPairing().catch(() => {}); }, 5000);
  setInterval(() => { loadStatus().catch(() => {}); }, 30000);
})();
