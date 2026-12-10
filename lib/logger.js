'use strict';

/**
 * lib/logger.js — simple structured logger.
 * Writes to console and appends to data/logs.txt (data dir created if missing).
 * Redacts values of keys matching /key|token|pass|secret/i.
 */

const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(__dirname, '..', 'data');
const LOG_FILE = path.join(LOG_DIR, 'logs.txt');

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
let currentLevel = 'info';

const SENSITIVE_KEY = /key|token|pass|secret|credential|auth/i;

function setLevel(level) {
  if (LEVELS[level] !== undefined) currentLevel = level;
}

/** Redact sensitive values in a string or object. */
function redact(value) {
  if (typeof value === 'string') {
    // Redact obvious bearer/token assignments in free text.
    return value.replace(
      /((?:api[_-]?key|token|password|passwd|secret)\s*[:=]\s*)([^\s,;}"']+)/gi,
      '$1[REDACTED]'
    );
  }
  if (value && typeof value === 'object') {
    if (Array.isArray(value)) return value.map(redact);
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY.test(k) ? '[REDACTED]' : redact(v);
    }
    return out;
  }
  return value;
}

function format(level, tag, message, meta) {
  const ts = new Date().toISOString();
  let line = `[${ts}] [${level.toUpperCase()}] [${tag}] ${message}`;
  if (meta !== undefined) {
    try {
      line += ' ' + JSON.stringify(redact(meta));
    } catch {
      line += ' [unserializable meta]';
    }
  }
  return line;
}

function write(level, tag, message, meta) {
  if (LEVELS[level] < LEVELS[currentLevel]) return;
  const line = format(level, tag, String(message), meta);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {
    // File logging is best-effort; console already has the line.
  }
}

const logger = {
  setLevel,
  redact,
  debug: (tag, message, meta) => write('debug', tag, message, meta),
  info: (tag, message, meta) => write('info', tag, message, meta),
  warn: (tag, message, meta) => write('warn', tag, message, meta),
  error: (tag, message, meta) => write('error', tag, message, meta),
};

module.exports = logger;
