# ARIES MD

A fresh WhatsApp bot built on [Baileys](https://github.com/WhiskeySockets/Baileys)
(`@whiskeysockets/baileys` exactly 7.2.4 from 1.0.26, see `package.json`). Original code, written
for this project — no forks, no copied bot code.

Pair it once with a code or QR scan, manage it from the built-in web
dashboard, and let **ARIES EVOLVE** propose (never silently apply) its own
updates for owner approval.

## Features

- **FULL (1.0.26)** — Baileys 7.2.4 (ARIES only): native WhatsApp scheduled
  messages, ALMEER sticker pack + sound sticker, username check (claim only
  with explicit confirm); Phase 4 Swahili/Sheng AI (`.summary`, `.transcribe`,
  `.tafsiri`) sharing the call assistant's Groq quota with the last 21 turns
  reserved for calls and no phone numbers sent out; Phase 3/5 owner-only
  experiments (comments, threads, bare tables, spoilers, themes, quizzes,
  communities, privacy shield), each risk-labelled, capture-first where
  Baileys has no real shape. See `FULL-TEST-GUIDE.md`; start with `.fulllab`.

- **Song fallbacks (1.0.25)** — YouTube bot-blocked the live panel
  ("Sign in to confirm you're not a bot"). ARIES never fights that with
  cookies or sign-in tricks: she remembers the block for 6 hours and tries,
  in order, her local song cache (last 30), a direct audio link or a
  downloadable Audius link you sent, the existing yt-dlp path (a SoundCloud
  link you supplied goes straight there), downloadable Audius search, then
  Creative Commons / public-domain Internet Archive — strict title/artist
  match, never a random song, non-downloadable Audius is never ripped,
  private/local links refused, source shown on every song. Honest: the
  mainstream original often is not in those catalogues (a labelled remix
  sometimes is); the always-works route is sending the file yourself and
  replying `.circlepost`. `lib/songSources.js`.
- **✧ALMEER INNER CIRCLE✧ (1.0.24)** — live-proven purple-ring statuses.
  `.circle add <number>`, `.circlepost <text>` or reply to a photo/video/song,
  `.circlesong <song name> [start=0:45]` (89-second shield-video clip;
  WhatsApp's status limit is 90s). Circle + owner only, never all contacts.
  See `INNER-CIRCLE-GUIDE.md`.

- **Owner auto-detection** — the account that links by pairing code or QR is
  automatically recorded as owner. Owner commands work in DMs and groups;
  `fromMe` messages are recognized across chats, and non-owner senders are denied.
- **Status automation** — `.autoview all|select` with a private owner-only
  contact allow-list (`.addview`, `.delview`, `.listview`); configurable
  `.autoreact` modes (`default`, `normal`, `multiple`, `almeer`, `custom`),
  custom emoji lists, and optional selected-contact reaction scope.
- **ALMEER brand mark** — black-and-white A/ALMEER SVG artwork is included at
  `assets/ALMEER-REACTION-MARK.svg`. A status reaction is a text field, not
  an image, so ALMEER mode sends the owner's exact two-line design
  (✧ALMEER✧ over ✦•┈┈ ✠ ┈┈•✦) as reaction text.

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
- Optional: an AI provider API key for `.ai` / `.imagine`.
  Downloads need NO API key: ARIES auto-installs the standalone `yt-dlp`
  binary into `data/bin/` on first use (system `yt-dlp` is used when one
  is already installed).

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

After boot the console prints a clickable link and ends with the two
pairing options:

```
Dashboard: http://<your-ip>:<port>
Pairing page: http://<your-ip>:<port>/pair   (no login needed)
...
OPTION 1 · QR code            -> open the pairing page and scan it
OPTION 2 · Pairing code       -> enter your number on the page, OR type it
                                 in the panel's "App input" box + Enter
```

1. Open the **Pairing page** (`<url>/pair`). No login is needed.
2. **QR:** WhatsApp → Settings → Linked devices → Link a device → scan the QR.
3. **Number:** type your WhatsApp number with country code (digits only,
   e.g. `254712345678`) and tap **Get pairing code**, then WhatsApp →
   Linked devices → Link a device → *Link with phone number instead* and
   enter the code. Linking as **Chrome (Ubuntu)**.
4. Console shortcuts (panel "App input" or terminal): a phone number
   requests a code, `qr` reprints the QR, `new` starts a fresh QR.

The page is only active while the bot is **not linked**. As soon as
WhatsApp is linked it shows "linked" and refuses to issue codes/QRs, so
nobody who finds the URL later can take over the bot. If you want it
closed before linking too, set `PUBLIC_URL` to something private or keep
the port firewalled until you've paired.

A pairing code is only requested **after** WhatsApp has finished the
handshake (the first QR event) — requesting it earlier is what caused
`Pairing code failed (Connection Closed)` in 1.0.1.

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
| `UPDATE_REPO` | `tyrantping/ARIES` | Self-update source: GitHub `owner/repo` for `.checkupdate` / `.update` (see [Self-update](#self-update-update)). Only set this if your repo is not `tyrantping/ARIES`. |
| `UPDATE_URL` | _(none)_ | Self-update source: direct zip URL (wins over `UPDATE_REPO`). |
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
| `.youtube <url\|query>` | Download YouTube audio/video (yt-dlp auto-installed, no key). |
| `.tiktok <url>` | Download a TikTok video (yt-dlp auto-installed, no key). |
| `.instagram <url>` | Download Instagram media (yt-dlp auto-installed, no key). |
| `.facebook <url>` | Download Facebook video (yt-dlp auto-installed, no key). |
| `.mediafire <url>` | Download a MediaFire file. |
| `.menu [1\|2]` | Menu in the saved appearance (1 = text, 2 = Rich HTML, default 2). `.menu 1` / `.menu 2` override once. |
| `.menuappearance 1\|2` | Set the saved menu appearance (alias `.menumode`). |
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
| `.checkupdate` / `.update` (owner only) | Self-update: check for / install a new version from GitHub (see [Self-update](#self-update-update)). |

## Self-update (`.update`)

The bot updates itself from GitHub with a command instead of you
re-downloading a zip — and it works for bots installed from a zip, no
git needed on the host. Full setup steps: [`UPDATE_SETUP.md`](UPDATE_SETUP.md).

- **Setup:** put the bot code on GitHub — the default update repo is
  already **`tyrantping/ARIES`**, so no env var is needed unless you
  fork or rename the repo. Two paths: **(A)** push the code to the
  `main` branch and `.update` downloads it as a tarball (no Release
  needed), or **(B)** create a GitHub Release (tag like `v1.0.6`) and
  attach the zip, and `.update` downloads the release asset.
  To use a different repo, set `UPDATE_REPO` (`owner/repo`) — or
  `UPDATE_URL` (direct zip URL, wins over `UPDATE_REPO`) — on the
  panel, then restart once.
- **Commands (owner only):** `.checkupdate` (alias `.check-update`)
  reports newer / up to date / source unreachable, or the exact setup
  steps when nothing is configured. `.update` only runs when a newer
  version exists: it downloads the zip, verifies it, backs up the
  current install, installs the new code, runs `npm install`,
  syntax-checks the new `index.js`, then replies and restarts — the
  panel daemon brings the bot back on the new version.
- **Preserved:** `sessions/` (no re-pairing), `data/` (including
  `data/aries.json`) and `.env` are never deleted or overwritten.
- **Failure / rollback:** if the download, zip verification or syntax
  check fails, the backup in `backups/update-<timestamp>/` is restored
  automatically and the bot keeps running the old version — no restart
  happens. An `npm install` failure alone does not fail the update if
  the new `index.js` passes its syntax check; the npm result is
  recorded and reported to the owner.
- After a successful update the bot sends the owner one message on the
  next connection: `✅ ARIES MD updated to <to> (from <from>)`.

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

1. Upload `ARIES-MD-ULTIMATE-1.0.6.zip` to the panel and unzip it.
   This one zip is the file for every host — Pterodactyl /
   bot-hosting.net panel, Render, Railway — and its contents
   (`index.js` at the root) are the install. There is no second zip
   to choose between.
2. Startup file: `index.js`, startup command: `node index.js`.
3. Set `OWNER_NUMBER` in the panel env vars. Leave `PORT` unset — the
   panel allocates the port, and ARIES uses `SERVER_PORT` (or
   `ALLOCATED_PORT` / `PANEL_PORT`) when `PORT` is unset.
4. Start the server. The console prints a clickable link after boot:
   `Dashboard: <url>` and `Pairing page: <url>/pair`. Open the pairing
   page (no login) and scan the QR or enter your number. The dashboard
   (login `ALMEER` unless you set `DASHBOARD_PASS`) is at `<url>/`.
5. **URL detection:** ARIES uses `PUBLIC_URL` if set, then host-provided
   env, then a real (non-`0.0.0.0`, non-private) `SERVER_IP`, then the
   first public `Host` header it sees, and finally looks up the
   machine's public IP (ipify & co.) and combines it with the panel
   port. Set `DISABLE_IP_LOOKUP=1` to turn the lookup off.
6. **Port:** the panel-allocated port (`SERVER_PORT` / `ALLOCATED_PORT` /
   `PANEL_PORT`) now wins over `PORT`. Don't copy `.env.example` to
   `.env` with `PORT=3000` — leave `PORT` unset on panels.

## Status command reference

```text
.autoview on|off
.autoview all|select
.addview 2547XXXXXXXX
.delview 2547XXXXXXXX
.listview

.autoreact on|off
.reactmode default|normal|multiple|almeer|custom
.setreact 🖤
.addreact 🔥
.delreact 🔥
.listreact
.reactscope all|select
.addreactcontact 2547XXXXXXXX
.delreactcontact 2547XXXXXXXX
.listreactcontacts
```

`multiple` rotates randomly through the configured emoji list, using one
native reaction per status. Arbitrary image files cannot be native WhatsApp
reactions, so the bundled ALMEER graphic stays a brand asset; `almeer` mode
sends the two-line text design below, and `almeer1` the one-line fallback.

```text
.autoreact on almeer    ✧ALMEER✧  /  ✦•┈┈ ✠ ┈┈•✦  (two lines, fresh-install default)
.autoreact on almeer1   ✧ALMEER✧                     (one line)
.autoreact on mid1      spacer tests: push ✧ᴀʟᴍᴇᴇʀ✧ right, into the
.autoreact on mid2      empty black space before the message icon.
.autoreact on mid3      mid1 Braille blanks · mid2 Hangul fillers ·
.autoreact on mid4      mid3 em spaces · mid4 non-breaking spaces (all
.autoreact on mid5      behind a visible ✧ anchor) · mid5 ⬛ black
.autoreact on mid6      squares · mid6 ┈ dashes
.autoreact on mid1 ✧ᴀʟᴍᴇᴇʀ✧   (write ANY name yourself; spacers automatic,
                                      your name never changed)
.autoreact on mid1:5   choose the spacer count yourself (0-30, mid1-mid6)
.autoreact on mid1:5 ✧ᴀʟᴍᴇᴇʀ✧   (your count + your exact name)
.autoreact on 🔥 | random | ❤️,🔥,😂
```

## What's new in 1.0.22 — Phase 1 lab (7 owner-only live tests)

Nothing removed: AI calls (1.0.21 audience modes), the 1.0.14 lab,
self-restart, ALMEER logo and middle-name reaction are all as they were.
Baileys exactly 7.2.0. Seven new lab tests, none claimed live until a phone
proves them — full order, screenshots and outcomes in
**PHASE1-TEST-GUIDE.md**:

- `.sheettest` — typed `single_select` list sheet, alone as WhatsApp
  requires; the chat is armed 10 minutes and a tap is read back with
  Baileys' `getInteractiveResponse` (owner tapping their own phone counts).
- `.accounthealth` — reach-out time lock + new-chat cap, asked separately,
  raw answer plus plain verdict; sparse on personal accounts, green is not
  a no-ban promise.
- `.livetest` — one scoreboard message edited 5 times, 3 seconds apart.
- `.datepoll [s]` — **experiment**: raw `pollCreationMessageV3` because the
  typed helper strips `optionDatetime`; Nairobi evenings, human date in each
  option name as fallback, milliseconds or seconds variant.
- `.loctest` — typed `send_location` button; an armed chat reads the pin back.
- `.addresstest` — **long shot**: `address_message` is not a 7.2.0 button, so
  the generic name+params path is tried and the exact refusal printed.
- `.sharehistory <number>` — `sendGroupHistory` to one explicit member.
  Baileys has no store and `messageStore` keeps only descriptors, so a lean
  in-memory ring recorder keeps full group messages since boot (120/group,
  view-once/protocol/reactions never, nothing on disk); too little history
  is said plainly instead of faked. Admin/membership are WhatsApp's call.

## What's new in 1.0.21 — call audience: everyone, contacts, blocklist

The call assistant can now answer **everybody**, but nothing switches by
itself: the default is still the `.callallow` list.
`.callassistant audience everyone|contacts|allowlist` — everyone is any
1:1 voice/video caller (strangers and hidden LID numbers included, DM says
"number hidden"); contacts is honestly only numbers the bot has really
seen (WhatsApp contact/history events when sent, 1:1 chats/messages since
1.0.21, plus the allowlist; group members never count, and it is NOT the
phone address book — ARIES has no contacts store). `.callblock <number>` /
`list` / `remove` (`.callunblock`) beats every mode, left ringing never
rejected; group calls are never answered. Contacts/everyone callers first
hear a recorded-and-transcribed notice; allowlist calls are unchanged. A
persisted Nairobi-day Groq counter (one turn = one caller utterance, plus
the summary) pauses the AI at 90 turns or after an HTTP 429 — later calls
take voicemail, one owner DM per day, a talking call is never cut off.
`.calldiag` shows audience, blocklist, known contacts, today's calls/turns
and hidden callers. See CALL-TEST-GUIDE.md.

## What's new in 1.0.20 — natural call ending, 3 minutes

The caller never has to say bye. A complete message earns one confirm +
"Is there anything else?" / "Kuna kingine?"; code then closes warmly on
okay/sawa/hapana/asante/that's it or ~7s of silence, invites a bare
"yes/ndio" to keep talking, and continues on new detail. The model's
`[COMPLETE]` hint can only trigger that question — never a hang-up, and
ignored outright on a real question, so the 1.0.18 cut-off bug cannot
return; `[END]` stays ignored and mid-conversation silence keeps the
1.0.19 "Are you still there?" flow. Default ceiling is now **3 minutes**
(20 turns; `.callassistant minutes <1-15>`, an explicitly stored setting
is respected): an efficient name → message → key detail → confirm prompt,
code-enforced wrap-up ~30s before the limit (no new questions), and the
limit itself closes between exchanges, never mid-sentence. DM and
`.calldiag` name the exact ending. See CALL-TEST-GUIDE.md.

## What's new in 1.0.19 — the model cannot end a call

Live 19 Dec, the AI receptionist hung up after ~3 questions every time:
gpt-oss-20b appended `[END]` to its own follow-up question and the code
obeyed it, skipping the goodbye. Now code alone ends calls — the token
is stripped and ignored, the prompt no longer teaches it, one question
at a time is enforced in code, and a call ends only on caller goodbye
(bare thanks mid-conversation does not count), hang-up, silence after a
spoken "Are you still there?" (~14s + ~14s, thinking time never counted),
or 20 turns / about 5 minutes (`.callassistant minutes <1-15>`, ended at
a natural break). DM and `.calldiag` show the end reason and turn count.

## What's new in 1.0.18 — Groq model discovery

- No hardcoded Groq model. `llama-3.3-70b-versatile` left free/developer
  Groq in Aug 2026, so ARIES lists the key's own models at `.addkey`, call
  start and `.calldiag`, ranks production chat/Whisper first (guards,
  voices and embeddings excluded), caches the choice, and on a mid-call
  404 re-lists and retries once with the next model. Reasoning models
  (gpt-oss/Qwen) get `reasoning_effort: low` and a token budget that can
  still produce an answer.
- Video-call logo is the owner's exact ALMEER shield image, re-encoded 360x640 H.264; placeholder was seen live first.
- Video-call audio: receiver subscribed before the logo track; total /
  collected / loud frames reported honestly, so a silent caller is never
  blamed on UDP.

## What's new in 1.0.17 — CALLS, properly

- **`.addkey` validates the key with Groq before saving it.** A Grok/xAI
  key (`xai-…`) or any refused key is rejected with the plain reason and
  never saved as good; Groq keys start `gsk_`. `.calldiag` shows validated
  yes/no. A known-bad old key gives clean voicemail, not a broken AI.
- **Video calls answered with the ALMEER logo, no camera** — a pre-encoded
  H.264 Constrained Baseline logo track through baileys-voip's VideoPlayer
  (no ffmpeg needed on the host), including mid-call video upgrade.
  Unproven live until the owner's screenshot; audio-only fallback is
  chosen before accepting if the logo cannot be sent.
- **Owner-first answer delay, default 3s** (`.callassistant delay <0-30>`).
  If the owner answers or declines in the window, endedElsewhere/missed
  plus the ringing map cancel the bot. Outgoing calls are never touched:
  the bot only hears incoming offers and never places or rejects a call.

## What's new in 1.0.16 — SELF-RESTART

- **`.update` no longer leaves the bot stopped.** The old code installed
  the update, exited, and trusted the panel to restart it. Panels that do
  not auto-restart simply showed "stopped" until the owner restarted by
  hand. Now the process the panel runs is a tiny supervisor that **never
  exits**; the bot runs as its child. `.restart` and `.update` close
  WhatsApp cleanly, the child exits with an intentional-restart code, and
  the supervisor starts the bot again on whatever code is on disk. A
  detached-replacement trick was deliberately not used as the design:
  Pterodactyl-style panels can stop the whole container when the main
  process exits, children and all (it remains only as a fallback for
  unsupervised runs, with that caveat).
- **`.restart` (owner only)** proves it on your panel without an update.
  After a restart or update the bot DMs the owner **back online, version
  X** once WhatsApp connects.
- **Crash-loop protection:** crashes respawn with backoff (2s-30s); more
  than 5 crashes that each lived under 30s and ARIES stops honestly with
  the reason in the log instead of spinning forever. One supervisor per
  install (verified pid lock), panel stop signals are forwarded to the bot.
- Sessions, `data/`, `.env` and the `.addkey` key in `data/private/` are
  untouched. `ARIES_NO_SUPERVISOR=1` runs the bot directly like 1.0.15.
  **One last manual restart:** updating FROM 1.0.15 or older is done by the
  old code, which still just exits — so that one update may still need a
  panel restart. Every restart and update after 1.0.16 is automatic.

## What's new in 1.0.15 — CALLS

- **Voice-call assistant, owner only, OFF by default.** ARIES can answer
  WhatsApp voice calls from numbers you allow with `.callallow`, and only
  those. Everyone else — plus group calls, video calls, and a second call
  while one is running — is left ringing on your phone, never rejected.
  Full order and pass/fail table: **CALL-TEST-GUIDE.md**.
- **No key = voicemail:** greeting, tone, up to 60s recorded, the WAV sent
  to your DM with caller and time. **Free Groq key = AI receptionist:**
  `.addkey <key>` in your private chat (the message is deleted for
  everyone, the key is never shown, logged, or stored in the database;
  `GROQ_API_KEY` in the host environment also works and wins). It listens,
  transcribes, answers in English or Swahili as ALMEER's assistant — never
  pretending to be you — takes the message, and sends you the transcript
  and a summary. If the AI pipeline fails mid-call the caller gets the
  voicemail instead.
- `.calldiag` says honestly whether this host can do calls at all.
  WhatsApp call audio needs **outgoing UDP**; many free panels allow only
  TCP, and on those the bot answers into silence. That is a host limit,
  not a bug. The four call packages are optional dependencies, so a host
  where they cannot install still boots with every normal command working.
  Baileys is still exactly 7.2.0 (the voip package's unscoped `baileys`
  peer is pinned by alias to the same 7.2.0), zero git dependencies, and
  nothing from 1.0.14 was removed.

## What's new in 1.0.14 — LAB

- **ARIES MD LAB, owner only.** ARIES is the prototype, so new WhatsApp
  ideas are tested live here first and only what works moves to RIOT.
  Start with `.lab`. Full order, screenshots and what each outcome means:
  **LAB-TEST-GUIDE.md**.
- Real sends, honest results: `.groupstatus`, `.mentionstatus`,
  `.imagepoll`, `.eventtest`, `.waveart`, `.statustest color|audio`,
  `.covertest`, `.tagtest`, `.cardtest`, `.copytest`, `.albumtest`. Every
  reply says what was sent, where, what to screenshot, and the exact error
  if WhatsApp refused. Chat tests land in the chat you type them in (use
  your test chat/group); status tests go to **you only** unless you add one
  test number, and the audience size is always printed.
- `.statustest poll` is a labelled **experiment**: Baileys 7.2.0 only tags
  the `STATUS_POLL` link, it does not build WhatsApp's own status-poll
  inside, so WhatsApp may show it, split it, or drop it.
- Status **question / Add Yours are not faked**. Those commands post
  nothing; they arm `.labcapture`, which records the real shape of a
  genuine one when it arrives (off by default, in memory only, secrets
  stripped, ordinary chats never stored) so the next build can copy
  WhatsApp instead of guessing.
- Lab artwork, tone and PDF live in `assets/lab/`, generated at build time
  because the bot has no image/audio encoder. Baileys is still exactly
  7.2.0 and nothing from 1.0.13 was removed or changed in behaviour; the
  menu gained a Lab section last.

## What's new in 1.0.13

- **Black hearts removed — name only.** Live test of 1.0.12 (2026-12-18
  screenshot): `.autoreact on mid1:7` was perfect, the small name clear in
  the middle black space on one line. The built-in mid1-mid6 design is now
  exactly `✧ᴀʟᴍᴇᴇʀ✧`, no 🖤 anywhere; the ✧ anchor, calibrated spacer
  counts, adjustable count (`mid1:7` etc.), and everything else are
  unchanged. A name you write yourself is still kept exactly as written,
  hearts included if you type them. To get the new no-hearts default for
  sure (this also clears any saved written name, and mid1's default count
  is already 7): `.autoreact on mid1`
- Honest limit: without the two hearts the design is narrower, so it may
  sit slightly left of where the heart version ended; raise the number
  (e.g. `.autoreact on mid1:9`) if you want it further right. One fresh
  status per number.

## What's new in 1.0.12

- **The name in the middle, on one line — spacers calibrated, count
  adjustable by you.** Live test of 1.0.11 (2026-12-18 screenshot): the
  unseen blanks DO have width in WhatsApp, but 14 Braille blanks were too
  many — the reaction wrapped, leaving the first 🖤 alone in the middle
  and ✧ᴀʟᴍᴇᴇʀ✧🖤 back at the bottom-left on the next line. Defaults are
  now sized to keep the whole design on one line, name starting just
  right of "Just now": `mid1` Braille blanks x7, `mid2` Hangul fillers
  x4, `mid3` em spaces x4, `mid4` non-breaking spaces x7, `mid5` ⬛ x2,
  `mid6` ┈ x4. Anchors, the small design, and your own written name are
  unchanged.
- **Tune it yourself, no new build ever needed for spacing:**
  `.autoreact on mid1:5` sets exactly 5 spacers (any whole number 0-30,
  same for mid2-mid6, also `.reactmode mid1:5`), and
  `.autoreact on mid1:5 🖤✧ᴀʟᴍᴇᴇʀ✧🖤` takes your count plus your exact
  name, kept character for character. The keyword and count are stored,
  so it survives a restart; no count means the calibrated default, and
  changing only the number keeps your saved name. A count outside 0-30
  is rejected with nothing changed. `.statusdiag` shows the mode and the
  spacer count.
- The wrap lesson, for tuning: **too many blanks and WhatsApp wraps the
  name to the next line — lower the number. Name still too far left —
  raise it.** One fresh status per number you try.
- Honest limit: the new defaults are estimated from one screenshot on
  one phone (720px wide). Another phone, a longer saved contact name, or
  a bigger WhatsApp font can shift where the wrap happens — that is
  exactly what the adjustable count is for. Which unseen spacer each
  phone honours best is still a live test; `mid5`/`mid6` always take
  width but can be seen.

## What's new in 1.0.11

- Spacer test modes `mid1`-`mid6` for the small design `🖤✧ᴀʟᴍᴇᴇʀ✧🖤`.
  Live test of 1.0.10 (2026-12-18) proved auto-react works and WhatsApp
  draws two real lines, anchored at the avatar's bottom and growing
  upward — but the small one-line design sits over "Just now", and
  copy-pasted leading blanks moved nothing (chat copy can strip them, and
  Android/WhatsApp can trim leading blank-like characters). So the spacers
  are now built into the bot as explicit escapes, only the mode keyword is
  stored, and nothing is trimmed on the reaction path. `mid1`-`mid4` start
  with a visible `✧` anchor so their blanks are internal: Braille blanks
  (U+2800 x14), Hangul fillers (U+3164 x7), em spaces (U+2003 x7),
  non-breaking spaces (U+00A0 x14). `mid5` is ⬛ x4 and `mid6` is ┈ x8.
- Honest limit: which invisible spacer WhatsApp actually honours is
  unknown until a live test on a phone — it may collapse some of them to
  zero width. `mid5`/`mid6` are guaranteed width but visible-ish (black
  squares are near-invisible in dark mode and obvious in light mode).
  You can also WRITE THE NAME YOURSELF: `.autoreact on mid1 🖤✧ᴀʟᴍᴇᴇʀ✧🖤`
  — or any name at all there. The unseen spacers go in front
  automatically, your characters are used exactly as you wrote them
  (nothing added, nothing changed, spaces kept), and it is stored so it
  survives a restart. `.autoreact on mid1` with no name goes back to the
  small ALMEER design. Same for mid2-mid6.
  Test one mode per fresh status and check the viewed-by list;
  `.statusdiag` now shows the active mode. Default, `almeer`, `almeer1`,
  single / random / comma-list / normal / multiple / custom / scope
  behaviour is unchanged.

## What's new in 1.0.10

- The owner's exact status-reaction design is now the fresh-install default
  and the `almeer` mode, two lines: `✧ALMEER✧` over `✦•┈┈ ✠ ┈┈•✦`.
  `.autoreact on almeer` sets it, `.autoreact on almeer1` sets the one-line
  `✧ALMEER✧` fallback, and single-emoji / `random` / comma-list / normal /
  multiple / custom / selected-contact behaviour from 1.0.9 is preserved.
  An explicitly owner-stored emoji is never overwritten by the new default.
- Honest limit, untested live: WhatsApp's status screen was built for one
  emoji. It may render the reaction as two lines, squeeze it into one line,
  or clip the divider. Letters and text crosses are painted grey by the app;
  no code can colour them. Test with a real status, and use `almeer1` if the
  bottom line is clipped.
- Fixed three 1.0.9 test failures found while building: a selected-contacts
  list could match a non-selected poster via the chat's `remoteJidAlt`
  (now only the poster's own `participantAlt` counts), `.statusdiag` showed
  the wrong reaction for legacy/ALMEER settings, and a dashboard test still
  expected version 1.0.8.

## What's new in 1.0.9

- Added owner-only all/selected status-view controls and private contact lists.
- Added default black-heart, normal, rotating multiple/custom emoji, and ALMEER A-mark status-reaction modes.
- Added selected-contact reaction scope and the black/white ALMEER SVG brand mark.
- Strengthened linked-account owner detection with saved credential identity fallback.

## What's new in 1.0.8

- **Text menu redesigned (menu 1)** — the `.menu` text menu now shows
  a bot-info header (version, prefix, uptime, status, bot and owner
  numbers, menu mode) followed by a WhatsApp "Read more" collapse, then
  8 categories with one command per line (` ⇛ .ping`). The list is built
  from the real plugin loader, so new commands appear automatically.
- **Rich themes** — `.richtheme hacker|classic|neon|vapor|arcade|glass|auto`
  (owner-only). `auto` (the default) picks a different look for every
  card. The classic theme keeps the dark/gold menu look.
- **Menu appearance 2 = every command as a Rich card** — with
  `.menuappearance 2`, plain-text command replies are now sent as themed
  Rich HTML cards (title = the command). Media replies stay native
  WhatsApp media; menu 1 stays plain text.
- **Status fixes** — the auto-view/auto-react recipe was audited against
  the working reference: the `readMessages` key, stub skipping, dedupe
  and react target were already correct; the missing piece was a
  `sendReceipts` fallback (added). Auto-react stays OFF by default
  (same as the reference) — run `.autoreact on` to enable it.
  Out-of-view delay is now honoured (default 30s). New `.statusdiag`
  shows toggles, the last status event, and viewed/reacted counts.
- **New commands** — `.play` (YouTube audio via yt-dlp, `.stop` cancels),
  `.schedule` (owner-only timed messages), `.remind` (personal
  reminders), and the autostatus suite (`.addstatus` / `.liststatus` /
  `.delstatus` / `.setatime` / `.statusqueue` / `.clearstatusqueue` /
  `.testpost`). Scheduled jobs persist in the database and survive
  restarts. Total: 58 plugins, 76 commands.
- **Public page** — the dashboard now has a no-login landing page at
  `/public` (bot state, version, uptime, command list, links to `/pair`
  and the dashboard login). No secrets are shown.

## What's new in 1.0.7

- **Rich HTML now uses the proven card shape** — 1.0.5/1.0.6 cards
  showed "Update WhatsApp" on the user's up-to-date Android phone
  while another bot's cards rendered on the same phone. Cards are
  now sent in the full proven shape: a `GenAIUnifiedResponse`
  (with a `response_id`) whose section holds a
  `GenAISingleLayoutViewModel` with the `FOAHtmlPrimitiveDemoDONOTUSE`
  HTML primitive, plus `messageContextInfo.botMetadata` carrying
  the same `response_id`, built with Baileys
  `generateWAMessageFromContent` and sent with `relayMessage`.
  `.richvariant foa` keeps the old 1.0.4 flat-JSON envelope as a
  legacy fallback, and `.richtest` still sends a tiny card to check
  rendering in seconds. The document send stays only as a fallback
  if the inline send fails.

## What's new in 1.0.6

- **Self-update now works out of the box** — the update source
  defaults to `tyrantping/ARIES`, so no env var is needed: push the
  code to `main` and `.update` pulls the main-branch tarball (no
  Release required), or attach the zip to a GitHub Release and the
  release asset is used instead. Full setup:
  [`UPDATE_SETUP.md`](UPDATE_SETUP.md).
- **One file for every host** — there is now a single zip
  (`ARIES-MD-ULTIMATE-1.0.6.zip`, `index.js` at the root) that
  deploys on the panel, Render, and Railway, and its contents are
  the GitHub repo root.

## What's new in 1.0.5

- **Self-update with `.update`** — the bot now updates itself from
  GitHub instead of you re-downloading a zip: set `UPDATE_REPO`
  (`owner/repo`) or `UPDATE_URL` (direct zip URL) on the panel, then
  `.checkupdate` checks for a new release and `.update` downloads,
  verifies, backs up, installs and restarts. No git is needed on the
  bot host. `sessions/`, `data/` and `.env` are preserved, and a failed
  update restores the backup automatically without restarting. Full
  setup: [`UPDATE_SETUP.md`](UPDATE_SETUP.md).
- **Rich HTML variant** — Rich HTML cards now render in the default
  GenAI form, the form verified in the Sep 2026 audit; the FOA
  primitive envelope (1.0.4) remains as the fallback, switchable with
  `.richvariant`. Use `.richtest` to check how a card renders on your
  phone before relying on it.

## What's new in 1.0.4

- **View-once reply trigger fixed** — 1.0.3 crashed on every reply with
  `viewOnceCache is not defined` (the cache is named `cache`). Replies
  quoting a cached view-once message now trigger the download attempt,
  and the quoted message is recognised in more shapes (full view-once
  message, the wrapper itself, or the inner media message).
- **Owner commands now recognise the owner** — the evolve plugins
  (`.evolve`, `.evolve approve/generate/updates`) had their own
  env-only owner check that ignored the auto-detected owner. They now
  use the shared check, which matches on phone digits OR on the
  WhatsApp LID (senders can arrive as `123…@lid`), and against the
  live linked identity. `.owner` now replies with the detected owner
  number + source, your number as the bot sees it, and whether they
  match. If no owner can be resolved at all, owner commands stay
  denied with a message telling you to link the bot or set
  `OWNER_NUMBER` — "no owner" never means "everyone is owner".
- **Rich HTML menu now renders in chat** — 1.0.3 sent the card as an
  HTML document (`aries-menu.html`), which WhatsApp always shows as a
  file to download. 1.0.4 sends it as an inline card through the FOA
  primitive envelope (`botForwardedMessage → richResponseMessage`),
  with the document send kept only as a fallback if the inline send
  fails. Honest limit: this is an undocumented Meta AI primitive — it
  rendered on Android in a Sep 2026 audit; iOS/Web are untested. If a
  client does not render it, `.menu 1` (text menu) still works.
- **ARIES EVOLVE discovers on boot** — the discovery pass now runs
  immediately on the first successful connection (and still on the
  periodic timer), logging `ARIES EVOLVE: discovery pass started /
  finished, N proposal(s)`. It never installs anything and never
  changes code without owner approval. The last-discovery time is
  shown by `.evolve status` and in `/api/status`. A blocked panel
  network is logged, not fatal.

## What's new in 1.0.3

- **Owner auto-detection** — leave `OWNER_NUMBER` blank and the owner
  becomes the WhatsApp account that links the bot (saved in
  `data/aries.json`, survives restarts). A set `OWNER_NUMBER` always
  wins. `.owner` shows which one applies.
- **Status automation, wired** — `.autoview` (ON by default) actually
  marks `status@broadcast` messages read via Baileys `readMessages`;
  `.autoreact` (OFF by default) reacts with the stored emoji, `random`,
  or a list (`.autoreact on ❤️,🔥,😂`).
- **Menu appearance 1 / 2** — `.menu` follows the saved appearance
  (default 2 = Rich HTML); `.menuappearance 1|2` changes it,
  `.menu 1` / `.menu 2` override once. `.richmenu` still forces Rich.
- **View-once reply trigger works** — replying to a view-once message
  with any text, emoji or sticker (no command needed) now triggers the
  watch, and reacting to one does too when the message arrived while
  the bot was running. Arrival auto-forward still only forwards when
  WhatsApp actually provided a payload.
- **Downloads without an API key** — yt-dlp is auto-installed (see
  above); TikTok / Instagram / Facebook / YouTube / MediaFire (fallback)
  all use it.

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Dashboard login always fails | Wrong password — the default is `ALMEER` when `DASHBOARD_PASS` is unset. Passwords are compared exactly — check for stray spaces. |
| Pairing code fails with "Connection Closed" | Fixed in 1.0.2: the code is now requested only after WhatsApp's first QR event, retried automatically, and available any time from the `/pair` page. If it still fails, use the QR on the same page. |
| Dashboard link shows `0.0.0.0` / localhost | Fixed in 1.0.2 (bind addresses and private IPs are ignored; the public IP is looked up). If the lookup is blocked, set `PUBLIC_URL` or open the panel's allocated-port link once — ARIES remembers the first public Host it sees. |
| Pairing code is refused by the phone | Typed too late (codes expire quickly), wrong number, the number is temporarily flagged after many attempts (wait and retry), or the identity changed (`WA_BROWSER`). Tap **Start over / new QR** on the pairing page and try again. |
| `.menu` shows only a header | Rich HTML body failed (see below). The plain-text menu is the fallback — check the bot logs for the plugin error. |
| Rich card lags / taps do nothing | WhatsApp's sandbox kills heavy cards. ARIES MD cards are static-first, no blur/backdrop-filter, no remote media. Keep custom cards under 500KB. |
| Downloads fail with "yt-dlp is not installed" | ARIES tries to auto-install the standalone yt-dlp binary on first use. If the host has no internet access to github.com, install `yt-dlp` on the host (or set `YTDLP_PATH` to a binary) and restart. No API key is ever needed. |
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
- Owner-only commands check the effective owner (env `OWNER_NUMBER`,
  else the auto-detected linked account, matched on phone digits or
  LID, or the live linked identity); group-admin checks never crash on
  a metadata failure (they deny).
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
- **Downloaders use auto-installed `yt-dlp`, no API key.** On first use
  ARIES downloads the standalone yt-dlp binary from the official
  yt-dlp GitHub releases into `data/bin/`. If that download is blocked
  (no internet), downloads fail with a clean error instead of a fake
  file. Some providers rate-limit or block datacentre IPs regardless
  of the bot.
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
