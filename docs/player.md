# Player: video and shuffle

Read before you edit `contexts/VideoContext.tsx`, `components/VideoPlayer.tsx`, `components/GlobalNowPlayingBar.tsx` or the global shuffle in `app/page.tsx`.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### Video player and shuffle
- `contexts/VideoContext.tsx` owns video play state, separate from `AudioContext`. The global now-playing bar (`components/GlobalNowPlayingBar.tsx`) reads from whichever has a current item.
- `components/VideoPlayer.tsx` accepts `externalIsPlaying` to sync the DOM `<video>` element with `VideoContext.isPlaying` (so the bottom-bar play/pause actually drives the video).
- **Going back with a video open:** the `<video>` belongs to its page, so it stops when the listener leaves the page, by a link or by browser Back. `VideoContext` keeps `currentVideo`, so the home page shows the same video in its player, not playing. The song's `<audio>` belongs to `AudioContext`, and it goes on. `scripts/e2e-video-back.mjs` tests each way out at 390 and 1280 px.
- A track is "video" if it has `videoUrl`. A "chapter" track has `videoUrl + startTime + endTime` and represents a segment of a longer video.
- Global shuffle (`app/page.tsx:289-293`) skips video-only tracks (`!track.url`); hybrid audio+video tracks are shuffled and play as audio.
