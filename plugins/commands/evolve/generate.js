'use strict';
/**
 * ARIES MD — .evolve generate <description> (owner only)
 * Calls the AI provider (same OpenAI-compatible config as .ai) to draft a
 * plugin, validates it with lib/updateManager.js validateGeneratedPlugin
 * when that module exists (falling back to a compile-only syntax check),
 * creates a proposal via createProposal, and notifies the owner with the
 * proposal id, title, risk and test results. Nothing is applied until the
 * owner approves it with .evolve approve <id>.
 * If no AI key is set, the reply is a clean configuration error.
 */
const vm = require('vm');

function isOwner(ctx) {
  const owners = [];
  const cfg = ctx.config || {};
  if (cfg.OWNER_NUMBER) owners.push(String(cfg.OWNER_NUMBER));
  if (cfg.OWNER_NUMBERS) owners.push(...[].concat(cfg.OWNER_NUMBERS));
  if (process.env.OWNER_NUMBER) owners.push(process.env.OWNER_NUMBER);
  if (!owners.length) return false;
  const sender = String(ctx.sender || '').replace(/[^0-9]/g, '');
  return owners.some((o) => {
    const n = String(o).replace(/[^0-9]/g, '');
    return n && (sender === n || sender.endsWith(n));
  });
}

const _mem = new Map();
async function dbGet(ctx, key, def) {
  try {
    if (ctx.db && typeof ctx.db.get === 'function') {
      const v = await ctx.db.get(key);
      return v === undefined || v === null ? def : v;
    }
  } catch (_) {}
  return _mem.has(key) ? _mem.get(key) : def;
}
async function dbSet(ctx, key, val) {
  try {
    if (ctx.db && typeof ctx.db.set === 'function') { await ctx.db.set(key, val); return; }
  } catch (_) {}
  _mem.set(key, val);
}

function loadUpdateManager() {
  try { return require('../../../lib/updateManager.js'); } catch (_) { return null; }
}

function extractCode(text) {
  if (!text) return '';
  const fenced = text.match(/```(?:js|javascript)?\s*\n([\s\S]*?)```/);
  if (fenced) return fenced[1].trim();
  return text.trim();
}

