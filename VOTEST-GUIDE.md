# 👁️ ARIES 1.0.28 VOTEST — test only, removable

Official Baileys 7.2.4 only. No fork, no identity spoofing, no placeholder
resend tricks. Everything else is exactly 1.0.26 FULL.

## What it does
- Watches DM arrivals only (groups/status ignored, own messages ignored).
- View-once image/video/audio (v1/v2/v2Extension) auto-detected.
- If WhatsApp actually delivered the media (key + download locator):
  downloads and forwards it to your owner DM, caption
  `[View Once Auto-Forward] …`.
- If WhatsApp withheld it (empty payload / `view_once_unavailable`):
  ONE DM to you: view-once from X, open it on your phone. Nothing faked.
- No media is stored. Counts only, in memory (reset on restart).

## Commands (owner only)
- `.voauto status` — on/off (default ON in this test build)
- `.voauto on` / `.voauto off`
- `.vodiag` — seen / delivered / withheld / forwarded / failed counts

## What 1.0.28 fixes (from the 17:40 live result)
- The "you replied/reacted" DM was the OLD reply trigger, not the new
  arrival watcher — reply attempts now count separately in .vodiag.
- View-once nested inside ephemeralMessage (disappearing-messages
  chats) was invisible to the arrival watcher; now unwrapped.
- Running .vv used to wipe all .vodiag counters; fixed.

## Test steps (exact)
1. Deploy this zip on ARIES (session carries over). Send `.voauto status`.
2. AFTER the bot is back online, from another number DM the bot number
   a FRESH view-once photo. Do NOT reply to it or react first.
3. Wait ~10 seconds. Watch your owner DM: either the forwarded photo,
   or the withheld notice ("open it on your phone").
4. Send `.vodiag` and screenshot it. Seen should be 1.
   (A view-once that arrived before this boot/deploy can never count —
   counters are in-memory and start at zero every restart.)
5. Optional: view-once video and voice note the same way.

## Remove it / return to main
Redeploy `ARIES-MD-ULTIMATE-1.0.26-FULL.zip`. Session and data are
preserved by the updater/panel as usual; this test build adds no stored
media and only one toggle (`voauto`) in the database.
