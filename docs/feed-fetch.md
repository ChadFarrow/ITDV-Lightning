# Feed fetches: `lib/feed-fetch.ts` and the parser

Read before you edit `lib/feed-fetch.ts`, `lib/rss-parser.ts`, `lib/safe-fetch.ts`, `lib/capped-body.ts` or `lib/podcast-index.ts`, or add a fetch of a URL from a caller or a feed.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### Feed fetches go through `lib/feed-fetch.ts` (server only)
Every URL the parser fetches is untrusted: an admin types the feed URL, a podroll or remoteItem walk
follows whatever another feed names, and a public feed can name any chapters URL. Until 2026-11-24
`lib/rss-parser.ts` called a plain `fetch(feedUrl)` with no time limit, no size limit and no address
check, so a feed (or its chapters file) at `http://169.254.169.254/` or `localhost` was fetched from
the server. Now every feed read (`parseAlbumFeed`, `parsePublisherFeedInfo`, `parsePublisherFeed`)
and both chapters reads go through `fetchUntrustedText`/`fetchUntrustedJson`:

- `lib/safe-fetch.ts` refuses private, loopback, link-local, metadata and other special-use addresses
  in the spellings its header lists, on every redirect hop, and after DNS. Residual
  risk, stated in its header: DNS rebinding. Plain `http:` stays allowed, as real feeds need it.
- One `AbortSignal.timeout` (10 s) covers connection, redirects and body; `lib/capped-body.ts` stops
  reading past 8 MB for a feed and 1 MB for a chapters file.
- `RSSParser.fetchFeedXml` maps a refused address or an oversized body to a non-retryable AppError, so
  `withRetry` makes one attempt. A 4xx other than 429 is not retried either (it was before). A timeout,
  a 429 and a 5xx still retry, so a feed that hangs costs about 33 s (3 × 10 s plus 1 s and 2 s waits).
  `parseAlbumFeed` returns `null` on any failure, as before.

`safe-fetch.ts` and `capped-body.ts` are the PC20-Nostr recipe `safe-feed-fetch` (boostmebitch
`815c551f`, MIT), **byte-identical** — do not edit them here; take a fix from the recipe.
`safe-fetch.ts` imports `node:dns/promises`, so `lib/rss-parser.ts` is server only: keep client files
to `import type` from it (they are today). The old browser branch proxied through
`/api/fetch-rss`, a route that never existed in this repo; it was removed, not repointed, because the
browser never parses feeds and an XML read proxy from this origin is what `proxy-guard` refuses.

`/api/podcastindex` was deleted on 2026-11-24. It passed a caller's `endpoint` query straight into a
Podcast Index URL signed with the server key (anyone could call any PI endpoint on the key's quota),
nothing in the repo called it, and its fallback was the missing `/api/fetch-rss`. Podcast Index is now
read only by `lib/podcast-index.ts` (`podcasts/byfeedurl`, from the authenticated add-feed route).

Channel-level tags come from the channel's own children: `firstChildElement` in `lib/rss-parser.ts`.
`channel.getElementsByTagName` searches inside every `<item>` too, so a channel with no
`<podcast:value>` took its first item's split as the album split (and an item's `<podcast:guid>` could
become the feed GUID). On 2026-11-24 none of the 53 albums in `data/feeds.json` relied on that: old and
new parser gave identical album and track splits for all of them. Other channel lookups in the parser
(funding, podroll, chapters, title, image) still search deep.

`npx tsx scripts/check-feed-fetch.ts` asserts all of this: the recipe's address list and redirect
cases, the time and size limits against a real local server (a hanging server, a dripping body, a
64 MB chunked body, a lying `Content-Length`), the parser refusing loopback, `localhost`, `[::1]`,
`::ffff:127.0.0.1`, 10/8 and 169.254.169.254 with no request made and no retry, a redirect to
loopback, a private chapters URL, and the channel scoping. It uses a temporary `RSSCache` folder:
`data/rss-cache/` keeps parsed feeds for 30 minutes, so a test that writes there reads its own old
results on the next run.
