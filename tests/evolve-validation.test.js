'use strict';

/**
 * tests/evolve-validation.test.js — ARIES EVOLVE (lib/updateManager.js).
 *
 *   validateGeneratedPlugin(code) -> Promise<{ ok, errors[] }>
 *   createProposal({ title, files: [{ path, content }], ... }) -> proposal
 *   approveProposal(id, ownerJid) -> Promise<{ ok, error? }> (writes files,
 *     syntax-checks them, runs a plugin load-check, backs up first)
 *   rejectProposal(id, ownerJid)  -> { ok, error? }
 *   rollbackProposal(id)          -> { ok, error? } (restores the backup)
 *   isExpired(proposal), PROPOSAL_TTL_MS (24h)
 *
 * Proposal files live inside the project (traversal is blocked). The
 * approve/rollback tests therefore use throwaway data/__evolve_test_*.txt
 * files, delete them afterwards, and snapshot/restore data/aries.json so
 * test proposals never pollute the real bot state.
 *
 * KNOWN GAP (flagged for the coordinator): approveProposal() records the
 * approver JID but never verifies it against the configured owner, so the
 * "non-owner approve is rejected" test below currently FAILS. The owner
 * check must be added in updateManager.approveProposal() (or enforced in
 * the .evolve plugin command before calling it).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const updateManager = require('../lib/updateManager');
const db = require('../lib/database');
const loader = require('../lib/pluginLoader');

const ROOT = path.join(__dirname, '..');
const DB_FILE = path.join(ROOT, 'data', 'aries.json');
const BACKUPS_DIR = path.join(ROOT, 'backups');

const createdIds = [];
const createdFiles = [];

function snapshotDb() {
  try {
    return fs.existsSync(DB_FILE) ? fs.readFileSync(DB_FILE) : null;
  } catch {
    return null;
  }
}

let dbSnap = null;
test.before(() => { dbSnap = snapshotDb(); });

test.after(() => {
  for (const rel of createdFiles) {
    try { fs.unlinkSync(path.join(ROOT, rel)); } catch { /* gone */ }
  }
  for (const id of createdIds) {
    try { fs.rmSync(path.join(BACKUPS_DIR, id), { recursive: true, force: true }); } catch { /* gone */ }
  }
  try {
    if (dbSnap === null) {
      try { fs.unlinkSync(DB_FILE); } catch { /* gone */ }
    } else {
      fs.writeFileSync(DB_FILE, dbSnap);
    }
  } catch { /* best effort */ }
  try { db._resetForTests(); db.load(); } catch { /* best effort */ }
});

function makeProposal(relPath, content) {
  const proposal = updateManager.createProposal({
    title: `Test proposal ${Date.now()}`,
    files: [{ path: relPath, content }],
  });
  createdIds.push(proposal.id);
  createdFiles.push(relPath);
  return proposal;
}

/** Approve, retrying once if a concurrent test file left a bad plugin behind. */
async function approveWithRetry(id, by) {
  let result = await updateManager.approveProposal(id, by);
  if (!result.ok && /plugin/i.test(result.error || '')) {
    await new Promise((r) => setTimeout(r, 300));
    result = await updateManager.approveProposal(id, by);
  }
  return result;
}

const GOOD_PLUGIN = `'use strict';\n` +
  `module.exports = {\n` +
  `  name: 'testgood',\n` +
  `  commands: ['testgood'],\n` +
  `  execute: async (ctx) => { await ctx.reply('ok'); },\n` +
  `};\n`;

test('validateGeneratedPlugin passes a good plugin', async () => {
  const res = await updateManager.validateGeneratedPlugin(GOOD_PLUGIN);
  assert.equal(res.ok, true, `expected pass, got errors: ${(res.errors || []).join('; ')}`);
  assert.deepEqual(res.errors, []);
});

test('validateGeneratedPlugin rejects child_process', async () => {
  const code = GOOD_PLUGIN.replace(
    'execute:',
    `run: require('child_process').execSync('id'),\n  execute:`
  );
  const res = await updateManager.validateGeneratedPlugin(code);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /child_process/i.test(e)));
});

test('validateGeneratedPlugin rejects eval', async () => {
  const code = GOOD_PLUGIN + '\n// sneaky\neval("1+1");\n';
  const res = await updateManager.validateGeneratedPlugin(code);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /eval/i.test(e)));
});

test('validateGeneratedPlugin rejects a syntax error', async () => {
  const res = await updateManager.validateGeneratedPlugin('module.exports = { name: ');
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /syntax/i.test(e)));
});