function assessRisk(code) {
  const flags = [];
  if (/child_process|execFile|exec\s*\(|spawn/.test(code)) flags.push('runs shell commands');
  if (/process\.env/.test(code)) flags.push('reads environment/secrets');
  if (/require\(['"]fs['"]\)|writeFile|unlink|rmSync/.test(code)) flags.push('writes/deletes files');
  if (/fetch\s*\(|axios|http\.request/.test(code)) flags.push('makes network requests');
  if (/eval\s*\(|new Function/.test(code)) flags.push('uses eval/Function');
  if (flags.length >= 3) return { level: 'high', flags };
  if (flags.length >= 1) return { level: 'medium', flags };
  return { level: 'low', flags };
}

function syntaxCheck(code) {
  try {
    new vm.Script(code, { filename: 'generated-plugin.js' });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = {
  name: 'evolve-generate',
  category: 'evolve',
  commands: ['evolve-generate'],
  aliases: {},
  description: 'Owner only. Draft a plugin with AI and propose it. Usage: .evolve generate <description>',
  ownerOnly: true,
  subcommand: 'generate',
  execute: async (ctx) => {
    try {
      if (!isOwner(ctx)) {
        await ctx.reply('❌ Only the bot owner can use .evolve generate.');
        return;
      }
      const args = (ctx.args || []).slice();
      if (args[0] && args[0].toLowerCase() === 'generate') args.shift();
      const description = args.join(' ').trim();
      if (!description) {
        await ctx.reply('❌ Describe what the plugin should do.\nUsage: .evolve generate <description>\nExample: .evolve generate a plugin that replies with a random joke when someone types .joke');
        return;
      }
      const cfg = ctx.config || {};
      const baseUrl = String(cfg.AI_BASE_URL || process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
      const apiKey = String(cfg.AI_API_KEY || process.env.AI_API_KEY || '');
      const model = String(cfg.AI_MODEL || process.env.AI_MODEL || 'gpt-4o-mini');
      if (!apiKey) {
        await ctx.reply('❌ AI is not configured — set AI_API_KEY on the host to generate plugins.');
        return;
      }
      await ctx.reply('🧬 Drafting a plugin for: "' + description.slice(0, 200) + '"…');

      let res;
      try {
        res = await fetch(baseUrl + '/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: 'You write ONE Baileys WhatsApp bot plugin for ARIES MD. Output ONLY a single JavaScript code block. The module must export { name, category, commands: [...], aliases: {}, description, execute: async (ctx) => {...} } where ctx has { sock, msg, sender, chatId, isGroup, args, text, quoted, reply, config, db, logger, prefix, command }. Wrap every execute body in try/catch and reply a clean error, never crash, never leak secrets or stack traces. Use only standard Node APIs and Baileys sendMessage/groupMetadata/downloadContentFromMessage/groupParticipantsUpdate. Never use eval or Function.' },
              { role: 'user', content: 'Write a plugin for this: ' + description },
            ],
            temperature: 0.3,
          }),
          signal: AbortSignal.timeout(90000),
        });
      } catch (_) {
        await ctx.reply('❌ Could not reach the AI provider. No proposal was created.');
        return;
      }
      if (!res.ok) {
        await ctx.reply('❌ The AI provider rejected the generation request (HTTP ' + res.status + '). No proposal was created.');
        return;
      }
      const data = await res.json().catch(() => null);
      const raw = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      const code = extractCode(typeof raw === 'string' ? raw : '');
      if (!code || code.length < 50) {
        await ctx.reply('❌ The AI provider returned nothing usable. No proposal was created — try a clearer description.');
        return;
      }

      // Validation: updateManager first, compile-only syntax check always.
      const um = loadUpdateManager();
      let validation = null;
      if (um && typeof um.validateGeneratedPlugin === 'function') {
        try {
          validation = await um.validateGeneratedPlugin(code);
        } catch (err) {
          validation = null;
        }
      }
      const syntax = syntaxCheck(code);
      const risk = assessRisk(code);
      const tests = [];
      tests.push({ name: 'syntax-check', passed: syntax.ok, detail: syntax.ok ? 'compiles' : syntax.error });
      if (validation) {
        if (Array.isArray(validation.tests)) tests.push(...validation.tests);
        if (validation.ok === false) {
          await ctx.reply(
            '❌ The drafted plugin FAILED validation, so no proposal was created.\n' +
            'Reason: ' + (validation.reason || validation.error || (validation.errors || []).join('; ') || 'see updateManager') + '\n' +
            'Tests: ' + tests.map((t) => t.name + '=' + (t.passed ? 'pass' : 'FAIL')).join(', ')
          );
          return;
        }
      }
      if (!syntax.ok) {
        await ctx.reply('❌ The drafted plugin does not compile, so no proposal was created.\nSyntax error: ' + syntax.error);
        return;
      }

      const id = 'evo-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const title = description.length > 80 ? description.slice(0, 77) + '…' : description;
      const proposal = {
        id,
        title,
        description,
        code,
        risk: risk.level,
        riskFlags: risk.flags,
        tests,
        status: 'pending',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      };

      // The update manager stores proposals as { title, files: [{path, content}], ... }
      // and generates its own id/expiry. Derive the target file from the
      // drafted plugin's own name/category exports.
      const nameMatch = code.match(/name\s*:\s*['"]([^'"]+)['"]/);
      const catMatch = code.match(/category\s*:\s*['"]([^'"]+)['"]/);
      const pluginName = (nameMatch && nameMatch[1].replace(/[^a-z0-9-]/gi, '').toLowerCase()) || 'generated-plugin';
      const pluginCategory = (catMatch && catMatch[1].toLowerCase()) || 'general';
      const subdirs = { download: 'download', group: 'group', channel: 'channel', ai: 'ai', richhtml: 'richhtml', evolve: 'evolve' };
      const sub = subdirs[pluginCategory];
      const filePath = sub
        ? 'plugins/commands/' + sub + '/' + pluginName + '.js'
        : 'plugins/commands/' + pluginName + '.js';

      let storedId = id;
      let expiresText = new Date(proposal.expiresAt).toLocaleString();
      let umStored = false;
      if (um && typeof um.createProposal === 'function') {
        try {
          const created = await um.createProposal({
            title,
            description: 'AI-generated plugin: ' + description.slice(0, 500),
            reason: 'Requested by owner via .evolve generate: ' + description.slice(0, 200),
            files: [{ path: filePath, content: code }],
            testResults: tests,
            risk: risk.level,
            createdBy: 'evolve-generate',
          });
          if (created && created.id) {
            storedId = created.id;
            umStored = true;
            if (created.expiresAt) expiresText = new Date(created.expiresAt).toLocaleString();
          }
        } catch (err) {
          umStored = false;
        }
      }
      if (!umStored) {
        // DB fallback only: the update manager is unavailable or refused.
        const proposals = (await dbGet(ctx, 'evolve:proposals', [])) || [];
        proposals.push(Object.assign({}, proposal, { id: storedId, filePath }));
        await dbSet(ctx, 'evolve:proposals', proposals);
      }

      await ctx.reply(
        '🧬 *Proposal created*\n\n' +
        'ID: ' + storedId + '\n' +
        'Title: ' + title + '\n' +
        'File: ' + filePath + '\n' +
        'Risk: ' + risk.level + (risk.flags.length ? ' (' + risk.flags.join('; ') + ')' : '') + '\n' +
        'Tests: ' + tests.map((t) => t.name + '=' + (t.passed ? 'pass' : 'FAIL')).join(', ') + '\n' +
        'Expires: ' + expiresText + '\n\n' +
        'Nothing has been applied yet. Review with .evolve updates, then .evolve approve ' + storedId + ' or .evolve reject ' + storedId + '.'
      );
    } catch (err) {
      try { await ctx.reply('❌ Plugin generation failed. Please try again.'); } catch (_) {}
    }
  },
};
