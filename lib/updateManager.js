'use strict';

/**
 * lib/updateManager.js — Evolve engine core.
 * The AI call itself lives elsewhere; AI-generated text is passed in here.
 * Proposals: unique id `EV-YYYYMMDD-XXXX`, 24h expiry, single-use.
 * approveProposal: owner check, expiry check, already-used check, backup
 * affected files to backups/<id>/, write files (path-traversal protected —
 * must stay inside the project), node --check each written JS file, run a
 * plugin load check, auto-rollback from backup on any failure.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const db = require('./database');
const logger = require('./logger');
const { config } = require('../config');
const { isOwnerJid } = require('../auth/owner');

const PROJECT_ROOT = path.join(__dirname, '..');
const BACKUPS_DIR = path.join(PROJECT_ROOT, 'backups');
const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000; // 24h

let proposalCounter = 0;

function generateProposalId() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  proposalCounter = (proposalCounter + 1) % 10000;
  const seq = String(proposalCounter).padStart(4, '0');
  const id = `EV-${ymd}-${seq}`;
  if (db.getProposal(id)) return generateProposalId(); // collision guard
  return id;
}

function isExpired(proposal) {
  return Date.now() > proposal.expiresAt;
}

/**
 * Resolve a proposal file path safely — must stay inside the project root.
 * Throws on traversal.
 */
