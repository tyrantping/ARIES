# ARIES MD 1.0.21 — CALLS test guide

## New in 1.0.21 — she can answer everybody

**Nothing changes by itself.** After updating, the audience is still your
`.callallow` list, exactly like 1.0.20. You open it up yourself:

- `.callassistant audience everyone` — **every 1:1 voice or video caller**
  is answered after your delay: strangers, numbers you never saved, even a
  caller whose number WhatsApp hides. Group calls never. Blocked numbers
  never. One call at a time, about 3 minutes, your phone rings first, and
  if you answer it yourself the bot stands down.
- `.callassistant audience contacts` — numbers the bot really knows, plus
  your allowlist. **Honest limit:** ARIES has no address-book store and
  WhatsApp does not hand a linked device your phone contacts on demand.
  Contacts = numbers this bot has really seen: WhatsApp contact/history
  events when WhatsApp sends them, plus 1:1 chats and 1:1 messages in
  either direction since 1.0.21, plus `.callallow`. Group members do NOT
  count. A saved contact who never messaged this account while the bot was
  watching may be unknown — unknown rings on your phone. `.calldiag` shows
  how many numbers it knows; the list grows as people message you.
- `.callassistant audience allowlist` — back to only your list.
- `.callassistant audience` — shows the current mode and all of the above.

**Blocklist (always wins):** `.callblock 2547XXXXXXXX`, `.callblock list`,
`.callblock remove 2547XXXXXXXX` (`.callunblock` works too). A blocked
number rings on your phone like normal in EVERY mode — never answered,
never rejected where they can see it. Honest limit: a hidden (LID) number
cannot be matched against the blocklist, because WhatsApp hid it.

**Hidden numbers:** in everyone mode she answers, and your DM says
"number hidden by WhatsApp (LID caller) — no number to call back or
block". LID digits are never shown as a phone number. In contacts and
allowlist mode a hidden caller is left ringing. `.calldiag` counts both.

**Recording notice:** contacts/everyone callers first hear "Please note,
this call is recorded and transcribed for ALMEER." (The old greeting clips
are pre-rendered audio whose exact wording was never written down, so
1.0.21 does not pretend they already said it.) Allowlist calls keep the
original greeting byte-for-byte. She always says she is ALMEER's AI
assistant, and the prompt carries no private data at all — no number,
address, schedule, prices or settings — and tells her to neither confirm
nor deny anything a stranger claims.

**Free Groq guard:** a persisted counter per Nairobi day. One AI turn =
one caller utterance sent to Groq (hearing + answer), plus one for the
summary. At **90 turns** (free Groq is roughly ~100 spoken turns a day),
or after Groq answers **HTTP 429**, later calls take clean voicemail —
greeting, recording, audio in your DM — and you get **one** DM that day.
A call already talking is never cut off by the counter. The AI returns by
itself at midnight, Nairobi. `.calldiag` shows today's AI calls, voicemail
calls and turns. (Host override if your allowance differs:
`ARIES_CALL_AI_DAILY_TURNS`.)

### Exact live test (1.0.21)
1. Update. `.calldiag` — Audience must say **ALLOWLIST only** (nothing
   switched by itself), blocklist 0, known contacts a real number.
2. `.callassistant audience everyone`, then call from a number that is
   **not** on your allowlist. She should say the recording notice, greet,
   take the message, and your DM shows `Audience mode: everyone`.
3. `.callblock <that number>` and call again — it must ring on your phone,
   never answered, never rejected. `.callblock remove <number>` after.
4. `.callassistant audience contacts` — a number that has messaged you
   1:1 should be answered; a never-seen number should ring. Tell me the
   known-contacts count from `.calldiag` either way.
5. Group call in everyone mode — must ring normally, never answered.
6. Screenshot the DMs and `.calldiag`. Quota and hidden-LID behaviour are
   simulated-tested only until a real 429 / hidden caller happens live.

---

## New in 1.0.20 — she finishes the call herself, in 3 minutes

