# ARIES MD 1.0.18 — CALLS test guide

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

- `.calldiag` — can this host do calls, key, allowlist, last call, event list
- `.addkey <key>` / `.addkey status` / `.addkey remove` — private chat only
- `.callallow 2547XXXXXXXX` / `.callallow list` / `.callallow remove 2547XXXXXXXX`
- `.callassistant on` / `off` / `status` / `delay <0-30>`

## Honest limits (v1)

- 1:1 voice and video calls (logo, no camera), one at a time. Group calls and a
  second call while one is running are left ringing on your phone.
- Only allowlisted numbers, ever. If WhatsApp hides the caller behind a LID and
  the number cannot be resolved, the call is left ringing rather than guessed.
- AI calls: up to about 8 turns / 5 minutes. Voicemail: up to 60 seconds.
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
