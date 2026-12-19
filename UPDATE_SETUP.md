# ARIES MD — Self-update setup (`.update` / `.checkupdate`)

The bot can update itself with a WhatsApp command instead of you
re-downloading a zip by hand. It works for bots installed from a zip —
**no git is needed on the bot host**. The bot downloads the new code
and installs it itself.

**You only have to do one thing once: put the bot code on GitHub.**
The bot already knows where to look — the default update repo is
**`tyrantping/ARIES`** (https://github.com/tyrantping/ARIES) — so
**no env var is needed** unless you fork or rename the repo.

There are two ways to put the code there. Pick one.

## Path A — Push the code to main (easiest, no Release needed)

With the code on the `main` branch, `.update` downloads the branch
as a tarball. You never need to make a Release.

1. **Unzip the 1.0.6 zip on your computer.**
   You get a folder with `index.js`, `package.json`, `plugins/`
   and the rest at its top level.
2. **Open https://github.com/tyrantping/ARIES in your browser.**
   Click **Add file → Upload files**.
3. **Drag in the CONTENTS of the unzipped folder** — the files and
   folders inside it — not the zip file itself.
   **Never upload these:** `node_modules/`, `.env`, `sessions/`,
   `data/`. They are your private install files, not bot code, and
   uploading them would leak your login and settings.
4. **Commit to `main`.** Leave the branch as `main` and click
   **Commit changes**. Done — `.checkupdate` and `.update` now work.

**If you have git** (same result, a few commands, from inside the
unzipped folder):

```sh
git init
git add .
git commit -m "ARIES MD 1.0.6"
git branch -M main
git remote add origin https://github.com/tyrantping/ARIES.git
git push -u origin main
```

For a later version, repeat the same upload (or `git add .` /
`git commit` / `git push`) with the new code — the bot always takes
the newest code on `main`.

## Path B — Create a GitHub Release and attach the zip

With a Release, `.update` downloads the zip file attached to it
instead of the branch tarball.

1. On https://github.com/tyrantping/ARIES, click **Releases →
   Draft a new release**.
2. **Tag:** type `v1.0.6` (or newer, e.g. `v1.0.7`). The tag must be
   a version number like `v1.0.6` — that is what the updater compares
   against the installed version, so a tag like `latest` or `release`
   will not work.
3. **Attach the zip:** under "Attach binaries", upload the
   `ARIES-MD-ULTIMATE-1.0.6.zip` file.
4. Click **Publish release**. Done — `.checkupdate` and `.update`
   now work.

## Env vars (only if you fork or rename the repo)

If the repo stays `tyrantping/ARIES`, skip this — the default is
already set and nothing needs changing on the panel.

- `UPDATE_REPO=owner/repo` — the GitHub repo to update from.
  Only set this if your repo is not `tyrantping/ARIES`.
- `UPDATE_URL=https://…/some-file.zip` — a direct zip URL instead.
  `UPDATE_URL` wins if both are set. With this option the version
  is only known after the zip is downloaded, so `.checkupdate`
  says "version unknown — download to compare" and `.update`
  downloads first, then refuses to install if the zip is not newer.

Set the var on the panel and restart the bot once.

## Commands (owner only)

| Command | What it does |
|---|---|
| `.checkupdate` (alias `.check-update`) | Checks the source. Replies: update available (`1.0.6 → 1.0.7`), up to date, or source unreachable (with the reason). Nothing is downloaded or installed. |
| `.update` | Only runs when a newer version exists. Downloads the new code, verifies it, backs up the current install, installs it, runs `npm install`, syntax-checks the new `index.js`, then replies and **restarts the bot itself**. Since 1.0.16 the bot brings ITSELF back: the process the panel runs is a tiny supervisor that never exits, so no panel auto-restart is needed. It DMs the owner "back online" with the version. `.restart` tests the same mechanism without an update. |

Nothing is ever installed without the owner running `.update`.

## What is preserved

These are **never deleted or overwritten** by an update:

- `sessions/` — the WhatsApp login (no re-pairing after an update)
- `data/` — toggles, plugin state, proposals, `data/aries.json`,
  and the update flag `data/last-update.json`
- `.env` — all host configuration, including `UPDATE_REPO` /
  `UPDATE_URL` themselves

Everything else in the install is replaced by the contents of the
update (except `node_modules/`, which `npm install` rebuilds).

## What happens on failure (rollback)

- **Before installing:** if the download fails, the zip/tarball is
  invalid (no `index.js` + `package.json` at its root or one folder
  deep), or the downloaded version is not newer, nothing is touched
  — the bot keeps running the old version.
- **During install:** before anything is overwritten, the current
  install is copied to `backups/update-<timestamp>/`. If extraction
  fails, or the new `index.js` fails `node --check`, the backup is
  restored automatically and the bot keeps running the old version —
  **no restart happens**. `.update` replies with what failed and
  whether the backup was restored.
- **npm install:** if `npm install` fails but the new `index.js`
  passes its syntax check, the update still goes ahead (panels often
  fail on optional/native deps while the bot itself is fine). The
  npm result is recorded in `data/last-update.json` and mentioned in
  the owner's announcement message, so it is not hidden.

## After a successful update

On the next connection after the restart, the bot sends the owner one
message:

> ✅ ARIES MD updated to 1.0.7 (from 1.0.6)

…and then deletes the flag file, so the message is sent only once.

## If the repo is empty or private

`.checkupdate` will say the source is unreachable, and say why:

- **Empty repo** (nothing pushed to `main` yet, and no Release):
  there is nothing to download — finish Path A or Path B above
  first.
- **Private repo:** the bot downloads without a login, so GitHub
  refuses it. Keep the repo **public** (the bot code has no secrets
  in it — your secrets live in `.env`, which is never uploaded).
  If the repo must stay private, use `UPDATE_URL` with a direct
  link to a release asset instead.

## Notes

- The update must contain `index.js` + `package.json` at its root,
  or exactly one top folder deep (the way GitHub release zips and
  tarballs are laid out). Anything else is rejected.
- Extraction is done by the bot itself in pure Node (built-in
  `zlib` only) — no `unzip` binary and no extra npm dependency needed.
- `.update` is single-flight: running it twice at once returns
  "update already in progress" for the second call.
- The bot only ever downloads from the URL you configured
  (`UPDATE_URL`, or `api.github.com` / `github.com` for the update
  repo). It never runs code from anywhere else.
