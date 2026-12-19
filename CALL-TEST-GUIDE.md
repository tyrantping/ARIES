# ARIES MD 1.0.15 — CALLS test guide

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
Normal voice call, not video. Talk like a real caller: say your name and a message,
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
- `.callassistant on` / `off` / `status`

## Honest limits (v1)

- Voice calls only, one at a time. Group calls, video calls, and a second call
  while one is running are left ringing on your phone.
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
