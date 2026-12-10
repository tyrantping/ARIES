# ARIES MD

A fresh WhatsApp bot built on [Baileys](https://github.com/WhiskeySockets/Baileys)
(`@whiskeysockets/baileys` 7.2.0, see `package.json`). Original code, written
for this project — no forks, no copied bot code.

Pair it once with a code or QR scan, manage it from the built-in web
dashboard, and let **ARIES EVOLVE** propose (never silently apply) its own
updates for owner approval.

## Features

- **Pairing** — link with a pairing code or QR code; Chrome (Ubuntu) by
  default, Android identity opt-in via `WA_BROWSER=android`.
- **Web dashboard** — status, pairing, plugins, toggles, AI settings,
  EVOLVE proposals, logs, diagnostics, backup export. Password-protected,
  no external CDN assets, no secrets ever returned.
- **Commands** — 40+ commands across general, group, download, AI, channel,
  Rich HTML and owner categories (see the table below).
- **Rich HTML cards** — paged, static-first menu / video-preview / player
  cards that render even when WhatsApp's sandbox blocks scripts. Honest
  about the sandbox: video and audio always play as native WhatsApp media
  below the card, never inside it.
- **Downloaders** — YouTube, TikTok, Instagram, Facebook, MediaFire via
  `yt-dlp` where available, with a size cap (`MAX_DOWNLOAD_MB`).
- **AI chat** — provider-agnostic (OpenAI-compatible base URL), per-chat
  on/off, history reset, summarise and image generation hooks.
- **ARIES EVOLVE** — the bot drafts code changes as proposals; every
  proposal is syntax-checked, statically scanned (no `child_process`,
  `fs`, `eval`, `process.env`, raw network), and only applied after the
  owner approves it. Every apply is backed up and can be rolled back.
- **View-once tools** — `.vv` retrieves a quoted view-once message's media
  for the owner; auto view-once watch is a toggle. See
  [LIMITATIONS](#limitations) for what WhatsApp's servers actually allow.
- **Safety first** — owner-only commands are gated, secrets are redacted
  from logs, and every plugin runs behind try/catch so one bad plugin
  never takes the bot down.

## Requirements

- **Node.js >= 20** (developed and Dockerised on Node 24).
- A WhatsApp account to link as a companion device.
- Optional: `yt-dlp` on the host for downloads, an AI provider API key
  for `.ai` / `.imagine`.

## Install

```bash
git clone <your-repo-url> aries-md
cd aries-md
npm install
cp .env.example .env   # then edit .env — never commit .env
node index.js
```

On first boot the bot prints pairing instructions. Open the dashboard
(`http://<host>:3000` by default) to see the pairing code / QR.

> **`.env.example` is a template only — never copy it to `.env` with the
> example values, and never commit a real `.env`.**

## Pairing

1. Start the bot: `node index.js`.
2. Open the dashboard and go to **Pairing**, or watch the terminal.
3. **Pairing code:** on your phone go to WhatsApp → Linked Devices →
   Link a Device → "Link with phone number instead", and enter the code
   shown (e.g. `ABCD-1234`). Linking as **Chrome (Ubuntu)**.
4. **QR code:** scan the QR shown on the dashboard pairing section.
   The QR path links as **Android (13)**.
5. Wait for the code request to finish the Noise handshake first — the
   bot waits for handshake proof before asking WhatsApp for a code, so a
   displayed code is one WhatsApp actually registered.

If linking is refused, the phone number may be temporarily flagged after
repeated failed attempts: wait, then try again with a fresh code. If you
change `WA_BROWSER`, **unlink the old session and re-pair** — the
identity is fixed at link time.

## Configuration

All configuration is environment variables (see `.env.example`):

| Variable | Default | Description |
|---|---|---|
| `BOT_NAME` | `ARIES MD` | Name shown in menus, cards and the dashboard. |
| `PREFIX` | `.` | Command prefix. |
| `OWNER_NUMBER` | _(none)_ | Owner phone number, e.g. `+254712345678`. Owner-only commands and EVOLVE approvals need this. |
| `DASHBOARD_PASS` | `ALMEER` | Dashboard password. Default is `ALMEER` if unset — change it in the host environment for a real deployment. |
| `PORT` | `3000` | Dashboard / HTTP port. `0` picks an ephemeral port (used by tests). On panels, leave `PORT` unset and ARIES uses `SERVER_PORT` (or `ALLOCATED_PORT` / `PANEL_PORT`) instead. |
| `PAIRING_METHOD` | `code` | `code` = pairing code, `qr` = QR only (no code request — use when codes keep failing). |
| `PUBLIC_URL` | _(auto-detected)_ | Override for the public dashboard URL. If unset, ARIES detects it from the host env, panel IP/port, or the first Host header, and prints a clickable `Dashboard: <url>` line in the console. |
| `AI_PROVIDER` | _(none)_ | AI provider label, e.g. `openai`. |
| `AI_API_KEY` | _(none)_ | AI provider API key. Never logged; the dashboard only shows whether it is set. |
| `AI_MODEL` | _(none)_ | Model name, e.g. `gpt-4o-mini`. |
| `AI_BASE_URL` | _(none)_ | OpenAI-compatible base URL. Only this host is reachable from generated plugins. |
| `MAX_DOWNLOAD_MB` | `50` | Maximum download size in MB. Oversize files are rejected with a clean error. |
| `EVOLVE_CHECK_INTERVAL_HOURS` | `24` | How often EVOLVE checks for new update ideas. |
| `WA_BROWSER` | `web` | `web` = Chrome (Ubuntu), `android` = Android (13). |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error`. |

## Dashboard guide

Open the dashboard URL the bot prints in the console after boot
(`Dashboard: <url>` — auto-detected on panels, see below) and log in
with the dashboard password — default `ALMEER` if `DASHBOARD_PASS` is
unset. (The dashboard never serves session files, pairing codes from a
cached response, passwords or API keys.)

| Section | What it does |
|---|---|
| **Status** | Bot name, version, uptime, connection state, plugin/command counts, toggles on. |
| **Pairing** | Live pairing status, identity label, current code (only while a pairing is in progress) and QR. |
| **Plugins** | Every loaded plugin with its commands; enable/disable per plugin. |
| **Toggles** | Feature flags (e.g. `autovoice`, `antidelete`); flip or add by name. |
| **AI settings** | Provider/model and whether a key is set — never the value. |
| **Status settings** | Bot name, prefix, browser identity, max download, EVOLVE interval (env-driven, change on the host). |
| **ARIES EVOLVE** | Version, plugin count, available-updates placeholder, pending / approved / rejected proposals with test results, history, and Approve / Reject / Rollback buttons. |
| **Logs** | Last 100 lines of `data/logs.txt`, secrets redacted. |
| **Diagnostics** | Node version, platform, Baileys/Express versions, plugin errors. |
| **Backup / Restore** | Download `data/aries.json` (toggles, plugin state, proposals, history). Restore: stop the bot, replace `data/aries.json`, restart. |

Login sessions are httpOnly cookies, kept only in server memory, expiring
after 12 hours. After 10 failed logins from one IP in 15 minutes the
dashboard answers `429` until the window passes.

## Commands

Prefix is `.` by default. Run `.menu` (or `.help`) on the bot for the
authoritative grouped list — the table below is the 1.0.1 core set.

| Command | Description |
|---|---|
| `.ping` | Check bot latency. |
| `.alive` | Check that the bot is alive. |
| `.menu` / `.allmenu` | Show the command menu (also as a Rich HTML card with `.richmenu`). |
| `.help [command]` | Help for a command. |
| `.info` / `.botinfo` | Bot and system information. |
| `.owner` | Owner contact card. |
| `.runtime`, `.uptime` | Process uptime, memory and platform. |
| `.settings` / `.getsettings` | List all feature toggles and their state. |
| `.calc <expr>` | Safe calculator. |
| `.weather <city>` | Current weather for a city. |
| `.translate <lang> <text>` | Translate text (`.tr`). |
| `.shorturl <url>` | Shorten a link with is.gd. |
| `.sticker` (reply to media) | Turn an image/video into a sticker (`.s`). |
| `.toimage` (reply to sticker) | Turn a sticker back into an image (`.toimg`). |
| `.ai <text>` | Chat with the AI assistant. `.ai reset`, `.ai on/off`, `.ai settings`. Needs `AI_API_KEY`. |
| `.chatbot on\|off` | Toggle the AI chatbot in chats (also `group` / `private` scope). |
| `.imagine <prompt>` | Generate an image (needs AI setup). |
| `.summarize` | Summarise the quoted / recent chat. |
| `.youtube <url\|query>` | Download YouTube audio/video (needs `yt-dlp`). |
| `.tiktok <url>` | Download a TikTok video (needs `yt-dlp`). |
| `.instagram <url>` | Download Instagram media (needs `yt-dlp`). |
| `.facebook <url>` | Download Facebook video (needs `yt-dlp`). |
| `.mediafire <url>` | Download a MediaFire file. |
| `.richmenu` | Send the Rich HTML menu card (plain-text fallback included). |
| `.richvideo <url\|title>` | Video preview card; the video itself arrives as native WhatsApp media. |
| `.richplayer` | Audio player preview card; audio itself arrives natively. |
| `.kick @user`, `.add`, `.promote`, `.demote` | Group admin tools (bot must be admin). |
| `.tagall [msg]`, `.hidetag [msg]` | Mention every group member (`.hidetag` without a visible list). |
| `.groupinfo` | Group subject, id, member count, description. |
| `.channelinfo <link\|id>` | Information about a WhatsApp channel. |
| `.channeltools [follow\|unfollow]` | Channel follow/unfollow and actions. |
| `.antidelete`, `.antiedit`, `.autoreact`, `.autoview`, `.autodeletestatus`, `.outofview`, `.viewoncewatch` | Feature toggles (see `.settings`). |
| `.vv` (reply to view-once, owner only) | Try to download and forward a quoted view-once message's media. |
| `.evolve …` (owner only) | `status`, `generate <description>`, `updates`, `approve <id>`, `reject <id>`, `rollback <id>`. |

## Plugin development

Plugins live under `plugins/` (scanned recursively). A plugin is a
CommonJS module exporting:

```js
'use strict';

module.exports = {
  name: 'myplugin',          // unique; used for enable/disable
  category: 'general',       // shown in .menu
  commands: ['mycommand'],   // lower-cased on load
  aliases: { mycommand: ['mc'] },
  description: 'What it does. Usage: .mycommand <arg>',
  ownerOnly: false,          // true = owner only
  execute: async (ctx) => {
    // ctx: { sock, msg, sender, chatId, isGroup, args, text,
    //        quoted, reply, config, db, logger, prefix, command }
    await ctx.reply('Hello!');
  },
};
```

Rules the loader enforces:

- `execute` must be a function and `commands` a non-empty array, or the
  file is recorded as a load error and skipped — it never crashes the bot.
- The **first** plugin to claim a command name wins; later duplicates are
  logged and ignored.
- Disabled plugins stay loaded but their commands stop resolving
  (`getCommand()` returns `null`).
- Wrap `execute` in try/catch and reply a clean error — never leak stack
  traces or secrets to a chat.
- Generated (EVOLVE) plugins are additionally scanned: no
  `child_process`, `fs`, `eval`, `Function()`, `process.env`, raw
  `http(s)` requires, or URLs outside the configured AI base URL.

Reload after adding a plugin: restart the bot, or use the dashboard
plugin toggle (which reloads the loader). Check `GET /api/diagnostics`
for load errors.

## ARIES EVOLVE guide

EVOLVE lets the bot draft its own improvements, but **nothing is applied
without the owner**.

**Flow**

1. **Generate** — `.evolve generate <description>` (owner only) asks the
   AI to write a plugin/fix. The result becomes a *proposal* with a title,
   file list, test results and a security scan.
2. **Validate** — `validateGeneratedPlugin()` runs `node --check` on the
   code and the static scan above. Invalid code can never be proposed.
3. **Review** — proposals appear as *pending* in the dashboard
   (**ARIES EVOLVE**) and via `.evolve updates`. Each shows its files,
   test results and scan.
4. **Approve / Reject** — owner only, in the dashboard or with
   `.evolve approve <id>` / `.evolve reject <id>`. Approval writes the
   files, re-checks syntax, re-runs the plugin load-check, and records
   the change in history. Approving twice fails (approve-once-only);
   expired proposals (24h TTL) are rejected automatically.
5. **Rollback** — `.evolve rollback <id>` or the dashboard Rollback
   button restores every file from the backup taken at apply time
   (files that did not exist before are removed again).

**Safety**

- Proposals can only write inside the project directory (traversal is
  blocked).
- A failed apply is rolled back automatically and marked `failed`.
- `backups/<proposal-id>/` holds the pre-apply copies.
- Dashboard EVOLVE actions are password-authenticated; WhatsApp EVOLVE
  commands are owner-gated.

## AI setup

1. Pick an OpenAI-compatible provider and set `AI_PROVIDER`,
   `AI_API_KEY`, `AI_MODEL` and (if needed) `AI_BASE_URL` in `.env`.
2. Restart the bot.
3. In a chat, send `.ai hello` to test. `.ai settings` shows what is
   configured (never the key).
4. Use `.chatbot on` / `.ai on` to enable auto-replies per chat.

With no key configured, AI commands reply with a clean "AI is not
configured" error — the key is never included in any error text, and
the dashboard only ever reports whether a key is set.

## Deployment

### Railway

- `railway.json` is included: `npm install` build, `node index.js` start,
  health check on `/health`.
- Set the env vars from `.env.example` in the Railway dashboard
  (especially `DASHBOARD_PASS` and `OWNER_NUMBER`).
- Add a **volume** mounted at `/app/data` (and `/app/sessions` if your
  auth state lives there) — without one, redeploys wipe pairing and
  toggles.

### Render

- `render.yaml` is included: Node web service, `npm install` build,
  `node index.js` start, `healthCheckPath: /health`, plus a persistent
  disk for sessions/data.
- Set the env vars in the Render dashboard.
- **Persistence note:** Render's free tier does not keep disks reliably
  across deploys/restarts — pairing and `data/aries.json` can be lost.
  Use a paid instance with the disk attached, or back up `data/aries.json`
  from the dashboard regularly.

### Docker

```bash
docker build -t aries-md .
docker run -d --name aries-md -p 3000:3000 \
  -v aries-sessions:/app/sessions -v aries-data:/app/data \
  --env-file .env aries-md
```

The image is `node:24-alpine`, runs as a non-root user, and health-checks
`/health`.

### Pterodactyl / game panels

- Egg type: Node.js 20+. Startup command: `node index.js`.
- Set the env vars from `.env.example` in the panel.
- Mount persistent volumes for `sessions/` and `data/` — without them
  every reinstall unlinks the bot.
- The panel's health check / port must point at `PORT` (default 3000),
  path `/health`.

### Deploying on a free panel (bot-hosting.net / KataBump / Pterodactyl)

1. Upload `ARIES-MD-ULTIMATE.zip` to the panel and unzip it.
2. Startup file: `index.js`, startup command: `node index.js`.
3. Set `OWNER_NUMBER` in the panel env vars. Leave `PORT` unset — the
   panel allocates the port, and ARIES uses `SERVER_PORT` (or
   `ALLOCATED_PORT` / `PANEL_PORT`) when `PORT` is unset.
4. Start the server. The console prints a clickable link after boot:
   `Dashboard: <url>` and `Pairing page: <url>/`. Click it, log in with
   the default password `ALMEER` (or your `DASHBOARD_PASS`), and open
   **Pairing**. The dashboard also shows the same public link at the
   top of the page and on the login screen.
5. If no public link is detected yet, open any dashboard URL once —
   ARIES remembers the first real Host header it sees and re-prints the
   corrected link in the console. You can also set `PUBLIC_URL` in the
   panel env vars to force it.

**Pairing-code troubleshooting on panels:** if the code fails with
"Connection Closed", do NOT restart repeatedly — each restart
invalidates the code. ARIES retries the code once automatically after
a reconnect; if it fails twice, it falls back to the QR code on the
dashboard pairing page — scan that instead. Setting
`PAIRING_METHOD=qr` skips the code request entirely and uses QR only.

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Dashboard login always fails | Wrong password — the default is `ALMEER` when `DASHBOARD_PASS` is unset. Passwords are compared exactly — check for stray spaces. |
| Pairing code fails with "Connection Closed" | The socket closed before/during the code request. ARIES retries once after reconnect, then falls back to the QR code on the dashboard pairing page. Do NOT restart repeatedly — each restart invalidates the code. Or set `PAIRING_METHOD=qr` and scan the QR instead. |
| No clickable dashboard link in the panel console | ARIES prints `Dashboard: <url>` after boot. If it shows localhost, the panel gave it no IP/domain — open the panel's own "visit" / allocated-port link once and ARIES re-prints the corrected link, or set `PUBLIC_URL` in the panel env vars. |
| Pairing code is refused by the phone | The code was requested before the handshake finished (the bot guards against this), the number is flagged after repeated failures (wait and retry), or the wrong identity is in use (`WA_BROWSER`). Unlink and re-pair after changing identity. |
| Bot shows a code WhatsApp never registered | Old builds fired the request on `ws.isOpen` alone. ARIES MD waits for handshake proof (pair-device refs / `connection: open`). Update to this build. |
| `.menu` shows only a header | Rich HTML body failed (see below). The plain-text menu is the fallback — check the bot logs for the plugin error. |
| Rich card lags / taps do nothing | WhatsApp's sandbox kills heavy cards. ARIES MD cards are static-first, no blur/backdrop-filter, no remote media. Keep custom cards under 500KB. |
| Downloads fail with "yt-dlp is not installed" | Install `yt-dlp` on the host (`pip install yt-dlp` or the standalone binary) and restart. |
| Download rejected as too large | Raise `MAX_DOWNLOAD_MB` (host limits still apply) or pick a lower format. |
| `.ai` says AI is not configured | `AI_API_KEY` is not set on the host. Set it and restart. |
| View-once arrives but media is missing | See [LIMITATIONS](#limitations) — this is a WhatsApp server behaviour, not a bot bug. |
| Tests fail on `command count >= 30` | The `plugins/` tree is not fully populated yet. Run `.menu` on the bot to see what is actually loaded. |
| Tests interfere with each other | Several test files share `data/aries.json` (the database is a singleton). Run `node --test --test-concurrency=1 tests/`. |

## Security

- `DASHBOARD_PASS` defaults to `ALMEER` when unset (user-requested);
  set a strong password in the host environment for a real deployment.
  The dashboard returns `401` with no hint on a wrong password, and the
  password is never logged or returned by any API.
- Dashboard sessions are random in-memory tokens (12h, httpOnly cookie);
  nothing session-related is ever logged.
- `GET /api/status`, `/api/settings`, `/api/diagnostics` and `/api/logs`
  never return passwords, API keys, session files or pairing codes.
  Log lines are redacted before they leave the server.
- The pairing code is returned only while a pairing is in progress, only
  to an authenticated caller, with `Cache-Control: no-store`.
- Owner-only commands check the normalised `OWNER_NUMBER`; group-admin
  checks never crash on a metadata failure (they deny).
- Generated code is scanned before it can be proposed (see EVOLVE).
- Run the bot behind HTTPS in production and keep `.env`, `sessions/`
  and `data/` out of git and out of screenshots.

## LIMITATIONS

Honest limits — these are platform facts, not bugs to fix with more code:

- **View-once media is withheld from web-class linked devices.** Since a
  WhatsApp server-side change in November 2026, view-once media is not
  fanned out to WEB-class companions; Baileys' placeholder resend
  explicitly excludes view-once fan-out. No unlocker code can recover
  media WhatsApp never provided. `.vv` (reply to a quoted view-once
  message) can still retrieve media when WhatsApp *did* deliver it to
  the device; Android-class companions may still receive the fan-out,
  but linking as Android is refused for some accounts. If a view-once
  message arrives as `<unavailable type=view_once>` with no media, there
  is nothing on the bot side to download.
- **Rich HTML sandbox.** WhatsApp renders Rich HTML in an air-gapped
  WebView: `fetch` / `XMLHttpRequest` / `WebSocket` always fail, storage
  throws, remote `https` media never loads, outbound links are
  suppressed, and in-card `<video>` / `<audio>` playback is not
  supported. Cards must be static-first and under 500KB (larger cards
  are silently dropped). Video and audio are therefore always delivered
  as native WhatsApp media below the card.
- **Downloaders need `yt-dlp` or a provider key.** Without `yt-dlp`
  installed, downloads fail with a clean "not installed" error. Some
  providers rate-limit or block datacentre IPs regardless of the bot.
- **Channels are limited to Baileys' newsletter APIs.** Only the
  channel actions Baileys exposes (info, follow/unfollow) are available;
  there is no general channel-admin API.
- **Pairing identity is fixed at link time.** Changing `WA_BROWSER`
  requires unlinking and re-pairing.
- **Free-tier hosting loses state.** See the Render note above — use a
  persistent disk/volume or keep dashboard backups.

## Tests

```bash
npm test                          # node --test tests/
node --test --test-concurrency=1 tests/   # hermetic run (shared data file)
```

Live tests (WhatsApp / real AI key / real `yt-dlp` download) skip unless
opted in — see `tests/live-integration.test.js`.

## License

MIT.
