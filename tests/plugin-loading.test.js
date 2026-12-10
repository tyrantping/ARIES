'use strict';

/**
 * tests/plugin-loading.test.js — the real plugin loader (lib/pluginLoader.js).
 *
 * The loader scans the fixed plugins/ dir recursively (PLUGINS_DIR is not
 * configurable), so temp plugins are created under plugins/__test_tmp__/
 * and removed again in after(). The loader's contract:
 *   load() -> { plugins, errors }   (also exported as reload())
 *   listStatus(), listCommands(), getCommand(name), getErrors()
 *   plugin shape: { name, commands[], aliases, category, description,
 *                   ownerOnly, execute(ctx) }
 *
 * NOTE: the ">= 30 commands" test will fail until the plugins/ tree is
 * fully populated by the agent that owns plugins/ (8 command files exist
 * at the time of writing). That failure is expected, not a loader bug.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const loader = require('../lib/pluginLoader');

const PLUGINS_DIR = path.join(__dirname, '..', 'plugins');
const TMP_DIR = path.join(PLUGINS_DIR, '__test_tmp__');

function pluginSource(name, commands, extra) {
  return `'use strict';\nmodule.exports = {\n` +
    `  name: ${JSON.stringify(name)},\n` +
    `  category: 'test',\n` +
    `  commands: ${JSON.stringify(commands)},\n` +
    `  description: 'temp test plugin',\n` +
    `  execute: async () => {},\n` +
    `${extra || ''}};\n`;
}

function writeTmp(rel, content) {
  const full = path.join(TMP_DIR, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

function cleanupTmp() {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch { /* best effort */ }
  try { loader.load(); } catch { /* loader must not throw */ }
}

test.after(() => {
  cleanupTmp();
});

test('loader discovers plugins recursively, including nested dirs', () => {
  cleanupTmp();
  writeTmp('top.js', pluginSource('__test_top', ['__testtop']));
  writeTmp('nested/deep.js', pluginSource('__test_deep', ['__testdeep']));
  const res = loader.load();
  assert.equal(typeof res, 'object');
  const names = loader.listStatus().map((p) => p.name);
  assert.ok(names.includes('__test_top'), 'top-level temp plugin found');
  assert.ok(names.includes('__test_deep'), 'nested temp plugin found');
  assert.ok(loader.listCommands().includes('__testtop'));
  assert.ok(loader.listCommands().includes('__testdeep'));
  cleanupTmp();
});

test('command count is at least 30 once plugins are populated', () => {
  cleanupTmp();
  loader.load();
  const commands = loader.listCommands();
  assert.ok(
    commands.length >= 30,
    `expected >= 30 commands, got ${commands.length}: ${commands.join(', ')}`
  );
});

test('duplicate command keeps the first plugin (alphabetical file order)', () => {
  cleanupTmp();
  writeTmp('a-first.js', pluginSource('__test_first', ['__testdup']));
  writeTmp('b-second.js', pluginSource('__test_second', ['__testdup']));
  loader.load();
  const entry = loader.getCommand('__testdup');
  assert.ok(entry, 'duplicate command resolves to some plugin');
  assert.equal(entry.name, '__test_first', 'first plugin wins the duplicate command');
  assert.ok(entry.file.endsWith('a-first.js'), `winner file is a-first.js, got ${entry.file}`);
  cleanupTmp();
});

test('bad plugin file does not crash the loader', () => {
  cleanupTmp();
  writeTmp('good.js', pluginSource('__test_good', ['__testgood']));
  writeTmp('bad.js', `'use strict';\nmodule.exports = { name: 'broken', commands: ['x'] `); // syntax error + no execute
  let res;
  assert.doesNotThrow(() => { res = loader.load(); });
  assert.ok(res, 'load() returns a result');
  const errors = loader.getErrors();
  assert.ok(errors.length >= 1, 'bad file is recorded in loader errors');
  assert.ok(errors.some((e) => String(e.file).endsWith('bad.js')), 'bad.js is the recorded error');
  // The good plugin still loads despite the bad one.
  assert.ok(loader.getCommand('__testgood'), 'good plugin still loads');
  cleanupTmp();
});

test('getCommand returns null for unknown or disabled commands', () => {
  cleanupTmp();
  loader.load();
  assert.equal(loader.getCommand('__nosuchcommand'), null);
  cleanupTmp();
});
