# Album data: the cache files, `data/feeds.json` and the display year

Read before you edit `public/static-albums.json`, `public/albums-static-cached.json`, `public/album-index.json`, `data/feeds.json`, `lib/album-index.ts`, `lib/album-date.ts`, `scripts/build-album-index.js`, a script that writes the cache, or code that shows a year.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### Static cache files (treat as a set; never edit one alone)
Three JSON files in `public/` serve the album list and must stay consistent:
- `static-albums.json` — authoritative list. Read by `app/album/[id]/page.tsx` (SSR) and `app/api/albums-static-cached/route.ts` (homepage).
- `albums-static-cached.json` — secondary cache, written alongside `static-albums.json` by admin endpoints. Drift here is the bug source for duplicate-album incidents.
- `album-index.json` — slug → array-position lookup built from `static-albums.json`. Rebuild after any edit with `node scripts/build-album-index.js`.

Writers: `app/api/admin/manage-feeds/route.ts` (POST/PUT/DELETE), `scripts/regenerate-static-cache-direct.ts` (full rebuild from `data/feeds.json`), `scripts/reparse-affected.ts` (single- or multi-feed reparse with assertions), `scripts/backfill-album-dates.ts` (re-derives `originalRelease` from cached description text, no network), `scripts/refresh-payees.ts` (the payees only, every night: next section).

### The nightly payee refresh (`.github/workflows/refresh-payees.yml`, since 2026-12-19)
The site never reads a feed by itself: the cache has what the feed said on the day of the last reparse. On 2026-12-19
three albums paid the payees of December 2025. Now a GitHub Actions job reads every feed at 04:23 EST and commits new
payees to `main`, with no PR (Chad's choice: the feed says who gets paid, as in every other app). Each change is a commit, so
the git history says who got paid from when. `lib/payee-refresh.ts` has the rules:
- **An album keeps all its old payees when the feed is not its feed any more:** no answer, no album, another feed GUID,
  or a song that is gone.
- **One list (of a song or of the album) keeps its old payees when it is wrong:** it names nobody, or it has a new row that
  cannot be a payee: no type or address, a share that is not a whole number, a node key or an address that is none, a
  host that is not in DNS, or a name that is another Lightning address than the row's own (a typing mistake in one of the
  two). So does a song when another song in the feed has its guid and other payees. The other lists of the album are
  taken over.
- In both cases the run fails, so GitHub mails it. A problem that the last run had too fails the run on Mondays only (the
  cache of Actions holds the problems of the last run). The log is public: it names the album and the song, and never
  the row. For a feed that is right but is not the old one any more (an artist took a song out, or the feed has another
  guid), press reparse in the admin page (next section).
- **A revert alone does not hold:** the next night takes the same payees over again. To keep old payees against a feed,
  turn off "refresh payees" under Actions first, then revert.
- **More than 10 changed albums in one run: nothing is written,** and the run fails.
- **`checks.sh` must pass on the new data, or no album gets new payees.** It compares the two splits that are typed in
  `lib/payment-recipients.ts` with the songs of "Autumn Rust" and "The Satellite Spotlight". When one of these feeds names
  other payees, the run fails each night until somebody changes that file.
- It takes over payees only. New songs, titles, covers and dates still need the reparse.
- The job that runs the npm packages cannot write. The job that writes runs no package.
- The job runs `checks.sh` on the new data before the commit, because a push with the token of Actions starts no
  workflow. Vercel deploys the commit of the bot, because the repo is public (Vercel checks the commit author in private
  repos only: vercel.com/docs/git). The job waits for that deploy, and fails without it.
- It cannot see that a feed was taken over by somebody else: then the site pays the new payees, as every app does.
- GitHub turns off the schedule of a public repo after 60 days with no activity in it. Turn it on again under Actions,
  "refresh payees".

### The reparse in the admin page ("Reparse Feeds", `PUT /api/admin/manage-feeds`)
It takes over the whole album of the feed, also when a song is gone or the feed has another guid: a person pressed the
button. Only the payees have a rule (`withGoodPayees` in `lib/payee-refresh.ts`, the list rule of the nightly job):
- **A wrong list keeps the old payees of its song or album,** and the page says which one, in a box that stays until the
  next press. A wrong list of a new song has no old payees: it is taken over as it is, and the box names it.
- **When a wrong list is right after all,** correct the feed. If nobody can, delete the album in the admin page and add its
  feed again: then there is nothing to keep. A `trackFilter` or an `originalReleaseYear` goes with the old entry.
