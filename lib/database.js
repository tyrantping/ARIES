'use strict';

/**
 * lib/database.js — JSON-file store at data/aries.json.
 * Atomic writes (write tmp + rename). Collections:
 *   config, toggles, plugins, evolve {proposals, history}, logs
 * (logs: last 200 entries, in-memory only — never written to the JSON file).
 * No secrets are stored in plaintext logs.
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'aries.json');
const TMP_FILE = path.join(DATA_DIR, 'aries.json.tmp');

const DEFAULT_STATE = {
  config: {},
  toggles: {},
  plugins: {},
  evolve: { proposals: {}, history: [] },
  // Auto-detected owner: the linked WhatsApp account (digits only).
  // Set on first successful link; env OWNER_NUMBER always wins over it.
  owner: null,
  // Generic non-boolean settings (menu appearance, autoreact emoji, …).
  // Toggles stay boolean-only via getToggle/setToggle.
  values: {},
};

let state = null;
const logs = []; // in-memory only, max 200
let saveTimer = null;
let saveScheduled = false;

function load() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      state = {
        ...DEFAULT_STATE,
        ...parsed,
        evolve: { ...DEFAULT_STATE.evolve, ...(parsed.evolve || {}) },
      };
    } else {
      state = JSON.parse(JSON.stringify(DEFAULT_STATE));
      saveSync();
    }
  } catch (err) {
    // Corrupt file: start fresh but keep a copy for diagnosis.
    try {
      const bak = DB_FILE + '.corrupt-' + Date.now();
      if (fs.existsSync(DB_FILE)) fs.renameSync(DB_FILE, bak);
    } catch { /* best effort */ }
    state = JSON.parse(JSON.stringify(DEFAULT_STATE));
    saveSync();
  }
  return state;
}

function ensureLoaded() {
  if (!state) load();
}

function saveSync() {
  ensureLoaded();
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(TMP_FILE, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(TMP_FILE, DB_FILE);
  } catch (err) {
    // Surface write failures loudly; the caller decides what to do.
    throw new Error(`database save failed: ${err.message}`);
  }
}

/** Debounced save — coalesces rapid sets into one write. */
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      saveSync();
    } catch { /* logged by caller paths that care; keep going */ }
  }, 250);
  if (saveTimer.unref) saveTimer.unref();
}

function get(key, fallback) {
  ensureLoaded();
  return state[key] === undefined ? fallback : state[key];
}

function set(key, value) {
  ensureLoaded();
  state[key] = value;
  scheduleSave();
  return value;
}

/* ---- toggles ---- */
function getToggle(name, fallback) {
  ensureLoaded();
  const v = state.toggles[name];
  return v === undefined ? fallback : v;
}

function setToggle(name, value) {
  ensureLoaded();
  state.toggles[name] = !!value;
  scheduleSave();
  return state.toggles[name];
}

/* ---- generic values (strings / numbers, not booleans) ---- */
function getValue(key, fallback) {
  ensureLoaded();
  const v = state.values[key];
  return v === undefined ? fallback : v;
}

function setValue(key, value) {
  ensureLoaded();
  state.values[key] = value;
  scheduleSave();
  return value;
}

/* ---- auto-detected owner ---- */
function getDetectedOwner() {
  ensureLoaded();
  const o = state.owner;
  if (!o) return null;
  if (typeof o === 'string') return { digits: o.replace(/[^0-9]/g, ''), source: 'detected' };
  return o;
}

function setDetectedOwner(digits, lid) {
  ensureLoaded();
  const d = String(digits || '').replace(/[^0-9]/g, '');
  if (!d) return null;
  const l = lid ? String(lid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '') : null;
  // Keep a previously stored LID when the new call has none.
  const prev = state.owner && typeof state.owner === 'object' ? state.owner : null;
  state.owner = {
    digits: d,
    lid: l || (prev && prev.lid ? String(prev.lid).replace(/[^0-9]/g, '') || null : null),
    source: 'detected',
    detectedAt: new Date().toISOString(),
  };
  scheduleSave();
  return state.owner;
}

/* ---- plugin enable/disable state ---- */
function getPluginState(name) {
  ensureLoaded();
  return state.plugins[name] || { enabled: true };
}

function setPluginState(name, patch) {
  ensureLoaded();
  state.plugins[name] = { ...getPluginState(name), ...patch };
  scheduleSave();
  return state.plugins[name];
}

/* ---- evolve proposals / history ---- */
function addProposal(proposal) {
  ensureLoaded();
  state.evolve.proposals[proposal.id] = proposal;
  scheduleSave();
  return proposal;
}

function getProposal(id) {
  ensureLoaded();
  return state.evolve.proposals[id] || null;
}

function listProposals() {
  ensureLoaded();
  return Object.values(state.evolve.proposals);
}

function updateProposal(id, patch) {
  ensureLoaded();
  const p = state.evolve.proposals[id];
  if (!p) return null;
  Object.assign(p, patch);
  scheduleSave();
  return p;
}

function addHistory(entry) {
  ensureLoaded();
  state.evolve.history.push({
    ...entry,
    at: entry.at || new Date().toISOString(),
  });
  if (state.evolve.history.length > 500) {
    state.evolve.history = state.evolve.history.slice(-500);
  }
  scheduleSave();
  return entry;
}

function listHistory() {
  ensureLoaded();
  return state.evolve.history.slice();
}

/* ---- in-memory logs (never persisted to the JSON file) ---- */
function addLog(entry) {
  logs.push({ ...entry, at: entry.at || new Date().toISOString() });
  if (logs.length > 200) logs.splice(0, logs.length - 200);
}

function getLogs() {
  return logs.slice();
}

/* ---- test / lifecycle helpers ---- */
function flush() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  saveSync();
}

function _resetForTests() {
  state = JSON.parse(JSON.stringify(DEFAULT_STATE));
  logs.length = 0;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
}

load();

module.exports = {
  load,
  get,
  set,
  getValue,
  setValue,
  getDetectedOwner,
  setDetectedOwner,
  getToggle,
  setToggle,
  getPluginState,
  setPluginState,
  addProposal,
  getProposal,
  listProposals,
  updateProposal,
  addHistory,
  listHistory,
  addLog,
  getLogs,
  saveSync,
  flush,
  _resetForTests,
};
