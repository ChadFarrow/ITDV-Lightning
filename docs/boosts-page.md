# The /boosts page and the Helipad store

Read before you edit `app/boosts/page.tsx`, `components/StreamsTab.tsx`, `lib/boostr-note.ts`, `lib/boost-dedupe.ts`, `lib/itdv-feeds.ts`, `lib/helipad-storage.ts`, `lib/stream-records.ts`, or the routes `app/api/helipad-webhook/`, `app/api/helipad-boosts/` and `app/api/streams/`.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### /boosts sources (`app/boosts/page.tsx`)
The page (Doerfel-Pad) merges three sources. They are read in the browser.

- **The site's own boost notes** (`NEXT_PUBLIC_SITE_NOSTR_NPUB`, the 200 newest): album boosts from this app.
- **Boostr Bot notes** (since 2026-11-24). Boostr_Bot (`adab4ccd…0649`, Chad's BoostBox Nostr bot) is a 1%
  split (`boostr@getalby.com`) in the Into The Doerfel-Verse podcast feed and posts each boostagram it
  receives as a kind 1. The page reads only notes with `["i","podcast:guid:41aace28-8679-5ef1-9958-75cf76c2b5f0"]`
  (Chad: the bot is in no other ITDV feed), all of them, paged with `until`
  (`BoostToNostrService.fetchAllUserBoosts`). The live subscription takes all of the bot's notes, and
  `parseBoostrNote` drops the other shows. `lib/boostr-note.ts` reads the text; its layout is boostbox's
  `->note-content` (ChadFarrow/boostbox `src/boostbox/boostagram.clj`), so change the two together. The
  split is only on the livestream item and Ep 74 and later (2026-09-16 on), so older episodes' boosts never
  reach the bot.
- **Helipad records** (`/api/helipad-webhook` into Postgres; boosts read by `/api/helipad-boosts`, streams by
  `/api/streams`). Two senders, told apart by their token (Bearer prefix optional):
  - TJ's Helipad (`HELIPAD_AUTH_TOKEN`, source `tj-helipad`): every payment TJ's node receives, albums
    included. TJ entered the URL in his Helipad. Helipad sends only new records; old ones come back only
    from a Helipad CSV export.
  - Helipad-to-Nostr-BoostBot (`BOOSTBOT_WEBHOOK_TOKEN`, source `boostbot`): the streams and auto boosts of
    Chad's Helipad (the ChadF split), forwarded unchanged by its `forwardUrl`/`forwardToken` settings.

  An unset token matches nothing, so with neither set every POST gets 401. Only records for an ITDV feed are
  stored (`lib/itdv-feeds.ts`: the podcast GUID or an album `feedGuid` from `public/static-albums.json`, as
  the boostagram's `guid` or `remote_feed_guid`, else the exact title); any other show answers 200
  `stored:false`, so the sender does not retry. The route writes one log line per request
  (`helipad-webhook source=… action=… result=…`) and never the body: it carries listener names and messages.
  A store failure also logs its reason (`helipad-store <op> failed: …`, through `describeError`: the WebSocket
  path fails with an ErrorEvent, not an Error). Both use `lib/server-log.ts`, because production strips
  `console.*` (see "To check production without posting").
  A store failure answers 503 on all three routes, so the page can tell "no rows" from "store down".

  **The store** is a Neon project in Chad's own Neon account, since 2026-11-29. `POSTGRES_URL` is set by
  hand in Vercel for **Production only** (Sensitive), as the pooled string (`@vercel/postgres` refuses an
  address without `-pooler.`). No Vercel integration manages it. A preview build and `vercel env pull` get no
  `POSTGRES_URL`, so on a preview the three store routes answer 503; that is on purpose. The first store
  request makes the tables (`ensureSchema`). The old database (2025-09 to 2026-11) is lost: from 2026-11-24 at
  the latest Neon refused its password, and its Neon project was in no account that Chad has. Its rows are
  gone; TJ's older boosts come back only from a Helipad CSV export. To replace the value again, Chad runs
  `node ~/Vibe/agent-dispatcher/handoffs/itdv-set-postgres-url.mjs` on the Mac mini (hidden input; it tests
  the string, sets the variable, redeploys and checks `/api/streams`).

**The Streams tab** (since 2026-11-24, `components/StreamsTab.tsx`) shows one row per listener and episode,
built from Helipad action 1 (stream) and 4 (auto) records; every other action goes to the boost list. One
listener payment arrives as several records: one per split on TJ's node, one on Chad's node, and one per
sent split when Chad is the listener. They arrive up to about 90 s apart (BoostBot measured 86 s, and a
minute bucket once split one boost in two). So `lib/stream-records.ts` gives each record a payment key. A
record joins the oldest payment with the same identity (feed, item, listener, app, `value_msat_total`) that
has a record within 120 s, unless that payment already has a record from the same source and recipient
(`custom_key:custom_value`, or the sent split's destination) or a record with another playback `ts` (when
both carry one; 0 counts as missing); then it starts a new payment. The oldest, not the nearest: a split
that arrives ~90 s late would otherwise join the next minute's payment and count one too many. `ts` is
not in the identity because a Lightning-address record has none: Helipad stores that payment's
`x-rss-payment` JSON as `tlv`, which names the feed `feed_guid` and the item `item_guid` (helipad
`src/metadata.rs`), while the keysend splits of the same payment carry `guid`, `episode_guid` and `ts`. `lib/helipad-storage.ts` inserts in one transaction under `pg_advisory_xact_lock(hashtext(identity))`,
so splits that arrive together share one key, and the summary counts each payment once
(`DISTINCT ON (payment_key)`). A resent record is matched by source, Helipad index, and sent or received:
Helipad numbers its sent and received records in two tables. Stream and auto rows keep no raw `tlv`. Rows
stored before 2026-11-24 have no `kind`: those with action 2 or 5 count as boosts, and old stream (1) and
auto (4) rows show nowhere (no payment key, and a stream is never a boost card). The open tab is kept in localStorage
`boosts_tab_v1`.

A Helipad record that is the same boost as a Boostr card is hidden (Chad: "check for duplicates and hide
them"): same total sats, same message, at most 600 s apart, and not a stream (`sameBoost` in
`lib/boost-dedupe.ts`). Helipad's `action` is a number: 1 stream, 2 boost, 4 auto (helipad
`dbif/src/boosts.rs`); `isHelipadStream` is the one copy (it read 2 as a stream until 2026-11-24). Helipad
cards group by payment key, so the splits of one boost show as one card. A Boostr card's "Listen" link is the bot's app link only: the note's
`r` tag is a link the payer chose, so it is never rendered. The localStorage cache is `boosts_cache_v3` (v3: stream cards left the list); bump it again when the card fields change.
`npx tsx scripts/check-boostr-notes.ts` covers the reader, the dedupe and the backfill paging.
