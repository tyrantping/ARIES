# 🟣 ✧ALMEER INNER CIRCLE✧ — ARIES 1.0.25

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

### When YouTube blocks the panel (1.0.25)

YouTube told the panel "Sign in to confirm you're not a bot". ARIES does
**not** use cookies or sign-in tricks. She remembers the block for 6 hours
(so she does not waste time re-hitting the wall) and tries, in order:

1. Her cache — a song she already got once comes back instantly.
2. A link you sent: direct `.mp3`/`.m4a`/`.ogg` audio, a downloadable
   Audius track, or a SoundCloud link.
3. Audius, but **only** tracks the artist marked downloadable, and only
   a strict title/artist match — never a random song.
4. Internet Archive, Creative Commons / public domain only.

The reply always names the source. Honest limit: mainstream originals
often are not in those catalogues — for Faded, Audius had covers/remixes
and none downloadable (checked live 2026-12-19); the Archive may hold a
labelled remix, and the title will say so. If nothing matching is found
she says exactly that and posts nothing.

**The always-works route:** send the song file to the bot yourself, then
reply to it with `.circlepost`. Same shield video, same purple ring, no
YouTube involved at all.

```
.circlesong https://soundcloud.com/artist/track
.circlesong https://example.com/my-song.mp3
.play miss you middle child
```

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
