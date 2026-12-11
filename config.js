'use strict';

/**
 * config.js — env-driven configuration for ARIES MD.
 * Validated at boot. Secrets are never logged.
 *
 * Env vars:
 *   BOT_NAME, PREFIX, OWNER_NUMBER, DASHBOARD_PASS (default "ALMEER" if
 *   unset — set it in the host env for a real deployment), PORT,
 *   SERVER_PORT / ALLOCATED_PORT / PANEL_PORT (panel-allocated port, used
 *   when PORT is unset), PAIRING_METHOD (code|qr, default code),
 *   AI_PROVIDER, AI_API_KEY, AI_MODEL, AI_BASE_URL, MAX_DOWNLOAD_MB,
 *   EVOLVE_CHECK_INTERVAL_HOURS, WA_BROWSER (web|android), LOG_LEVEL
 *   UPDATE_REPO ("owner/repo" — GitHub source for .update; defaults
 *   to tyrantping/ARIES when neither UPDATE_REPO nor UPDATE_URL is set),
 *   UPDATE_URL (direct zip URL — alternative .update source, wins over
 *   UPDATE_REPO). See UPDATE_SETUP.md.
 */

function parseIntEnv(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

const { resolvedPort } = require('./lib/publicUrl');

function buildConfig(env) {
  const e = env || process.env;
  const dashboardPassFromEnv = !!(e.DASHBOARD_PASS && String(e.DASHBOARD_PASS).trim());
  return {
    BOT_NAME: e.BOT_NAME || 'ARIES MD',
    PREFIX: e.PREFIX || '.',
    OWNER_NUMBER: (e.OWNER_NUMBER || '').trim(),
    // Default dashboard password is ALMEER (user-requested). Any env
    // value wins. Never log this value.
    DASHBOARD_PASS: dashboardPassFromEnv ? e.DASHBOARD_PASS : 'ALMEER',
    DASHBOARD_PASS_IS_DEFAULT: !dashboardPassFromEnv,
    PORT: resolvedPort(e),
    PAIRING_METHOD: (e.PAIRING_METHOD || 'code').trim().toLowerCase(),
    AI_PROVIDER: e.AI_PROVIDER || '',
    AI_API_KEY: e.AI_API_KEY || '',
    AI_MODEL: e.AI_MODEL || '',
    AI_BASE_URL: e.AI_BASE_URL || '',
    MAX_DOWNLOAD_MB: parseIntEnv(e.MAX_DOWNLOAD_MB, 50),
    EVOLVE_CHECK_INTERVAL_HOURS: parseIntEnv(e.EVOLVE_CHECK_INTERVAL_HOURS, 24),
    WA_BROWSER: (e.WA_BROWSER || 'web').trim().toLowerCase(),
    LOG_LEVEL: (e.LOG_LEVEL || 'info').trim().toLowerCase(),
    // Self-update source for .update / .checkupdate (see UPDATE_SETUP.md).
    // UPDATE_URL (direct zip) wins over UPDATE_REPO ("owner/repo").
    // When neither is set, the bot defaults to the owner's repo
    // tyrantping/ARIES, so .update works out of the box; any env value
    // wins over the default.
    UPDATE_URL: (e.UPDATE_URL || '').trim(),
    UPDATE_REPO: (e.UPDATE_REPO || '').trim() || 'tyrantping/ARIES',
  };
}

const config = buildConfig(process.env);

/**
 * Validate the config at boot. Throws on hard errors, collects warnings.
 * @param {object} [cfg] - config object to validate (defaults to module config)
 * @param {object} [opts] - { requireDashboardPass: boolean }
 * @returns {{ warnings: string[] }}
 */
function validateConfig(cfg, opts) {
  const c = cfg || config;
  const warnings = [];

  if (!c.OWNER_NUMBER) {
    warnings.push(
      'OWNER_NUMBER is not set — the owner will be auto-detected from the linked WhatsApp account when it connects.'
    );
  }
  if (!['web', 'android'].includes(c.WA_BROWSER)) {
    throw new Error(
      `Invalid WA_BROWSER "${c.WA_BROWSER}" — must be "web" or "android".`
    );
  }
  if (!Number.isFinite(c.PORT) || c.PORT < 0 || c.PORT > 65535) {
    throw new Error(`Invalid PORT "${c.PORT}" — must be 0-65535.`);
  }
  if (c.MAX_DOWNLOAD_MB <= 0) {
    throw new Error(`Invalid MAX_DOWNLOAD_MB "${c.MAX_DOWNLOAD_MB}" — must be > 0.`);
  }
  if (c.EVOLVE_CHECK_INTERVAL_HOURS <= 0) {
    throw new Error(
      `Invalid EVOLVE_CHECK_INTERVAL_HOURS "${c.EVOLVE_CHECK_INTERVAL_HOURS}" — must be > 0.`
    );
  }
  if (!['debug', 'info', 'warn', 'error'].includes(c.LOG_LEVEL)) {
    throw new Error(
      `Invalid LOG_LEVEL "${c.LOG_LEVEL}" — must be debug|info|warn|error.`
    );
  }
  if (!['code', 'qr'].includes(c.PAIRING_METHOD || 'code')) {
    throw new Error(
      `Invalid PAIRING_METHOD "${c.PAIRING_METHOD}" — must be "code" or "qr".`
    );
  }

  // Default password is allowed (user-requested) — warn, don't throw.
  if (c.DASHBOARD_PASS_IS_DEFAULT) {
    warnings.push(
      'DASHBOARD_PASS is not set — using the default password ALMEER. Change it in the host environment for a real deployment.'
    );
  }
  if (!c.DASHBOARD_PASS) {
    throw new Error('DASHBOARD_PASS is empty — set a dashboard password.');
  }

  return { warnings };
}

module.exports = { config, buildConfig, validateConfig };
