'use strict';

/**
 * lib/pluginLoader.js — recursive discovery of plugins under project plugins/.
 * Each plugin exports:
 *   { name, category, commands: [], aliases: {}, description,
 *     ownerOnly?: boolean, execute(ctx) }
 * Duplicate commands: warn and keep the first. Per-plugin enable/disable
 * persisted in the DB. Errors are isolated per file. reload() re-reads files.
 */

const fs = require('fs');
const path = require('path');

const logger = require('./logger');
const db = require('./database');

const PLUGINS_DIR = path.join(__dirname, '..', 'plugins');

let plugins = []; // [{ name, category, commands, aliases, description, ownerOnly, execute, file, enabled, error }]
let commandMap = new Map(); // command (lowercase) -> plugin entry
let errors = []; // [{ file, error }]

function discoverFiles(dir, out) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      discoverFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

function loadOne(file) {
  try {
    delete require.cache[require.resolve(file)];
  } catch { /* not previously loaded */ }

  try {
    const mod = require(file);
    const plugin = mod && mod.default ? mod.default : mod;
    if (!plugin || typeof plugin.execute !== 'function') {
      throw new Error('plugin must export an object with an execute(ctx) function');
    }
    if (!plugin.name || !Array.isArray(plugin.commands) || plugin.commands.length === 0) {
      throw new Error('plugin must export name and a non-empty commands array');
    }
    const entry = {
      name: String(plugin.name),
      category: String(plugin.category || 'general'),
      commands: plugin.commands.map((c) => String(c).toLowerCase()),
      aliases: plugin.aliases || {},
      description: String(plugin.description || ''),
      ownerOnly: !!plugin.ownerOnly,
      execute: plugin.execute,
      file,
      enabled: true,
      error: null,
    };
    // Persisted enable/disable state.
    const saved = db.getPluginState(entry.name);
    if (saved && typeof saved.enabled === 'boolean') entry.enabled = saved.enabled;
    return entry;
  } catch (err) {
    errors.push({ file, error: err.message });
    logger.error('pluginLoader', `Failed to load plugin ${file}: ${err.message}`);
    return null;
  }
}

function register(entry) {
  plugins.push(entry);
  const names = [...entry.commands];
  for (const [alias, target] of Object.entries(entry.aliases || {})) {
    const a = String(alias).toLowerCase();
    // An alias that is just the plugin's own command name is not a duplicate.
    if (entry.commands.includes(a)) continue;
    names.push(a);
  }
  for (const name of names) {
    if (commandMap.has(name)) {
      const first = commandMap.get(name);
      logger.warn(
        'pluginLoader',
        `Duplicate command "${name}" in ${entry.file} — keeping first from ${first.file}`
      );
      continue;
    }
    commandMap.set(name, entry);
  }
}

/** (Re)load all plugins from disk. */
function load() {
  plugins = [];
  commandMap = new Map();
  errors = [];
  let files = [];
  try {
    if (fs.existsSync(PLUGINS_DIR)) files = discoverFiles(PLUGINS_DIR, []);
  } catch (err) {
    logger.error('pluginLoader', `Could not scan plugins dir: ${err.message}`);
  }
  for (const file of files.sort()) {
    const entry = loadOne(file);
    if (entry) register(entry);
  }
  logger.info('pluginLoader', `Loaded ${plugins.length} plugins, ${commandMap.size} commands (${errors.length} errors)`);
  return { plugins, errors };
}

function reload() {
  return load();
}

/** Look up the plugin that owns a command name (or alias). */
function getCommand(name) {
  if (!name) return null;
  const entry = commandMap.get(String(name).toLowerCase());
  if (!entry || !entry.enabled) return null;
  return entry;
}

/** Enable/disable a plugin by name (persisted). Returns entry or null. */
function setEnabled(name, enabled) {
  const entry = plugins.find((p) => p.name === name);
  if (!entry) return null;
  entry.enabled = !!enabled;
  db.setPluginState(name, { enabled: entry.enabled });
  return entry;
}

/** Status list for the dashboard. */
function listStatus() {
  return plugins.map((p) => ({
    name: p.name,
    category: p.category,
    commands: p.commands,
    aliases: p.aliases,
    description: p.description,
    ownerOnly: p.ownerOnly,
    enabled: p.enabled,
    file: path.relative(path.join(__dirname, '..'), p.file),
    error: p.error,
  }));
}

function listCommands() {
  return [...commandMap.keys()].sort();
}

function getErrors() {
  return errors.slice();
}

module.exports = {
  load,
  reload,
  getCommand,
  setEnabled,
  listStatus,
  listCommands,
  getErrors,
  get plugins() { return plugins; },
};