Nobody has to say bye any more. When the message seems complete, she
confirms what she will pass to ALMEER and asks **"Is there anything
else?"** (Swahili: "Kuna kingine?") once. Then, decided by code:

- **"Okay / sawa / hapana / asante / that's it / thank you"** → "Okay,
  I'll pass that to ALMEER. Thanks for calling. Goodbye." and she hangs up.
- **About 7 seconds of silence** → the same warm goodbye. Not the long
  "Are you still there?" flow — that is only for silence mid-conversation.
- **A bare "yes / ndio"** means they DO have more: she says "Of course,
  please go ahead" and listens. She never hangs up on a yes.
- **New detail or a question** → the conversation simply continues.

The 1.0.18 bug cannot come back: the model's new `[COMPLETE]` hint can
only trigger the anything-else question, never a hang-up, and if it is
attached to a real question ("What time will you arrive?") it is ignored
completely, so the caller can always answer. `[END]` is still ignored.

**3 minutes maximum by default** (was 5; 20 turns unchanged). She is an
efficient receptionist now: name → message → one key detail (time, place
or callback) → confirm → anything else → close, no small talk. About 30
seconds before the limit (2:30 on the default) code makes her wrap up —
no new topics, confirm + anything else. At the limit she closes politely
**between exchanges**: the caller finishes their sentence, she finishes
her reply, then the goodbye. Nobody is cut mid-sentence. Want longer?
`.callassistant minutes 10` (1–15) — an explicit setting you stored
before is respected; if you never changed it, the new 3 simply applies.

Your DM and `.calldiag` say which ending it was: *conversation finished
naturally (caller said nothing else)*, *(silence after anything else)*,
*the caller said goodbye*, or *3-minute limit reached, closed politely
between exchanges*.

### Exact live test (1.0.20)
1. Update, `.calldiag` — check "about 3 minutes (3 by default".
2. **No-bye call:** call from the second phone, give name + message +
   time. When she asks "anything else?", say only **"Okay."** She should
   say she will pass it to ALMEER, thank you, and hang up herself.
3. **Silence call:** same, but after "anything else?" say nothing at all.
   Within about 7 seconds she should say the warm goodbye and hang up —
   no "Are you still there?".
4. **Yes call:** after "anything else?" say **"Yes"**, then add one detail
   when she invites you. Finish with "sawa" or silence.
5. **3-minute call:** keep talking and adding details. Around 2:30 she
   should stop opening new topics and wrap up; by about 3 minutes she
   closes politely between exchanges, never mid-sentence. Time it.
6. Screenshot the DMs — check the `Ended:` line on each.

---


## New in 1.0.19 — she will not hang up on her own question

**What was wrong (19 Dec, your calls):** the AI model was secretly adding
an end-of-call marker `[END]` to its own follow-up question — "Could you
give me the time you'll arrive?" — and the old code obeyed it instantly,
with no goodbye. That is why every call died at about the third question
(38s and 59s; no time or turn limit was anywhere near).

**The fix:** the model has no power to end a call at all. The marker is
deleted and ignored, and the prompt no longer even teaches it. A call now
ends only when:

- the **caller** clearly closes ("goodbye", "that's all", "kwaheri",
  "nimemaliza" — a bare "thank you" mid-conversation does NOT end it,
  unless it answers "anything else?"),
- the caller hangs up,
- about 14 seconds of silence, one spoken **"Are you still there?"**,
  then the same wait again, then a polite goodbye (thinking and speaking
  time never counts against the caller),
- or the ceiling: **20 AI turns / about 5 minutes**, ended between
  exchanges with a spoken goodbye, never mid-sentence.
  Change it: `.callassistant minutes 8` (1–15).

