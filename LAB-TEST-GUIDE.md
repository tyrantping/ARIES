# ARIES MD 1.0.14 — LAB test guide

Owner only. These are **tests, not finished features**. ARIES sends the real
shape Baileys 7.2.0 builds, then tells you in plain text what it sent, where,
and what to screenshot. If WhatsApp or Baileys refuses, the reply prints the
**exact error** — that refusal is a result, not a crash. Nothing in the lab
is faked, and two things (status question, Add Yours) are deliberately *not*
sent at all, because nobody has seen their real shape yet. See "Capture
first" below.

## Before you start

- **Use your own test chat and test group** (you + a second number is
  enough). Chat tests land in the chat you type them in.
- **Status tests go to you only** unless you add one test number, e.g.
  `.statustest color 2547XXXXXXXX`. The reply always prints the audience
  size. A whole group or your contacts are never added behind your back.
  Note: "you only" proves how it renders in *My Status*; a second phone is
  the only way to prove what other people see and whether they get notified.
- **Rate limit: 10 commands per 10 seconds.** Pace the tests; a "slow down"
  reply means wait, not that a test failed.
- Screenshot failures and silence too. "Nothing arrived" is an answer.
- Baileys is still exactly **7.2.0**. Nothing from 1.0.13 was removed.

## Suggested order (safest and most likely first)

| # | Command | Where | Screenshot proof | Possible outcomes |
|---|---|---|---|---|
| 1 | `.lab` | anywhere | the list + capture state | List shows = lab loaded. "Unknown command" = old build still running. |
| 2 | `.statustest color` | anywhere | My Status opened | Violet + styled font = pass. Plain/black = WhatsApp dropped colour/font. No status = audience/self problem. |
| 3 | `.waveart` | test chat | voice note **before** playing, then play it | Pattern bars = WhatsApp trusts our waveform. Different bars = it redraws from audio. Four rising tones = audio is real. |
| 4 | `.covertest` | test chat | document bubble **before** download, then the opened PDF | ALMEER cover = pass. Grey PDF icon = thumbnail ignored. |
| 5 | `.albumtest` | test chat | the chat after it lands | One grouped album = pass. 3 loose pictures / strange empty bubble = album link ignored. |
| 6 | `.imagepoll` | test chat or group | the poll, then after voting | Pictures inside options = pass. Text poll + 3 loose pictures = link ignored. |
| 7 | `.eventtest` | test group best | event card + event opened | Date/place/RSVP/call button. The reply already warns if the call link came back without a token (broken link). Delete the test event after. |
| 8 | `.groupstatus hello` then `.groupstatus image` | **test group only** | group status ring/tray + status opened | Real group status = pass. Normal group message, or nowhere = WhatsApp refused/ignored it. |
| 9 | `.tagtest` | **test group only** | your message in the group + members list | `✧ᴀʟᴍᴇᴇʀ✧` tag by your name = pass. Only ever tags you. Undo: `.tagtest clear` (WhatsApp may refuse an empty tag — that is also a result). |
| 10 | `.statustest audio` | anywhere | My Status opened, playing | Plays + violet = pass. Plays plain = colour dropped. |
| 11 | `.mentionstatus 2547XXXXXXXX` | anywhere | My Status (mention chip?) + that phone's notice | Chip + notice = pass. In a group with no number it mentions the group **without** adding members to the audience, so WhatsApp may strip it — expected risk, no spam. |
| 12 | `.copytest` then `.cardtest` | test chat | whatever arrives; tap Copy and paste; tap a card button | Interactive/business shape: on a personal account WhatsApp may render it, show "update WhatsApp", or show nothing. All three are real answers. |
| 13 | `.statustest poll [number]` | anywhere | My Status list (how many items?), status opened, test phone voting | **Experiment.** Baileys only tags the link (`STATUS_POLL`); it does not build WhatsApp's own status-poll inside. Poll on the status = jackpot. Two statuses, poll dropped, or an exact refusal = we need a capture (below). |
| 14 | `.statustest question` / `.statustest addyours` | anywhere | the reply, then the capture | Posts **nothing**. Arms capture and explains. See below. |

## Capture first (status poll / question / Add Yours, and anything else)

`.labcapture` records the real shape of special messages that *arrive*, so
the next build can copy WhatsApp instead of guessing.

1. `.labcapture on`
2. Make the real thing happen. Best: **a second number** posts a status
   poll, status question or Add Yours to you, or sends an album / image
   poll / group status. Your own status posted from your phone may never be
   delivered back to the bot, so if you try that and nothing is kept, that
   does not prove the feature is impossible — try the second number.
3. Wait a few seconds, then `.labcapture show` (or `.labcapture show 1`).
4. Copy the output to Archie exactly as printed.
5. `.labcapture off` when done. `.labcapture clear` empties it.

Privacy: off by default, **in memory only, never written to disk**, cleared
on restart, ordinary chats are counted but never stored, and secrets
(`messageSecret`, media keys, media urls) are redacted and every buffer
becomes `<Nb>` before anything is kept. Only the owner can read it.

If "seen" rises but "kept" stays 0, WhatsApp is not delivering that kind of
message to this linked device — the same kind of server limit as view-once,
and no sending code can fix that on its own.

## Assets

`assets/lab/` was generated at build time (Python Pillow for the ALMEER
JPEG/PNG artwork and the real 1-page PDF, ffmpeg/libopus for the 3-second
Ogg/Opus tone), because the bot itself has no image or audio encoder and
adding one would bloat every deploy. The voice-note bars are designed
artwork, not an analysis of the tone; the tone itself is real audio.

## What was left out, and why

- **Status question / Add Yours sending** — no known child shape in Baileys
  7.2.0; capture-first instead of a fake.
- **Broadcasting tests to contacts or a whole group** — never. One named
  test number at most.
- **Tagging other people** — `updateMemberLabel` is your own tag only, and
  that is all `.tagtest` does.
- **Anything needing a newer Baileys** — 7.2.0 until you say otherwise.