function resolveProjectPath(relPath) {
  if (!relPath || typeof relPath !== 'string') throw new Error('Missing file path.');
  const resolved = path.resolve(PROJECT_ROOT, relPath);
  const rel = path.relative(PROJECT_ROOT, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path traversal blocked: "${relPath}" is outside the project.`);
  }
  return resolved;
}

function createProposal(input) {
  const p = input || {};
  if (!p.title) throw new Error('Proposal requires a title.');
  if (!Array.isArray(p.files) || p.files.length === 0) {
    throw new Error('Proposal requires at least one file.');
  }
  for (const f of p.files) {
    if (!f.path || typeof f.content !== 'string') {
      throw new Error('Each proposal file needs {path, content}.');
    }
    resolveProjectPath(f.path); // validate now, fail fast on traversal
  }
  const now = Date.now();
  const proposal = {
    id: generateProposalId(),
    title: p.title,
    description: p.description || '',
    reason: p.reason || '',
    files: p.files.map((f) => ({ path: f.path, content: f.content })),
    testResults: p.testResults || null,
    securityScan: p.securityScan || null,
    risk: p.risk || 'unknown',
    status: 'pending',
    createdAt: now,
    expiresAt: now + PROPOSAL_TTL_MS,
    used: false,
    createdBy: p.createdBy || 'evolve',
  };
  db.addProposal(proposal);
  db.addHistory({ type: 'proposal-created', proposalId: proposal.id, title: proposal.title });
  logger.info('updateManager', `Proposal ${proposal.id} created (${proposal.files.length} files)`);
  return proposal;
}

function execFileAsync(file, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs || 15000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(`${file} failed: ${(stderr || err.message || '').trim()}`);
        e.stdout = stdout;
        e.stderr = stderr;
        reject(e);
      } else {
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    });
  });
}

async function nodeCheckFile(filePath) {
  await execFileAsync(process.execPath, ['--check', filePath], 15000);
}

/** Load-check: verify plugins still load after a change (fresh process). */
async function pluginLoadCheck() {
  const script = `
    const loader = require(${JSON.stringify(path.join(PROJECT_ROOT, 'lib', 'pluginLoader.js'))});
    const res = loader.load();
    if (res.errors.length > 0) {
      console.error(JSON.stringify(res.errors));
      process.exit(1);
    }
  `;
  await execFileAsync(process.execPath, ['-e', script], 20000);
}

function backupFiles(proposal) {
  const backupDir = path.join(BACKUPS_DIR, proposal.id);
  fs.mkdirSync(backupDir, { recursive: true });
  const backedUp = [];
  for (const f of proposal.files) {
    const target = resolveProjectPath(f.path);
    const rel = path.relative(PROJECT_ROOT, target);
    const dest = path.join(backupDir, rel);
    if (fs.existsSync(target)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(target, dest);
      backedUp.push({ path: f.path, existed: true });
    } else {
      backedUp.push({ path: f.path, existed: false });
    }
  }
  return { backupDir, backedUp };
}

function restoreFromBackup(proposal) {
  const backupDir = path.join(BACKUPS_DIR, proposal.id);
  if (!fs.existsSync(backupDir)) return false;
  for (const f of proposal.files) {
    const target = resolveProjectPath(f.path);
    const rel = path.relative(PROJECT_ROOT, target);
    const src = path.join(backupDir, rel);
    if (fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(src, target);
    } else if (fs.existsSync(target)) {
      // File did not exist before the proposal — remove the new file.
      fs.unlinkSync(target);
    }
  }
  return true;
}

async function approveProposal(id, ownerJid) {
  const proposal = db.getProposal(id);
  if (!proposal) return { ok: false, error: `No proposal with id ${id}.` };
  // Owner gate: 'dashboard' means the caller already passed dashboard
  // password auth. A WhatsApp JID must be the configured owner; if no
  // owner is configured, no JID may approve.
  if (ownerJid !== 'dashboard') {
    if (!ownerJid) return { ok: false, error: 'Owner identity is required to approve an update.' };
    // 1.0.4: the effective owner counts (env or auto-detected linked
    // account, digits or LID) — env-only here used to block the detected
    // owner from approving. If no owner exists at all, nobody may approve.
    const { resolveEffectiveOwnerJid } = require('../auth/owner');
    if (!resolveEffectiveOwnerJid(config, db)) {
      return { ok: false, error: 'No owner is known yet (link the bot or set OWNER_NUMBER) — approval is disabled.' };
    }
    if (!isOwnerJid(ownerJid, config, db)) {
      return { ok: false, error: 'Only the bot owner may approve updates.' };
    }
  }
  if (proposal.status !== 'pending') {
    return { ok: false, error: `Proposal ${id} is already ${proposal.status}.` };
  }
  if (proposal.used) return { ok: false, error: `Proposal ${id} has already been applied.` };
  if (isExpired(proposal)) {
    db.updateProposal(id, { status: 'expired' });
    return { ok: false, error: `Proposal ${id} expired at ${new Date(proposal.expiresAt).toISOString()}.` };
  }

  let backup = null;
  try {
    backup = backupFiles(proposal);

    // Write files.
    for (const f of proposal.files) {
      const target = resolveProjectPath(f.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.content, 'utf8');
    }

    // Syntax-check every written JS file.
    for (const f of proposal.files) {
      if (f.path.endsWith('.js')) {
        await nodeCheckFile(resolveProjectPath(f.path));
      }
    }

    // Plugin load check.
    await pluginLoadCheck();

    db.updateProposal(id, { status: 'approved', used: true, approvedBy: ownerJid || null, approvedAt: Date.now() });
    db.addHistory({ type: 'proposal-approved', proposalId: id, title: proposal.title, by: ownerJid || null });
    logger.info('updateManager', `Proposal ${id} approved and applied`);
    return { ok: true, id, backupDir: backup.backupDir };
  } catch (err) {
    logger.error('updateManager', `Proposal ${id} failed during apply: ${err.message} — rolling back`);
    try {
      if (backup) restoreFromBackup(proposal);
    } catch (rbErr) {
      logger.error('updateManager', `Rollback of ${id} failed: ${rbErr.message}`);
    }
    db.updateProposal(id, { status: 'failed', error: err.message });
    db.addHistory({ type: 'proposal-failed', proposalId: id, title: proposal.title, error: err.message });
    return { ok: false, error: `Apply failed and was rolled back: ${err.message}` };
  }
}

function rejectProposal(id, ownerJid) {
  const proposal = db.getProposal(id);
  if (!proposal) return { ok: false, error: `No proposal with id ${id}.` };
  if (proposal.status !== 'pending') {
    return { ok: false, error: `Proposal ${id} is already ${proposal.status}.` };
  }
  db.updateProposal(id, { status: 'rejected', rejectedBy: ownerJid || null, rejectedAt: Date.now() });
  db.addHistory({ type: 'proposal-rejected', proposalId: id, title: proposal.title, by: ownerJid || null });
  return { ok: true, id };
}

function rollbackProposal(id) {
  const proposal = db.getProposal(id);
  if (!proposal) return { ok: false, error: `No proposal with id ${id}.` };
  if (!proposal.used) return { ok: false, error: `Proposal ${id} was never applied — nothing to roll back.` };
  const restored = restoreFromBackup(proposal);
  if (!restored) return { ok: false, error: `No backup found for ${id}.` };
  db.updateProposal(id, { status: 'rolled-back', rolledBackAt: Date.now() });
  db.addHistory({ type: 'proposal-rolled-back', proposalId: id, title: proposal.title });
  logger.info('updateManager', `Proposal ${id} rolled back`);
  return { ok: true, id };
}

function listProposals(status) {
  const all = db.listProposals();
  return status ? all.filter((p) => p.status === status) : all;
}

function listHistory() {
  return db.listHistory();
}

/* ------------------------------------------------------------------ */
/* EVOLVE discovery pass (1.0.4) — runs on the first successful       */
/* connection open, plus on the existing periodic timer. It NEVER      */
/* installs anything and NEVER changes code: it only discovers.       */
/*   - counts pending proposals                                       */
/*   - best-effort npm-registry check for a newer Baileys (5s          */
/*     timeout; a blocked panel network is logged, not fatal)          */
/*   - plugin-load health (from the loader's recorded errors — no      */
/*     reload, so it cannot disturb running plugins)                  */
/* The result is stored in the DB (value 'evolveDiscovery') and       */
/* shown by `.evolve status` and /api/status.                         */
/* ------------------------------------------------------------------ */

let lastDiscovery = null;

function getLastDiscovery() {
  try {
    const stored = db.getValue('evolveDiscovery', null);
    if (stored) return stored;
  } catch { /* fall through to the in-memory copy */ }
  return lastDiscovery;
}

async function checkRegistryBaileys(timeoutMs) {
  const timeout = timeoutMs || 5000;
  let installed = null;
  try {
    installed = require('@whiskeysockets/baileys/package.json').version || null;
  } catch { /* installed version unknown */ }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
  try {
    const res = await fetch('https://registry.npmjs.org/@whiskeysockets/baileys/latest', {
      signal: controller ? controller.signal : undefined,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return { installed, latest: null, registryOk: false, registryError: `registry replied HTTP ${res.status}` };
    const json = await res.json();
    const latest = json && json.version ? String(json.version) : null;
    return { installed, latest, registryOk: true, registryError: null };
  } catch (err) {
    const blocked = err && (err.name === 'AbortError' || /abort/i.test(err.message || ''));
    return {
      installed,
      latest: null,
      registryOk: false,
      registryError: blocked
        ? 'registry check timed out (panel network may block npmjs.org)'
        : `registry check failed: ${err.message}`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runDiscoveryPass() {
  const startedAt = new Date().toISOString();
  logger.info('evolve', 'ARIES EVOLVE: discovery pass started.');
  try {
    const pending = listProposals('pending').length;
    const reg = await checkRegistryBaileys(5000);
    let pluginErrors = [];
    try {
      const loader = require('./pluginLoader');
      if (loader && typeof loader.getErrors === 'function') pluginErrors = loader.getErrors() || [];
    } catch { /* loader health is best-effort */ }
    const updateAvailable = !!(reg.installed && reg.latest && reg.latest !== reg.installed);
    const record = {
      at: startedAt,
      finishedAt: new Date().toISOString(),
      pending,
      baileysInstalled: reg.installed,
      baileysLatest: reg.latest,
      baileysUpdateAvailable: updateAvailable,
      registryOk: reg.registryOk,
      registryError: reg.registryError,
      pluginErrors: pluginErrors.length,
    };
    lastDiscovery = record;
    try {
      db.setValue('evolveDiscovery', record);
    } catch { /* discovery must never crash on a DB write */ }
    logger.info(
      'evolve',
      `ARIES EVOLVE: discovery pass finished, ${pending} proposal(s) pending` +
        (updateAvailable ? ` — Baileys ${reg.latest} is available (installed ${reg.installed}); nothing installed, owner approval still required` : '') +
        (reg.registryError ? ` — ${reg.registryError}` : '') +
        (pluginErrors.length ? ` — ${pluginErrors.length} plugin load error(s) recorded` : '')
    );
    return record;
  } catch (err) {
    // Discovery never blocks or crashes boot.
    logger.error('evolve', `ARIES EVOLVE: discovery pass failed: ${err.message}`);
    const record = { at: startedAt, finishedAt: new Date().toISOString(), pending: null, error: err.message };
    lastDiscovery = record;
    try { db.setValue('evolveDiscovery', record); } catch { /* ignore */ }
    return record;
  }
}

/**
 * Validate AI-generated plugin code before it may be proposed.
 * - node --check in a temp file (syntax)
 * - static scan banning dangerous patterns
 * Returns { ok, errors[] }.
 */
async function validateGeneratedPlugin(code) {
  const errors = [];
  if (!code || typeof code !== 'string') return { ok: false, errors: ['No code provided.'] };

  // 1. Syntax check via node --check on a temp file.
  const tmpDir = path.join(PROJECT_ROOT, 'data', 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const tmpFile = path.join(tmpDir, `validate-${Date.now()}-${Math.floor(Math.random() * 1e6)}.js`);
  try {
    fs.writeFileSync(tmpFile, code, 'utf8');
    try {
      await nodeCheckFile(tmpFile);
    } catch (err) {
      errors.push(`Syntax error: ${err.message}`);
    }
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* best effort */ }
  }

  // 2. Static scan.
  const aiBase = (config.AI_BASE_URL || '').replace(/\/+$/, '');
  const banned = [
    { re: /require\s*\(\s*['"]child_process['"]\s*\)/, msg: "require('child_process') is not allowed in generated plugins." },
    { re: /require\s*\(\s*['"]fs['"]\s*\)/, msg: "require('fs') is not allowed in generated plugins (no direct file writes)." },
    { re: /\beval\s*\(/, msg: 'eval() is not allowed in generated plugins.' },
    { re: /\bFunction\s*\(/, msg: 'Function() constructor is not allowed in generated plugins.' },
    { re: /process\.env/, msg: 'Accessing process.env is not allowed in generated plugins.' },
    { re: /require\s*\(\s*['"]https?['"]\s*\)|require\s*\(\s*['"]http['"]\s*\)/, msg: 'Raw http/https requires are not allowed in generated plugins.' },
    { re: /\.\.\//, msg: 'Parent-directory traversal (..) is not allowed in generated plugins.' },
  ];
  for (const rule of banned) {
    if (rule.re.test(code)) errors.push(rule.msg);
  }

  // Network fetch: allow only the configured AI provider base URL.
  const fetchCalls = code.match(/fetch\s*\(\s*['"`]([^'"`]+)['"`]/g) || [];
  const urlLiterals = code.match(/https?:\/\/[A-Za-z0-9._\-:/?#=&%+]+/g) || [];
  const allowedHost = aiBase ? new URL(aiBase).host : null;
  for (const raw of urlLiterals) {
    try {
      const host = new URL(raw).host;
      if (allowedHost && host === allowedHost) continue;
      errors.push(`Network URL "${raw}" is not allowed (only the AI provider base URL is permitted).`);
    } catch { /* ignore unparseable fragments */ }
  }
  if (fetchCalls.length > 0 && !allowedHost) {
    errors.push('fetch() calls are not allowed when no AI provider base URL is configured.');
  }

  return { ok: errors.length === 0, errors };
}

module.exports = {
  createProposal,
  approveProposal,
  rejectProposal,
  rollbackProposal,
  listProposals,
  listHistory,
  validateGeneratedPlugin,
  resolveProjectPath,
  generateProposalId,
  isExpired,
  runDiscoveryPass,
  getLastDiscovery,
  PROPOSAL_TTL_MS,
};