Also: one question at a time, enforced in code (the doubled "what time…
what time…" is cut to the first question); a short settle after the
greeting so talk-over echo no longer becomes a fake first turn ("to our
U."); unheard speech gets "Sorry, I did not catch that. Could you say it
again?" instead of silence. Your DM and `.calldiag` now say **why** the
call ended and how many AI turns it ran.

### Exact live test
1. Update, `.calldiag` — check "up to 20 turns / about 5 minutes".
2. Voice call from the second phone. Answer **at least 6 questions**:
   name → message → time → place → a short "Yes" → one extra detail.
   She must keep listening after every question.
3. Say "That's all, goodbye." She says goodbye, then hangs up.
4. Check the DM: full transcript, `Ended: the caller said goodbye…`,
   6+ AI turns. Screenshot it.
5. Second call: answer once, then stay silent. You should hear
   "Are you still there?" after about 14s — speak, and it continues;
   or stay silent again and she says goodbye politely.

---

## New in 1.0.18 — the Groq model fix (read this first)

Your key was CORRECT. Whisper heard the caller; chat died with HTTP 404
because `llama-3.3-70b-versatile` was shut down for free/developer Groq
accounts on 16 Aug 2026 (enterprise only now). No model is hardcoded any
more: at `.addkey`, at call start and in `.calldiag`, ARIES asks Groq what
THIS key can use and picks from that list (Dec 2026: chat
`openai/gpt-oss-20b`, ears `whisper-large-v3-turbo`, backups ready). If a
model vanishes or 404s mid-call, it re-lists and retries once with the
next model. You do NOT need a new key.

Also: the audio receiver is subscribed before the logo track on video
calls, and reports count TOTAL frames. "Caller spoke, then went quiet"
will never be reported as blocked UDP again.

Your exact ALMEER logo (white winged shield on black, sent 19 Dec) is now the video-call logo, centred with wings/text fully inside — the placeholder you saw live is gone.

Test: update → `.calldiag` (must show chat + ears models) → voice call
and talk → video call, screenshot the logo.

---

## New in 1.0.17 — read this first

1. **The key is validated before it is saved.** Grok (xAI, keys start
   `xai-`) is NOT Groq (keys start `gsk_`, console.groq.com). `.addkey`
   now asks Groq itself first: a wrong-service or refused key is rejected
   with the reason and never saved as good. `.calldiag` shows
   `validated: ✅ yes` or `❌ NO`. If you saved a wrong key before 1.0.17,
   just `.addkey <the real gsk_ key>` again — calls stay on clean voicemail
   until then.
2. **Video calls are answered with the ALMEER logo, no camera.** A
   pre-encoded 360x640 logo track is sent as the camera side; the caller
   should see the logo while the assistant talks. If the caller switches a
   voice call to video mid-call, same logo. This is real baileys-voip video
   (H.264), but it has not been seen on a live WhatsApp call yet — your
   screenshot is the proof. If the logo does not show, screenshot the call
   screen and `.calldiag`.
3. **Your phone rings first.** Default delay **3 seconds**:
   `.callassistant delay 2` (0 = instant, up to 30). If you answer or
   decline on your phone in that window, the bot stands down — it checks
   the whole time and can never steal a call you took.
4. **Calls you make are never touched.** The bot only listens for incoming
   offers; it never places, rejects or joins a call. Calling someone
   yourself goes through exactly like normal.

Test order for 1.0.17: deploy → `.calldiag` (check validated + delay +
logo) → `.addkey <gsk_ key>` if needed → voice call from the second phone
(AI should really talk now) → **video call** from the second phone
(screenshot the logo) → set `.callassistant delay 10`, call again and
answer on your own phone inside 10s (bot must NOT take it) → set delay
back to 2 or 3.

---

The bot answers WhatsApp **voice calls** from numbers you allow, and only those.
No key = voicemail. With a free Groq key = an AI receptionist that talks to the
caller, then sends you the transcript.

**Read this first — the one thing that can kill it:** WhatsApp call audio travels
over **UDP**. Many free panels allow only TCP (messages work, call audio cannot).
If that is your host, the bot will answer and then hear nothing. That is a host
limit, not a bug, and no code fixes it. The tests below are ordered so you find
this out in one call instead of guessing.

Everything else in ARIES is unchanged. If the call packages cannot install on a
host, the bot still boots and every normal command still works — `.calldiag`
says what is missing.

## Exact order

### 1. Deploy 1.0.15 the normal way
One flat zip, same as always. Do **not** delete your session. The install adds
four optional packages; Baileys stays exactly 7.2.0.

### 2. `.calldiag`
Screenshot this whatever it says. You want:

- ✅ baileys-voip 0.1.2 loaded
- ✅ node-datachannel 0.33.7
- ✅ mpg123-decoder
- ✅ Call manager attached to the live socket
- Assistant OFF, allowlist 0 — correct, nothing is armed yet

ffmpeg missing is fine. If **node-datachannel** is ❌, calls cannot connect on
that host at all. Stop here and tell me; the fix is a different host, not a rebuild.

### 3. `.addkey <your Groq key>` — in your PRIVATE chat only
Free key from console.groq.com. Send it in the chat with yourself, never a group
(the bot refuses groups and deletes the message).

Pass looks like: your key message **disappears**, and the bot answers
`🔑 Key saved ••••xxxx`. The full key is never shown, logged, or put in the database.

Want to prove voicemail first? Skip this step, do the call, then add the key and
call again. That is actually the better test — two results instead of one.

### 4. `.callallow 2547XXXXXXXX`
Your **second** number, full country code, no leading 0. A local `07…` is refused
on purpose: it could never match the number WhatsApp shows for a caller.

### 5. `.callassistant on`
It prints the mode and exactly who will be answered.

### 6. Call the bot from the second phone
Voice first, then a video call to see the ALMEER logo. Talk like a real caller: say your name and a message,
pause, let it answer. Try one Swahili sentence too — it should answer in Swahili.

## Pass / fail

| What you see | Verdict |
|---|---|
| Greeting plays, it hears you, answers, you get the transcript DM | ✅ Everything works, UDP is open. Screenshot the transcript. |
| Greeting plays, then it never reacts to your voice; DM says **0 audio frames** | ⚠️ One-way or blocked UDP. Screenshot `.calldiag`. |
| Call answers but you hear **nothing at all**; DM says media never connected | ❌ Host blocks UDP. Same build on a UDP-open host is the real test. |
| It keeps ringing and never answers | Check `.calldiag`: assistant on? number on the list? Events will say `left-ringing-…` and why. |
| A number NOT on the list gets answered | 🚨 Tell me immediately and `.callassistant off`. This is the one bug that matters most. |

Also test the safety side once: call from a number that is **not** allowed. It must
ring on your phone completely normally — never answered, never rejected.

## Commands

- `.calldiag` — can this host do calls, key, audience, blocklist, known contacts, today's quota, last call
- `.addkey <key>` / `.addkey status` / `.addkey remove` — private chat only
- `.callallow 2547XXXXXXXX` / `.callallow list` / `.callallow remove 2547XXXXXXXX`
- `.callblock 2547XXXXXXXX` / `.callblock list` / `.callblock remove 2547XXXXXXXX`
- `.callassistant on` / `off` / `status` / `audience everyone|contacts|allowlist` / `delay <0-30>` / `minutes <1-15>`

## Honest limits (v1)

- 1:1 voice and video calls (logo, no camera), one at a time. Group calls and a
  second call while one is running are left ringing on your phone.
- Only the audience you chose (allowlist by default; contacts or everyone
  from 1.0.21). A hidden LID caller is answered only in everyone mode, and
  the DM says the number was hidden; LID digits are never guessed into a
  phone number, and a hidden number cannot be blocklisted.
- AI calls: up to 20 turns / about 3 minutes by default (`.callassistant minutes <1-15>`). Voicemail: up to 60 seconds.
- The AI voice is Google TTS — clear, not human. It says it is ALMEER's assistant
  and never pretends to be you.
- The AI needs Groq (hearing + thinking) and Google TTS (voice) reachable from
  the host. If either fails mid-call, the caller gets the voicemail instead and
  your DM says why.
- The saved key lives in `data/private/` on the host. If the panel wipes files on
  redeploy, send `.addkey` again — or set `GROQ_API_KEY` in the host environment,
  which survives and always wins.
- Call audio quality and answer speed depend on the host. A slow free panel may
  sound choppy even when everything is correct.
