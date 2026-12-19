# 🟣 ✧ALMEER INNER CIRCLE✧ — ARIES 1.0.24

Proven live 2026-12-19: purple ring, your circle name, and WhatsApp's own
sheet saying only people in the circle can see the status.

## 1. Build your circle (once)

```
.circle add 2547XXXXXXXX
.circle add 2547XXXXXXXX 2547YYYYYYYY
.circle list
```

Kenyan `07…` numbers work too. Numbers are masked in replies, saved on
your panel, and survive restarts and updates.

## 2. Post a song

```
.circlesong faded alan walker
.circlesong faded alan walker start=0:45
```

She downloads it the same way `.play` does, puts your exact ALMEER shield
on screen with the song playing, and posts it to the circle only.
WhatsApp allows one status video of at most 90 seconds, so the clip is
89 seconds and the reply tells you exactly which part went up.
`start=0:45` starts at the chorus.

If a download ever fails: send the song file to the bot yourself, then
reply to it with `.circlepost`. That always works.

## 3. Everything else

```
.circlepost Studio tonight. New song coming.
```
Reply to a photo, video or audio with `.circlepost` (add a caption after it).

```
.circle remove 2547XXXXXXXX
.circle name ✧MY PEOPLE✧
.circle name default
.circle clear yes
.circlehelp
```

## Honest limits

- Audience is always the circle + you. Never all contacts. Empty circle
  posts nothing.
- The text status is the exact live-proven shape. Photo/video/song use the
  same audience field — first live song is the proof for media, so check
  the second phone for the purple ring.
- People must have your number saved / be able to see your status normally.
- A video longer than 90 seconds may be cut by phones; the bot warns you.
- Max 100 people (every status is encrypted per person).
