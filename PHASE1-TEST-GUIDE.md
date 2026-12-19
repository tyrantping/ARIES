# ARIES MD 1.0.22 — Phase 1 lab test guide

Owner only, like every lab test. Nothing here is proven live yet — that is
what your screenshots decide. Only what passes on your phone graduates to
RIOT. Everything from before is untouched: AI calls, the 1.0.14 lab,
self-restart, ALMEER logo, middle-name status reaction. Baileys exactly 7.2.0.

**Pacing:** commands are rate limited (10 per 10 seconds). One test, look,
screenshot, then the next. Use your own test chat (message yourself) and
your test group with a second number. Replies print the exact error when
WhatsApp refuses — that refusal is a real result, screenshot it.

## Test order

### 1. `.accounthealth` — anywhere (your own chat is best)
Asks WhatsApp two things: is there a reach-out time lock on this number,
and is there a new-chat cap/warning? Prints the raw answer plus a plain
verdict.
- 📸 The whole message.
- Outcomes: 🟢 no lock + sparse/empty cap is normal on a personal account
  (green is not a no-ban promise). 🔴/🟠 means slow down with new numbers.
  An exact error means WhatsApp would not answer a personal account.

### 2. `.sheettest` — your own test chat
A card with one **Open menu** button; tapping should open a list sheet
(2 sections, 5 rows). The chat stays armed 10 minutes.
- 📸 (1) the card, (2) the sheet opened, (3) after tapping a row — ARIES
  should answer "You picked: lab_sheet_..." in the same chat.
- Outcomes: that answer = a real tappable menu is possible (big one for
  RIOT). Card but no answer = WhatsApp shows it but hides the tap from a
  linked device. Nothing at all = personal account cannot send sheets.
  Try it once in the test group too if your own chat shows nothing.

### 3. `.livetest` — test chat, then just watch for 15 seconds
One scoreboard message, edited 5 times, 3 seconds apart.
- 📸 The final FULL TIME message with its "Edited" mark.
- Tell Archie: did the score change in place, with no new bubbles and no
  extra notifications? That decides live scores/countdowns in RIOT.

### 4. `.datepoll` — test chat or test group  ⚠️ EXPERIMENT
A poll whose options carry real dates (tomorrow 7pm, day after 7pm, then
3pm, Nairobi time). Baileys' normal poll helper strips the dates, so this
one is built raw.
- 📸 The poll as it renders, then vote once and screenshot that.
- Outcomes: calendar-style date options = pass. A plain text poll (dates
  as words) = WhatsApp ignored the date field; then try `.datepoll s`
  once (seconds instead of milliseconds) and screenshot. Nothing = dropped.

### 5. `.loctest` — your own test chat only
A **Send location** button. Armed 10 minutes; the pin you send is printed
in that chat, so keep it private and feel free to pin Nairobi, not home.
- 📸 (1) the button, (2) what tapping opens, (3) ARIES reading the pin back.
- Outcomes: read-back = location requests work (deliveries, meet-ups,
  "send me your location" flows). Dead/absent button = business-only.

### 6. `.addresstest` — your own test chat  ⚠️ LONG SHOT
An address form button. This is **not** a Baileys 7.2.0 button and is
normally business checkout, so silence or a dead button is likely.
- 📸 Whatever arrives, or the exact error message.
- If a form really opens, use a fake Nairobi address — never your home.

### 7. `.sharehistory 2547XXXXXXXX` — inside your test group, last
WhatsApp's "share group history to a new member". Honest limits first:
ARIES only has the group messages it recorded **since it last started**
(in memory, max 120 per group, view-once never recorded; a restart empties
it), the number must already be a member, and WhatsApp allows this for
group **admins** only.
- Best setup: send several messages in the test group from both phones,
  then (ideal) add/re-add the second number so it genuinely missed them,
  then run the command with that number.
- 📸 On the **receiving** phone: did the old messages appear, with a
  history notice? Plus ARIES' reply (how many were bundled).
- Outcomes: old messages appear = pass. "Not enough history" = send a few
  group messages first and retry. Exact error (not a participant / not
  admin) = screenshot it. Bundle sent but nothing appears = WhatsApp
  dropped it.

## After the tests
Send the screenshots in this order and say, for each: pass, plain/dead, or
nothing. Only screenshot-proven features get designed properly and moved
to RIOT — the rest stay lab notes, not fake features.
