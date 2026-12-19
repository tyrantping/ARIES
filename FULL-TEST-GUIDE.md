# 🧪 ARIES 1.0.26 FULL — test guide

**What changed:** Baileys **7.2.0 → exactly 7.2.4** (ARIES only; RIOT stays
7.2.0), plus everything from 1.0.25 kept — AI calls, Lab, Phase 1/2, Inner
Circle, self-restart, logo, mid-name, song fallbacks — and 36 new commands
(33 lab + 3 AI). Start with `.fulllab`.

## ⚠️ Before you deploy — session

- The session format is the same family (`useMultiFileAuthState`, same creds
  shape); Baileys 7.2.4 does not announce an auth break, so your linked
  session **should** carry over. "Should" is not proof: **back up the panel
  first** (sessions + data), and be ready to re-pair if WhatsApp logs the
  device out. Never delete the session to fix a deploy.
- 7.2.4 retired `buttonsMessage` sending — ARIES had none (checked by grep
  and a test). 7.2.3+ throws if a status reaction has no participant —
  ARIES now guards that twice. Interactive (`single_select`, carousel,
  native flow), `sendGroupHistory` and baileys-voip all still load; loading
  is not live proof, hence the re-test list below.
- Known 7.2.4 note: ARIES does not persist Baileys' scheduled-message cache,
  so a native scheduled message is held by WhatsApp, but ARIES may not be
  able to unschedule it after a restart. There is no unschedule command yet.

## 0. Upgrade re-tests FIRST (old things on the new Baileys)

Do these before any new toy. If one breaks, stop and tell Archie which.

1. **Session/pairing** — bot comes online without re-pairing; `.ping` answers.
2. **Status mid-name** — second phone posts a status; auto-view + `✧ᴀʟᴍᴇᴇʀ✧`
   middle reaction still land (this is the 7.2.3 status-reaction fix area).
3. **`.sheettest`** — sheet opens, tap read back exactly.
4. **`.cardtest`** — carousel still renders with buttons (7.2.4 changed how
   interactive messages are sent — this is the riskiest old feature).
5. **Call test** — call ARIES from the second number: greeting, AI answer,
   transcript in owner DM, logo on video.
6. **Rich menu** — `.menu 2` / `.richtest` still render inline (7.2.4 interactive changes).
7. **`.circlesong`** — song posts to the circle, purple ring check.

## 1. Safest new things (typed 7.2.4 APIs)

| Command | Risk | Pass looks like |
|---|---|---|
| `.nativeschedule 2 hello` (or `.schedule nativetest`) | SAFE | WhatsApp posts it in 2 min — even with bot stopped |
| `.stickerpack` | SAFE | Pack opens, you save it, shield sends from your tray |
| `.soundsticker` | SAFE-ish | Sticker plays the tone when tapped |
| `.usernamecheck almeer.ke` | SAFE, check only | Free/taken answer; nothing claimed without `claim confirm` |
| `.ptvtest` | SAFE-ish | Round video note |
| `.phonetest star` (reply) | SAFE | Message in Starred on phone |
| `.abouttest` | Honest no | Timed bubble is NOT in 7.2.4; normal about only |

## 2. Phase 4 AI (uses your Groq key + call quota)

Last **21 turns/day stay reserved for calls** unless you add `force`. A live
call always wins. Every reply shows `AI today X/90`.

- `.tafsiri sheng I will come tomorrow after work` — natural Sheng?
- `.tafsiri en <Sheng text>` — does it understand real Sheng back?
- Reply to a voice note: `.transcribe`
- In a group that has talked since boot: `.summary 50 sheng`
  (Restart = empty recorder, and it says so. No phone numbers are sent to
  Groq — Person 1/2 only. Voice notes are placeholders, never guessed.)

## 3. Phase 3 experiments (real proto, may be ignored)

Test chat/group, second phone watching. Screenshot both sides.

`.commenttest` (anchor + encrypted comment) · `.threadtest` (reply) ·
`.tabletest` (bare table+code, NO Meta AI disguise) · `.votext` ·
`.spoilertest` then `.spoilertest wrapper` · `.afterread 30` ·
`.stickerreact` (reply) · `.drafttest self` then `.drafttest clear` ·
`.statussticker <test number>` · `.webviewtest https://…` (**long shot,
guessed params**) · `.a2uitest` (capture only)

⚠️ `.almeertheme` may be a **shared** chat theme — the other side may see it.
Test chat only; `.almeertheme clear` undoes.
⚠️ `.all confirm <text>` alerts even muted members. Only a group that expects it.

## 4. Phase 5

- `.quiztest` — vote WRONG on second phone. Plain? `.quiztest v3`
- `.polltest anon|deadline|addoption|shuffle` — one flag each.
  `anon` is **not** true anonymity; never promise that to people.
- `.eventcover` · `.joinform` (read-only) · `.phonetest list`
- `.channelquiz <jid>` · `.channelonly <jid>` — **test channel**, real followers.
- `.channelpin` / `.eventlink` — honest "not in Baileys", nothing sent.

## 5. Real account changes (last, on purpose)

- `.privacyshield status` → read it → `.privacyshield on` (last seen/photo/
  group-add = contacts, online matches; never touches status, read receipts
  or calls, so the diary and call assistant keep working) → `.privacyshield off`
  restores what was saved.
- `.limitsharing on` in a test chat only.
- `.communitytest confirm` creates a **real** community, hard to undo,
  duplicates every run. `.communitygroup confirm` after it. Nobody is invited.
- `.usernamecheck <name> claim confirm` only when you are sure.

## Left out, and why

- **About bubble / timed about** — no API in 7.2.4.
- **A2UI/Bloks sending** — opaque server blob; capture-first only.
- **Event share link** — no MEX schema in Baileys; capture only.
- **Channel pin** — no newsletter pin call exists.
- **Membership form questions** — join approval exists, forms do not.
- **Unschedule command** — Baileys has `unscheduleMessage`, but without a
  persisted scheduled cache it would be unreliable after restart; next build
  if native scheduling proves itself.
- **Meta AI envelope for tables** — deliberately never; bare shape only.
- Bug fixed on the way: `.statuslinktest` sent `canonicalUrl`, which is not a
  proto field (protobuf silently dropped it). Removed; `matchedText` stays.

## Reporting back

For each: screenshot + one word — **works / plain / nothing / error**.
Only screenshot-proven features graduate to RIOT, and RIOT stays on 7.2.0
until you say otherwise.