- **Find a feed with `feedIdOf`, never with the id that its address makes:** 39 of 54 album feeds have another id. Until
  2026-12-19 a reparse of one of them added a second entry to `data/feeds.json`, gave the album a new `feedId`, and
  read a concert feed without its `trackFilter`, so with the songs and payees of everybody.
- **All feeds of one press go in one write** (`putAlbumInFiles` reads the files of the press, then the disk). Until
  2026-12-19 each feed started from the disk again, so only the last one was saved.
- "Add Feeds" refuses a feed that is here already, for the same reasons.

### Per-album track filtering via `data/feeds.json`
A feed entry can include `"trackFilter": "<term>"`. The parser at `lib/rss-parser.ts` keeps tracks whose title contains that term (case-insensitive) plus any chapter tracks (`videoUrl + startTime + endTime`). Used for compilation feeds — Satellite Spotlight filtered to CityBeach, Autumn Rust filtered to The Doerfels. Configure at the data layer; do not add new title-string heuristics to the parser.

### Private feeds (`isPrivate: true`)
Feeds not indexed on Podcast Index get `"originalUrl": "PRIVATE_FEED_URL"` redacted into committed JSON. The real URL only lives in local working copies and the production env. To re-parse such a feed locally, use `scripts/reparse-them.ts` or follow the `redactInCache` pattern in `scripts/reparse-affected.ts` to keep the redacted URL in the cache files while still calling the public source URL for parsing.

### Shared album-index utilities (`lib/album-index.ts`)
`createSlug(title)` and `buildAlbumIndex(albums)` are the single source of truth for slug generation and the lookup index. Import from here rather than reimplementing inline. `scripts/build-album-index.js` keeps a parallel JS copy for plain-`node` invocation — keep both in lockstep.

### Display year comes from the description, not the pubDate (`lib/album-date.ts`)
An album's `releaseDate` is the feed's RSS pubDate — when the v4v feed went up, often years after the
music was made (`Them` has a 2026 pubDate for a 2019 record). `extractAlbumDate(description)` mines the
stated recorded/released date out of the description text and the parser stores it as `originalRelease`;
`getDisplayYear(album)` prefers it and falls back to the pubDate year. Use `getDisplayYear` at every
year-display site — do not reintroduce inline `new Date(album.releaseDate).getFullYear()`.

The extractor is context-aware on purpose: it skips sentences about births, deaths and weddings, and
strips `YYYY-YYYY` lifespans, because real descriptions contain those (`Autumn`'s "born Jan 12, 2024",
`Unsound Existence`'s "Miles Fonda 1988-2023"). Its expected output for all 9 matching albums is asserted
in `scripts/backfill-album-dates.ts`, which is the repo's stand-in for a unit test here — run it after
touching the extractor. The stored `kind` ('recorded' vs 'released') is lower-confidence than `year` and
is deliberately not displayed.

Keep this module free of lookbehind and other post-ES5 regex syntax: `tsconfig` targets es5, regex syntax
can't be down-levelled, and this module is imported by client components on the homepage.

**Correcting a wrong year** — add `"originalReleaseYear"` to the feed's entry in `data/feeds.json`, never
by editing `public/static-albums.json`, which any cache rebuild overwrites:
- `"originalReleaseYear": 1998` forces that year;
- `"originalReleaseYear": null` suppresses a bad auto-detected date and falls back to the pubDate year;
- key absent leaves the extractor in charge.

`resolveOriginalRelease(extracted, overrideYear)` applies it, and every writer that merges feed metadata
onto an album calls it: `scripts/regenerate-static-cache-direct.ts`, `scripts/backfill-album-dates.ts`,
`scripts/reparse-affected.ts`, `scripts/reparse-them.ts`, `app/api/admin/manage-feeds/route.ts` (via
`prepareAlbumFilesForAdd`), and the live-parse fallback in `app/api/album/[id]/route.ts`. These writers
replace the whole cache entry, so a writer that skips the call silently drops the curated year — add it
to any new writer. Scripts read the overrides via `loadOriginalReleaseOverrides()` in
`scripts/feed-overrides.ts`; it uses `fs`, which is why it lives there and not in the client-safe
`lib/album-date.ts`.

Singles are the coverage gap: 25 of the 50 entries are single-track and **none** state a date in the
description, so they all show the feed year. Fixing those needs the override above or another data source.
