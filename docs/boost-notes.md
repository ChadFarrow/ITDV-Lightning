# Site boost notes: `/api/nostr/publish`

Read before you edit `app/api/nostr/publish/route.ts`, `hooks/useBoostToNostr.ts`, `lib/relay-publish.ts`, `lib/boost-note.ts`, `lib/boost-to-nostr-service.ts` or `lib/server-log.ts`, or add a server log line.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### Site boost notes: `/api/nostr/publish` must wait for the relays
When `NEXT_PUBLIC_SITE_NOSTR_NPUB` is set, `hooks/useBoostToNostr.ts` posts every boost note through
`/api/nostr/publish` and has **no fallback** — if the route fails, no note is posted, and the browser
only logs "Failed to create boost note". Two faults stacked here and no site note reached a relay from
2026-08-04 to 2026-10-30, while the Helipad bot's own copy of each boost hid the gap:

- `SITE_NOSTR_NSEC` was never added on Vercel when signing moved server-side, so the route answered 503.
  It is set for Production only (Sensitive), so preview deployments cannot post as the site — on purpose.
- The route called `postBoost`, which starts the relay publish without `await`. A Vercel function stops
  once it has answered, so the note was signed, reported as a success, and never sent. The route now
  signs with `BoostToNostrService.signBoost` and awaits `publishToRelays` (`lib/relay-publish.ts`),
  which waits for each relay's `OK` (5 s) and reports success only when one accepted. Never use
  `postBoost`'s background publish on the server.

`lib/relay-publish.ts` deliberately does not use nostr-tools' relay code: since 2.25.2 its `onerror`
calls `ws.close()`, and Node's built-in WebSocket fires `error` again at once for a socket that never
connected, so one dead relay recursed into a stack overflow (reproduced on Node 22.16). It removes its
handlers before closing. Its checks: `node --experimental-strip-types scripts/check-relay-publish.mjs`.

The route rebuilds the track from the request field by field (`cleanString`/`cleanLine`), so a field
that is not on that list never reaches `createBoostContent`. When signing moved server-side on
2026-08-04 the list left out `senderName`: every site note lost its "Sent by:" line, and auto boosts lost
the "Auto Boost" sender that hides the "From:" line. Fixed on 2026-11-16. A new field that the note text
reads must be added to the route too.

**Auto boosts post no Nostr note** (Chad's decision, 2026-11-16). `triggerAutoBoost` in
`contexts/AudioContext.tsx` pays the splits and posts to BoostBox, and does not call the route. The route
also answers 403 to the request that older bundles sent (sender "Auto Boost" and a comment that starts
"Auto boost for"), because an open tab keeps its old code until it reloads. Remove that check once no old
bundle can be open.

**The note uses the shared boost note format** since 2026-11-17: `pc20-boost-notes.md` on
ChadFarrow/PC20-Nostr `main` (PR #51). `lib/boost-note.ts` writes it and reads it back:

```
⚡ Boost ⚡

<message>

<sender> boosted <N> sats to <track> by <artist> from <album> via ITDV App

<link>
```

- `<sender>` and `ITDV App` are the strings the payment carried (`senderNameOf`/`appNameOf` in
  `lib/boostagram.ts`), defaults included: an unnamed track boost says "Anonymous", an album boost
  "Super Fan". The route always signs "via ITDV App", whatever app the caller names.
- An album boost says "to <album> by <artist>" with no "from". Its metadata sets `boostsAlbum`, so the
  note leaves out the `podcast:item:guid` of track 1 that the album boost's boostagram still sends.
- Placeholders ("Unknown Artist", "Unknown Album", "Shuffle All") are not printed as names.
- Tags add `["amount", <msats>]` and `["t", "boostagram"]`. There is no `sender` tag: the site does not
  know the listener's key.

`parseBoostFromEvent` in `app/boosts/page.tsx` reads notes back for the /boosts page. A note that starts
`⚡ Boost ⚡` goes to `parseBoostNote`; any other note goes to the old reader, which must stay, because a
kind 1 cannot be edited and every old layout is still on the relays. Change the writer and the reader in
the same commit. The old writer put its own quotes around a feed title that already carried a pair
(`⚡ 25 sats • "CityBeach - "Hey, You're Up!"" by …`), so the old reader takes such a title from the first
line, up to the last quote before " by ", and passes it through `noteTitle` (fixed 2026-11-17; 11 notes). The sentence is plain text, so `parseBoostNote` splits it by rule: "via" from the end,
the last " by ", then the first " from " after it ("Porkchops Fried by HeyCitizen" is a real track). Its
limits are in its comment. The card prints the title in its own quotes, so it goes through `noteTitle`,
which also keeps the LNURL comment from doubling a feed's quotes (`""Nate's got it""`).

**To check production without posting**, POST `{"amount":0,"track":{"title":"probe"}}` to the route:
503 "Site Nostr identity is not configured" means the key is missing, 400 "Invalid amount" means it was
found. To confirm a real boost, ask the relays for its event id. Do not rely on the Vercel runtime logs
for this route: `next.config.js` sets `compiler.removeConsole` for production, so every `console.*` call is
deleted from the build and logs nothing on Vercel (found 2026-11-24). A server line that must reach the
logs uses `serverLog`/`serverError` from `lib/server-log.ts`, which write to the process streams; the
Helipad webhook and its store do.

Each ITDV boost produces **two** notes: one from the site key here, and one from Helipad-to-Nostr-BoostBot
(its own key, "📱 via ITDV App"), which posts whatever the Helipad node receives. An auto boost gets no site
note (above), and since 2026-11-16 it sends action `auto`, not `boost`. BoostBot's default send rules post
`boost` only, so by default an auto boost gets no Nostr note at all. Helipad still lists auto boosts with
the boosts (clock icon).
