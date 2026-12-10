'use strict';

/**
 * auth/session.js — useMultiFileAuthState('sessions') wrapper.
 * loadAuth(), saveCreds handling, clearSession().
 */

const fs = require('fs');
const path = require('path');

const logger = require('../lib/logger');

const SESSIONS_DIR = path.join(__dirname, '..', 'sessions');

/** Load (or create) the multi-file auth state. */
async function loadAuth() {
  // Baileys is required lazily so --dry-run works before npm install.
  const { useMultiFileAuthState } = require('@whiskeysockets/baileys');
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(SESSIONS_DIR);
  return { state, saveCreds };
}

/** Remove all session files so the next boot requires a fresh link. */
function clearSession() {
  try {
    if (!fs.existsSync(SESSIONS_DIR)) return true;
    for (const name of fs.readdirSync(SESSIONS_DIR)) {
      const full = path.join(SESSIONS_DIR, name);
      if (name === '.gitkeep') continue;
      try {
        fs.rmSync(full, { recursive: true, force: true });
      } catch { /* best effort per entry */ }
    }
    logger.warn('session', 'Session cleared — a fresh link will be required.');
    return true;
  } catch (err) {
    logger.error('session', `Failed to clear session: ${err.message}`);
    return false;
  }
}

module.exports = { loadAuth, clearSession, SESSIONS_DIR };
