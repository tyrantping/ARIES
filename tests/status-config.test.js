'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const autoView = require('../plugins/settings/autoviewstatus');
const autoReact = require('../plugins/settings/autoreactstatus');

function makeCtx(command, args = []) {
  const values = {}; const toggles = {}; const replies = [];
  return {
    ctx: { command, args, db: {
      getValue: (k, d) => k in values ? values[k] : d,
      setValue: (k, v) => (values[k] = v),
      getToggle: (k, d) => k in toggles ? toggles[k] : d,
      setToggle: (k, v) => (toggles[k] = !!v),
    }, reply: async (m) => replies.push(m) }, values, toggles, replies,
  };
}

test('status configuration commands are owner-only', () => {
  assert.equal(autoView.ownerOnly, true);
  assert.equal(autoReact.ownerOnly, true);
  for (const c of ['autoview', 'addview', 'delview', 'listview']) assert.ok(autoView.commands.includes(c));
  for (const c of ['autoreact', 'setreact', 'addreact', 'delreact', 'listreact', 'reactmode']) assert.ok(autoReact.commands.includes(c));
});

test('selected auto-view contact list is stored privately and selected mode enables viewing', async () => {
  const add = makeCtx('addview', ['254712345678']);
  await autoView.execute(add.ctx);
  assert.deepEqual(add.values.autoview_contacts, ['254712345678']);
  const select = makeCtx('autoview', ['select']);
  select.ctx.db = add.ctx.db;
  await autoView.execute(select.ctx);
  assert.equal(add.toggles.autoviewstatus, true);
  assert.equal(add.values.autoview_mode, 'select');
});

test('auto-react supports black default, custom list and ALMEER mode', async () => {
  const set = makeCtx('setreact', ['🖤']); await autoReact.execute(set.ctx);
  assert.equal(set.values.autoreact_default, '🖤');
  const add = makeCtx('addreact', ['🔥']); add.ctx.db = set.ctx.db; await autoReact.execute(add.ctx);
  assert.deepEqual(set.values.autoreact_list, ['🔥']);
  const mode = makeCtx('reactmode', ['almeer']); mode.ctx.db = set.ctx.db; await autoReact.execute(mode.ctx);
  assert.equal(set.values.autoreact_mode, 'almeer');
});