test('validateGeneratedPlugin rejects fs access and process.env', async () => {
  const fsCode = GOOD_PLUGIN.replace('execute:', `x: require('fs').readFileSync('/etc/passwd'),\n  execute:`);
  const fsRes = await updateManager.validateGeneratedPlugin(fsCode);
  assert.equal(fsRes.ok, false);
  const envRes = await updateManager.validateGeneratedPlugin(`${GOOD_PLUGIN}\nconst k = process.env.AI_API_KEY;\n`);
  assert.equal(envRes.ok, false);
});

test('approve applies once; a second approve fails', async () => {
  const rel = 'data/__evolve_test_once.txt';
  const proposal = makeProposal(rel, 'version one\n');
  const first = await approveWithRetry(proposal.id, 'dashboard');
  assert.equal(first.ok, true, `first approve should succeed: ${first.error || ''}`);
  assert.equal(fs.readFileSync(path.join(ROOT, rel), 'utf8'), 'version one\n');
  assert.equal(db.getProposal(proposal.id).status, 'approved');

  const second = await updateManager.approveProposal(proposal.id, 'dashboard');
  assert.equal(second.ok, false, 'second approve must fail (approve-once-only)');
  assert.match(second.error, /already/i);
});

test('expired proposal is rejected on approve', async () => {
  const proposal = makeProposal('data/__evolve_test_expired.txt', 'never applied\n');
  db.updateProposal(proposal.id, { expiresAt: Date.now() - 1000 });
  assert.equal(updateManager.isExpired(db.getProposal(proposal.id)), true);
  const res = await updateManager.approveProposal(proposal.id, 'dashboard');
  assert.equal(res.ok, false);
  assert.match(res.error, /expired/i);
  assert.equal(fs.existsSync(path.join(ROOT, 'data/__evolve_test_expired.txt')), false);
});

test('non-owner approve is rejected', async () => {
  const proposal = makeProposal('data/__evolve_test_nonowner.txt', 'must not apply\n');
  const res = await updateManager.approveProposal(proposal.id, '999000111222@s.whatsapp.net');
  assert.equal(res.ok, false, 'a non-owner JID must not be able to approve a proposal');
  assert.match(res.error || '', /owner/i, 'rejection must say it is an owner check');
  assert.equal(fs.existsSync(path.join(ROOT, 'data/__evolve_test_nonowner.txt')), false);
});

test('reject moves a pending proposal to rejected', () => {
  const proposal = makeProposal('data/__evolve_test_reject.txt', 'x\n');
  const res = updateManager.rejectProposal(proposal.id, 'dashboard');
  assert.equal(res.ok, true);
  assert.equal(db.getProposal(proposal.id).status, 'rejected');
  const again = updateManager.rejectProposal(proposal.id, 'dashboard');
  assert.equal(again.ok, false, 'rejecting twice must fail');
});

test('rollback restores the previous file content', async () => {
  const rel = 'data/__evolve_test_rollback.txt';
  const full = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, 'original content\n', 'utf8');
  const proposal = makeProposal(rel, 'updated content\n');
  const approved = await approveWithRetry(proposal.id, 'dashboard');
  assert.equal(approved.ok, true, `approve should succeed: ${approved.error || ''}`);
  assert.equal(fs.readFileSync(full, 'utf8'), 'updated content\n');

  const rolled = updateManager.rollbackProposal(proposal.id);
  assert.equal(rolled.ok, true, `rollback should succeed: ${rolled.error || ''}`);
  assert.equal(fs.readFileSync(full, 'utf8'), 'original content\n');
  assert.equal(db.getProposal(proposal.id).status, 'rolled-back');
});

test('rollback of a never-applied proposal fails', () => {
  const proposal = makeProposal('data/__evolve_test_norollback.txt', 'x\n');
  const res = updateManager.rollbackProposal(proposal.id);
  assert.equal(res.ok, false);
  assert.match(res.error, /never applied/i);
});

test('createProposal rejects missing title, missing files and traversal', () => {
  assert.throws(() => updateManager.createProposal({ files: [{ path: 'x.txt', content: 'y' }] }), /title/i);
  assert.throws(() => updateManager.createProposal({ title: 't', files: [] }), /file/i);
  assert.throws(
    () => updateManager.createProposal({ title: 't', files: [{ path: '../outside.txt', content: 'y' }] }),
    /outside the project/i
  );
});
