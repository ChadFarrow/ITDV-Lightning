# Claude Code Instructions

## Project Overview
ITDV-Site is a Next.js web application that serves as a platform for showcasing music content from various artists, with a focus on The Doerfels and related artists.

## Key Technologies
- Next.js
- TypeScript
- Tailwind CSS
- Service Workers for PWA functionality
- RSS Feed parsing
- CDN integration (Bunny.net)
- BoostBox integration (tardbox.com) for boost metadata logging

## Important Directories
- `/app` - Next.js pages and routes
- `/components` - Reusable React components
- `/contexts` - React context providers (`AudioContext`, `VideoContext`, `LightningContext`, `BitcoinConnectContext`)
- `/hooks` - Shared hooks (`useBoostToNostr`, etc.)
- `/lib` - Core utilities and services
- `/public` - Static assets, including the three album cache JSONs
- `/data` - Feed config (`feeds.json`), pinned albums, pre-optimized images
- `/scripts` - Utility scripts for deployment and maintenance
- `/docs` - The architecture notes, one doc per area (the table under "Architecture Notes" names the doc for each file)
- `middleware.ts` - Fail-closed auth gate for `/api/admin/*`

## Code Style Guidelines
1. Use TypeScript for type safety
2. Follow Next.js best practices for routing and data fetching
3. Use Tailwind CSS for styling
4. Implement proper error handling and loading states
5. Optimize for mobile-first design
6. Ensure PWA compatibility

## Common Tasks
1. Adding new artist content
2. Managing RSS feeds
3. Optimizing image and audio delivery
4. Maintaining service worker functionality
5. Managing CDN integration
6. BoostBox integration (boost/stream metadata posted to tardbox.com via `lib/boostbox-service.ts`)

## Architecture Notes

The architecture notes are in `docs/`, one doc per area. They hold the reasons behind the code: what broke once, what a change must keep, and which values a payer, a reader or another app depends on. **Read the doc of an area before you edit a file in it.** Write a new architecture note in the area doc, not in this file, and add a row here when a file has no doc.

### Read before you edit

| Doc | Read before touching |
|---|---|
| [`docs/album-data.md`](docs/album-data.md) | `public/static-albums.json`, `public/albums-static-cached.json` and `public/album-index.json` (one set: never edit one alone; rebuild the index with `node scripts/build-album-index.js`), `data/feeds.json` (`trackFilter`, `isPrivate`, `originalReleaseYear`), the readers `app/album/[id]/page.tsx` and `app/api/albums-static-cached/route.ts`, `lib/album-index.ts` (`createSlug`, `buildAlbumIndex`; keep `scripts/build-album-index.js` in lockstep), `lib/album-date.ts` (`extractAlbumDate`, `getDisplayYear`, `resolveOriginalRelease`; no lookbehind or other post-ES5 regex), `scripts/feed-overrides.ts` (`loadOriginalReleaseOverrides`), every cache writer (`scripts/regenerate-static-cache-direct.ts`, `scripts/reparse-affected.ts`, `scripts/reparse-them.ts`, `scripts/backfill-album-dates.ts`, `scripts/refresh-payees.ts` with `lib/payee-refresh.ts` and `.github/workflows/refresh-payees.yml` (the nightly job that commits new payees to `main`), `app/api/admin/manage-feeds/route.ts` (add and reparse: `feedIdOf`, `putAlbumInFiles`), the live-parse fallback in `app/api/album/[id]/route.ts`), the `trackFilter` in `lib/rss-parser.ts`, and any code that shows an album year. Never fix a year in `public/static-albums.json` (use `originalReleaseYear`); never write `new Date(album.releaseDate).getFullYear()` inline; never add a title-string heuristic to the parser |
| [`docs/csp.md`](docs/csp.md) | `lib/csp.ts` (the page Content-Security-Policy), the page part of `middleware.ts` (the nonce, the matcher; the `/api/admin` guard stays first), the nonce in `app/layout.tsx` (its `headers()` call makes every page render per request: never force a page static), any new inline script, third-party script, font, iframe or connection host, `scripts/check-csp.ts`, `scripts/e2e-csp.mjs`. Never add `'unsafe-inline'`, `'unsafe-eval'`, a host or a scheme to `script-src`; never add a Report-Only header beside it |
| [`docs/admin.md`](docs/admin.md) | `middleware.ts`, `lib/admin-auth.ts` (Web Crypto, not `node:crypto`; the length-tolerant constant-time compare), `lib/github.ts` (`commitFiles`), every route under `app/api/admin/`, and any new admin route or admin handler that writes `data/*.json` or `public/*.json`. Never add a public route under `/api/admin`; on Vercel never write with a raw `fs.writeFileSync` (use the `IS_VERCEL` + `commitFiles` pattern) |
| [`docs/media-proxies.md`](docs/media-proxies.md) | `app/api/proxy-image/route.ts`, `app/api/proxy-audio/route.ts`, `app/api/proxy-video/route.ts`, `app/api/og-image/route.ts` (always re-encodes to PNG), `lib/proxy-guard.ts` (`validateProxyTarget`, `fetchProxyTarget`, `MEDIA_LIMITS`, `capStream`, `isAllowedMediaType`, `hardeningHeadersFor`), `lib/hls-rewrite.ts`, the address list in `lib/safe-fetch.ts` (shared with the feed parser), `scripts/check-media-proxy.ts`, `scripts/check-hls-rewrite.ts`, `scripts/security-smoke.sh`, and any route that fetches a URL from a caller and serves it from this origin. Never call a plain `fetch` in a proxy route; never add an address rule to `lib/proxy-guard.ts` (take it from the recipe); never put a guard message in a response. Every proxy route checks `isAllowedMediaType` on the final response and sends `nosniff` |
| [`docs/feed-fetch.md`](docs/feed-fetch.md) | `lib/feed-fetch.ts` (`fetchUntrustedText`, `fetchUntrustedJson`), `lib/rss-parser.ts` (`parseAlbumFeed`, `parsePublisherFeedInfo`, `parsePublisherFeed`, `fetchFeedXml`, `firstChildElement`; server only, so a client file only uses `import type` from it), `lib/safe-fetch.ts` and `lib/capped-body.ts` (byte-identical to the PC20-Nostr recipe: never edit them here), `lib/podcast-index.ts`, `data/rss-cache/`, `scripts/check-feed-fetch.ts`, and any new fetch of a URL that a caller or a feed names. Do not restore `/api/podcastindex` or `/api/fetch-rss` |
| [`docs/user-agent.md`](docs/user-agent.md) | `lib/user-agent.js` (CommonJS; keep it out of client code), `scripts/check-user-agent.ts`, the WebSocket `headers` in `lib/relay-publish.ts`, and any new request that server code or a script sends to another host. Never write another `'User-Agent'` literal; never imitate a browser |
| [`docs/next-version.md`](docs/next-version.md) | `package.json`: the `next` pin (15.5.28), `overrides.next.postcss`, and any Next upgrade. Move past 15.5.28 only to a version on which `scripts/security-smoke.sh` passes against `next start` |
| [`docs/secrets.md`](docs/secrets.md) | Any new `NEXT_PUBLIC_` variable (its value goes into the client bundle: never a secret), `SITE_NOSTR_NSEC`, `lib/boostbox-service.ts` (`postToBoostBox`), `app/api/boostbox/route.ts`, `lib/boostbox-guard.ts`, `BOOSTBOX_API_KEY`, `BOOSTBOX_URL`, `scripts/check-boost-messages.ts` (it pins the route). The route keeps its limits (no cross-origin `Origin`, a body of at most 32 KB, a rate limit) and follows no redirect from tardbox (`redirect: 'error'`). Browser code never reads `NEXT_PUBLIC_BOOSTBOX_API_KEY` |
| [`docs/boost-notes.md`](docs/boost-notes.md) | `lib/outbound-guard.ts` (only the live site posts notes and BoostBox records; a test names targets on its own machine and sends a marked test note), any new code that posts outside this app, `app/api/nostr/publish/route.ts` (`cleanString`, `cleanLine`; it awaits `publishToRelays`), `hooks/useBoostToNostr.ts`, `lib/relay-publish.ts` (not nostr-tools' relay code; it removes its handlers before it closes a socket), `lib/boost-to-nostr-service.ts` (`signBoost`), `lib/boost-note.ts` (`parseBoostNote`, `noteTitle`), `senderNameOf` and `appNameOf` in `lib/boostagram.ts`, `parseBoostFromEvent` in `app/boosts/page.tsx`, `triggerAutoBoost` in `contexts/AudioContext.tsx`, `lib/server-log.ts`, `next.config.js` (`compiler.removeConsole`, and the `Boost notes:` line of the build log: read it after a deploy that touches the guard), `scripts/check-relay-publish.mjs`, and any server line that must reach the logs (production deletes every `console.*` call: use `serverLog` or `serverError`). Never publish a note from the browser, or in the background on the server; change the note writer and its reader in the same commit; a new field that the note reads goes into the route too |
| [`docs/boost-payments.md`](docs/boost-payments.md) | `lib/payment-recipients.ts` (who every boost pays: `recipientsFor`, `albumRecipientsFor`; each place that starts a queue sets `recipients`; `whyNobodyIsPaid`), `lib/site-fee.ts` (the 2 sats of the site: one address, after a boost that paid somebody, never a row of it), `lib/boostagram.ts` (read its header first; `customRecordOf`, `toHexTlvRecords`, `buildLnurlComment`), `components/BitcoinConnect.tsx` (the manual boost), `utils/payment-utils.ts` (the auto boost), `lib/lnurl-service.ts` and `lib/lnurl-invoice.ts` (the comment, the invoice amount, the time limit), `payInvoice`, `payKeysend` and `afterPaymentError` in `lib/nwc-service.ts` (a payment that the wallet does not answer), `lib/boost-problems.ts` (what the listener reads about a row with no confirmed payment), `lib/boost-runs.ts` (the boost that has no result yet: no second Send for it), `scripts/e2e-boost-runs.mjs`, and any new boostagram field. WebLN `keysend` takes text and NWC `pay_keysend` takes hex; keep `remote_feed_guid` and `remote_item_guid`; never hand a wallet an LNURL invoice that `fetchInvoice` did not check; never say "not paid" about a boost with no result |
| [`docs/boosts-page.md`](docs/boosts-page.md) | `app/boosts/page.tsx`, `components/StreamsTab.tsx`, `lib/boostr-note.ts` (`parseBoostrNote`; change it together with boostbox's `->note-content`), `lib/boost-dedupe.ts` (`sameBoost`, `isHelipadStream`), `lib/itdv-feeds.ts`, `lib/helipad-storage.ts`, `lib/stream-records.ts`, `app/api/helipad-webhook/route.ts`, `app/api/helipad-boosts/route.ts`, `app/api/streams/route.ts`, `POSTGRES_URL`, `HELIPAD_AUTH_TOKEN`, `BOOSTBOT_WEBHOOK_TOKEN`, the localStorage keys `boosts_cache_v3` and `boosts_tab_v1`, `scripts/check-boostr-notes.ts`, `scripts/check-streams.ts`. Never render a Boostr note's `r` tag; never log a webhook body |
| [`docs/wallet-storage.md`](docs/wallet-storage.md) | `lib/wallet-secret-store.ts` (the encrypted store and the migration out of localStorage), `lib/bitcoin-connect-loader.ts` (the only place that imports `@getalby/bitcoin-connect`; `persistConnection: false`), `lib/http-url.ts` (http(s) only for feed links; the parser, the album page's funding links and the admin discover links use it), `lib/nwc-service.ts` (`connect`, `disconnect`, `getNWCService`), `hooks/useNWC.ts`, `contexts/BitcoinConnectContext.tsx`, the wallet parts of `components/BitcoinConnect.tsx`, `scripts/check-wallet-store.ts`, and any code that stores a wallet secret. Never write an NWC string or a connector config to localStorage, sessionStorage or a window global; never import Bitcoin Connect outside the loader; a `#?nwc=` link must never replace a saved wallet (`autoConnect`). The migration is one-way: fix forward |
| [`docs/react-hooks.md`](docs/react-hooks.md) | Every file in `contexts/`, `hooks/` and `lib/hooks/`, any `useEffect`, `useCallback` or `useMemo` dependency list (in `utils/` too), `.eslintrc.json` (`react-hooks/exhaustive-deps` is an error, and so is `logger.component()` inside a function: it made every page with a video render without end), `components/CDNImage.tsx` (timer handles are refs), `loadAlbumsData` and the bootstrap effect in `app/page.tsx`, `app/publisher/[name]/PublisherDetailClient.tsx`, `boostsRef` in `app/boosts/page.tsx`. A function in the `AudioContext` value is a `useCallback` that reads only refs and setState; never add a blanket disable; declare a callback above every dependency array that names it |
| [`docs/accessibility.md`](docs/accessibility.md) | `components/Dialog.tsx` (every pop-up; Escape runs the function of the close button; never `<dialog showModal()>` or `aria-modal`), `components/RangeSlider.tsx` (every seek and volume slider), `components/BoostWindow.tsx` (the frame of every boost window: above the player bar, clear of the keyboard), `components/Toast.tsx` and `.toasts` in `app/globals.css` (over no control; the live regions are always there), `components/Announcer.tsx` and `lib/announce.ts` (the one live region of the player), the `viewport` in `app/layout.tsx` (no `maximumScale`), `scripts/e2e-keyboard.mjs`, and any new pop-up, slider, clickable row, text over the background picture or endless animation. A clickable row has a real `<button>` with the title in its name |
| [`docs/player.md`](docs/player.md) | `contexts/VideoContext.tsx`, `components/VideoPlayer.tsx` (`externalIsPlaying`), `components/GlobalNowPlayingBar.tsx`, the global shuffle in `app/page.tsx`, and chapter tracks (`videoUrl` + `startTime` + `endTime`) |
| [`docs/known-issues.md`](docs/known-issues.md) | Read before you report a finding as new: the old site Nostr key, `/api/albums` (`app/api/albums/route.ts`), `lib/db.ts`, `/api/admin/ensure-feed`, the per-instance rate limits, the broad `connect-src` of the Content-Security-Policy, the broken Lightning Node Connect connector, `data/optimized-images`, the stub routes under `app/api/admin/feeds/`, `components/AdminPanel.tsx`, and the boost gaps of 2026-11-16 (`payKeysend` in `lib/nwc-service.ts`, `deduplicateBoosts` in `lib/boost-dedupe.ts`). Never restore `add-to-hardcoded`, `clear-feeds` or `migrate-feeds`; never wire a new caller to `/api/albums` |

## Task Master AI Instructions
**Import Task Master's development workflow commands and guidelines, treat as if import is in the main CLAUDE.md file.**
@./.taskmaster/CLAUDE.md

## Local development & verification

There is no test framework in this repo. Verification is: typecheck, build, the security smoke
script, and driving the running app. Assertions baked into the maintenance scripts stand in for unit
tests (`scripts/backfill-album-dates.ts`, `scripts/reparse-affected.ts`). `bash checks.sh` runs every
offline one at once (see "Review gate"). `tsx` is a devDependency since 2026-11-28, so `npx tsx` uses the
locked copy; before that, every `npx tsx` on a fresh machine downloaded whatever tsx was newest.

```bash
npm install                                   # node_modules is not always present
bash checks.sh                                # the review gate's checks: about 40 s, offline
ADMIN_PASSWORD=<anything> npm run dev         # without it every admin route 401s (fails closed)
npx tsc --noEmit                              # fastest correctness check
npm run build                                 # also runs lint; the only full type gate
npx next lint                                 # should report zero warnings — keep it there
ADMIN_PASSWORD=<same> ./scripts/security-smoke.sh   # 61 checks, needs dev (or next start) running
npx tsx scripts/backfill-album-dates.ts       # asserts the date extractor still agrees
npx tsx scripts/check-boost-messages.ts       # nothing posted outside the live site, who a boost pays, boost records, LNURL comment, invoice amount and time limit, unanswered NWC payment, the memory of a running boost, note text, publish route
npx tsx scripts/check-boostr-notes.ts         # /boosts: Boostr Bot note reader, card dedupe
npx tsx scripts/check-streams.ts              # Streams tab: record kind, ITDV filter, payment keys
npx tsx scripts/check-feed-fetch.ts           # feed fetch: private-address guard, time/size limits, channel scoping, payees of old and new Wavlake feeds
npx tsx scripts/check-payee-refresh.ts        # the nightly job and the reparse of the admin page: new payees are taken over, a bad feed never replaces good ones
npx tsx scripts/check-media-proxy.ts          # media proxies: address guard, redirects, time/size limits, media type, HLS chain
npx tsx scripts/check-hls-rewrite.ts          # HLS playlist rewrite: every link form, keys, CRLF, exact query round trip
npx tsx scripts/check-csp.ts                  # page CSP: the policy, the nonce, the middleware matcher and order, the layout nonce
npx tsx scripts/check-user-agent.ts           # the one User-Agent: form, version, link; no other UA literal
npx tsx scripts/check-feed-validator.ts       # /feed-validator tag list: no repeat, only podcast-namespace tags, parents
npx tsx scripts/check-wallet-store.ts         # wallet secrets: encrypted store, migration out of localStorage, http(s) links, source pins
node --experimental-strip-types scripts/check-relay-publish.mjs   # relay publish: OKs, timeouts, the upgrade's User-Agent
node scripts/e2e-media-proxy.mjs <base-url>   # browser: proxied art, the big GIF, two tracks, 3 Cloudflare videos play, no CSP violation (needs internet)
node scripts/e2e-csp.mjs <base-url>           # browser: CSP header, a blocked control, every page, the wallet dialog, a fake NWC boost over wss: (docs/csp.md)
node scripts/e2e-video-back.mjs <base-url>    # browser: the ways out of a page with an open video (link, browser Back, close), and what the listener hears (docs/player.md; needs internet)
node scripts/e2e-keyboard.mjs <base-url>      # browser: a visit with keys only, names and roles, contrast, zoom, the live regions, boost windows on low screens and with a keyboard open; no internet, no real wallet (docs/accessibility.md)
node scripts/e2e-boost-runs.mjs <base-url>    # browser: a boost window closed, reloaded or left while a fake wallet pays, or open while the song changes; payee, sats and records of each payment (docs/boost-payments.md)
STREAMS_TEST_DB=1 npx tsx scripts/check-streams-store.ts   # Helipad store, on a LOCAL database
STREAMS_TEST_DB=1 npx tsx scripts/check-webhook.ts         # webhook tokens, filter, 503s, log lines (local DB)
node scripts/e2e-boosts-streams.mjs <base-url> # browser test of both tabs (local DB + dev; see its header)
```

The store checks, the webhook check and the browser test delete rows, so they need the local database in
`scripts/local-db.md` (Homebrew Postgres plus `scripts/local-neon-ws-proxy.mjs`, which stands in for Neon's
WebSocket and HTTP proxy). They refuse any host but `localhost`. Never point a test at Vercel's
`POSTGRES_URL`: it is the live store. `@vercel/postgres`'s `sql` always goes through
Neon's HTTP API and `db.connect()` through its WebSocket, so the relay serves both; and a dynamic `import()`
of the store in a script loads the driver's ESM copy beside the CJS one, so the local proxy setting is lost
(use static imports). For the Boosts tab in local dev, set `NEXT_PUBLIC_SITE_NOSTR_NPUB` (any npub): without
it the page stops at "Site Nostr account not configured" before the Helipad cards render.

`security-smoke.sh` takes the base URL as its first argument (default `http://localhost:3000`).
After a Next upgrade, run it against `npm run build && next start`, not only dev (see "Next is pinned").

`backfill-album-dates.ts` rewrites the `indexedAt` timestamp in `public/album-index.json` on every run.
When that is its only change, revert the file rather than commit it.

**Do not run `npm run build` while `npm run dev` is running.** The build rewrites `.next`, and the
live dev server then fails every request with `Cannot find module './vendor-chunks/*.js'` or serves
`main-app.js` as `text/html`. It looks like a code bug and is not one. Stop dev first, or accept that
you must restart it afterwards.

`tsconfig` targets **es5**, which bites in two ways that compile fine in an editor and fail the build:
iterating a `Map`/`Set` with `for..of` needs `downlevelIteration` (use `.forEach`), and post-ES5 regex
syntax such as lookbehind cannot be down-levelled at all.

## Review gate

**`checks.sh` gates every agent merge** (vibe-kit skill `review-gate`; the gate runs the copy on `main`):
Node 24, node_modules against the lockfile, `tsc --noEmit` (tsbuildinfo in a temp folder), `next lint
--max-warnings 0 --no-cache`, the same for `contexts/`, `hooks/` and `utils/` (see "Hook
dependency arrays"), the eleven offline check scripts of the list above (boost-messages, payee-refresh,
boostr-notes, streams, hls-rewrite, user-agent, feed-fetch, feed-validator, wallet-store, media-proxy with its ~30 s
timeout cases, relay-publish), the CSP pin `check-csp.ts`, `backfill-album-dates.ts` on copies in a temp folder (its extractor assertions, then the
three cache files must equal the tracked ones), `bash -n`, and a check that no step wrote into the worktree
(`next lint` writes `next-env.d.ts`; the lint step removes it again). About 40 s, warm or on a fresh
worktree. On macOS it blocks outbound traffic **and DNS** with `sandbox-exec`, and it unsets every secret,
database URL and mode switch the code reads. A check script FAILS on a SKIP line that checks.sh does not
name; the named ones are the DNS and internet cases (the user-agent link GET, the 127.0.0.1.nip.io cases,
and every video proxy case), and where the network is blocked each of them must be skipped, or a lookup
got out. So **the Mac gate does not test the video proxy route** (HLS chain, SplitKit, video limits):
only CI does, on Linux with DNS open. A new check that needs DNS or the internet must say so with a
`SKIP   <reason>` line, and that reason goes into checks.sh's list in its own PR. It leaves out `next
build`, `security-smoke.sh` and the `e2e-*.mjs` browser tests (they stay the builder's rule 10 test), and
never runs `check-streams-store.ts` or `check-webhook.ts` (they delete rows); its summary names them as
not run. An admin feed add (committed to `main` by `lib/github.ts`, with no PR) whose description yields a
date that `EXPECTED_YEARS` in `backfill-album-dates.ts` does not list fails the `dates` step ("unexpected
matches") on every PR and on `main`'s CI, until a PR verifies the year and adds it there, or sets
`originalReleaseYear` in `data/feeds.json`. `.github/workflows/checks.yml`
runs the same file on every PR (no branch filter, so PRs to `ui-batch` too) and on `main`. A new worktree
needs `npm ci`.

**A merge to `main` is a production deploy.** Vercel (project `itdv-lightning-fixed`) builds `main` and
serves https://itdv.podtards.com. No GitHub Action deploys by itself (`auto-version-pwa.yml` runs only by
hand, and then it pushes a version commit to `main`). **Vercel builds only `main` and `ui-batch`**
(`vercel.json` `git.deploymentEnabled`; Chad, 2026-12-13: Vercel only hosts, tests run here), so a PR gets
no `Vercel` check; `.github/workflows/build.yml` runs `next build` on each PR. One branch's preview: add
`"<branch>": true` on that branch only. Undo: delete the `git` block. A preview has no `POSTGRES_URL`
(Production only since 2026-11-29), so it cannot reach the live store. `lib/github.ts` commits admin edits (pinned albums, feeds)
from production straight to `main`, and each such commit deploys too. So the approver's escalate list
covers this repo's deploy config: `next.config.js` (next-pwa, `compiler.removeConsole`), `middleware.ts`,
`package.json` (engines, the Next pin, overrides), `vercel.json`, `.vercelignore`, `env.production` (tracked and public:
only `NEXT_PUBLIC_*` names and `NODE_ENV`, never a secret), `public/sw.js` and `.github/workflows/`. The
route flags `next.config.js` and `.github/workflows/` as `deploy`; the rest come through the security route
below. A `NEXT_PUBLIC_*` value bakes into the client bundle at build time.

`route.mjs` reads this block from `main` only, on top of vibe-kit's path-word defaults. Those already send
every path with a word such as `api`, `boost`, `lightning`, `lnurl`, `nwc`, `payment`, `nostr`, `auth`,
`feed`, `rss`, `fetch`, `proxy`, `webhook`, `middleware` or `env` to reviewer-security, so all of `app/api/**`
(the Helipad webhook, `/api/nostr/publish`, the proxies, admin), `app/boosts/**`, `lib/boostagram.ts`,
`lib/boost-*.ts`, `lib/lnurl-service.ts`, `lib/nwc-service.ts`, `lib/zap-receipt-service.ts`,
`lib/admin-auth.ts`, `lib/safe-fetch.ts`, `lib/feed-*.ts`, `lib/rss-*.ts`, `lib/proxy-guard.ts`,
`lib/itdv-feeds.ts`, `utils/payment-utils.ts`, `hooks/useBoostToNostr.ts`, `hooks/useNWC.ts`, the
`Lightning*` and `ClientOnlyNWC` components, `data/feeds.json`, `middleware.ts`, `next.config.js`,
`package.json`, `env.production`, the `.env.*` files and `.github/workflows/` — and every `.tsx`, `.css` and
image outside `api/` and `scripts/` to ui and ux. The block adds what those words miss (found by running the
router over `git ls-files` on 2026-11-28): the pages and components that build boosts and pay splits
(`app/page.tsx`, `AlbumDetailClient.tsx`, `NowPlayingScreen.tsx`, `AlbumCard.tsx`, `BitcoinConnect.tsx`, `Dialog.tsx`, the close path of every boost window, and `RangeSlider.tsx` with `GlobalNowPlayingBar.tsx`, whose seeks can end a song that pays an auto boost),
the providers (`AudioContext` runs the auto boost), WebLN and BoostBox, the Nostr relay publish and the
Boostr note reader, the Helipad store and the stream payment keys, the database, the admin pages and
components, the GitHub committer, the Podcast Index client, the rest of the fetch path (`capped-body`,
`hls-rewrite`, `user-agent`, podroll walking), the rate limiter and server log, the service worker, the two
album caches (each album and track carries its `value` recipients, so a change there redirects money),
`scripts/` (deploy scripts, production cache writes, the checks themselves) and the gate's own inputs.
`contexts/**` and `ServiceWorkerRegistration.tsx` are out of ui on purpose: they render no layout, so a
change there merges to `main`, not to `ui-batch`. A Podcast Index key in code is a finding: the pair lives
in env (`PODCAST_INDEX_API_KEY` / `_SECRET`, read only by `lib/podcast-index.ts`), the key starts with
`BHCP6U`, and a review shows at most its first 6 characters. The tree held no key on 2026-11-28; the old
pair is in git history only (vibe-kit `global.md`).

```review-routes
{
  "security": [
    "app/page.tsx", "app/album/[id]/AlbumDetailClient.tsx", "app/layout.tsx", "app/admin/**",
    "components/{AlbumCard,BitcoinConnect,Dialog,GlobalNowPlayingBar,NowPlayingScreen,RangeSlider,AdminPanel,AddRSSFeed,ServiceWorkerRegistration}.tsx",
    "contexts/{AudioContext,BitcoinConnectContext,LightningContext}.tsx",
    "lib/webln-service.ts", "lib/boostbox-service.ts", "lib/boostbox-guard.ts", "lib/feature-flags.ts",
    "lib/outbound-guard.ts", "lib/relay-publish.ts", "lib/boostr-note.ts", "lib/csp.ts",
    "lib/helipad-storage.ts", "lib/stream-records.ts", "lib/db.ts",
    "lib/github.ts", "lib/podcast-index.ts", "lib/rate-limiter.ts", "lib/server-log.ts", "lib/safe-storage.ts",
    "lib/capped-body.ts", "lib/hls-rewrite.ts", "lib/user-agent.js", "lib/podroll-*.ts",
    "lib/bitcoin-connect-loader.ts", "lib/wallet-secret-store.ts", "lib/http-url.ts",
    "public/static-albums.json", "public/albums-static-cached.json", "public/publishers.json",
    "public/sw.js", "public/workbox-*.js",
    "scripts/**",
    "checks.sh", "tsconfig.json", ".eslintrc.json", ".gitignore", ".vercelignore", "env.production"
  ],
  "ui": ["public/manifest.json"],
  "notUi": ["contexts/**", "components/ServiceWorkerRegistration.tsx"]
}
```

**Hot spots: a fixed bug that came back.** A diff that touches one keeps its pin, or adds one where there is none.
- A site boost note that never reaches a relay, or loses a field: no note from 2026-08-04 to 2026-10-30
  (#14, the publish was not awaited), every note lost "Sent by:" (#16), doubled quotes in old notes (#18).
  Pins: `check-boost-messages.ts`, `check-relay-publish.mjs`.
- A local test that posts to the outside: 28 fake notes on public relays (2026-12-18). Pin:
  `check-boost-messages.ts`.
- The keysend records of the manual and the auto boost drift apart (#16: two copies; hex text into WebLN).
  Pin: `check-boost-messages.ts`.
- A value block read too deep: the parser gave a channel the payees of its first item, and gave a show the
  payees of every song in it (317 rows for 21, 2026-12-19). Pin: `check-feed-fetch.ts`.
- A boost that pays the wrong list: eight copies of the recipient code, so the auto boost paid addresses by
  keysend or only the site fee, and no keysend had the payee's `customKey` (2026-12-19). Pins:
  `check-boost-messages.ts`, `check-feed-fetch.ts`.
- A boost that pays the next song: the boost window of the full player read the song that plays, so it went on with the
  player while the listener typed (until 2026-12-26). Pin: the lanes `songChange`, `lateAlbum`, `otherWindows` and
  `playing` of `e2e-boost-runs.mjs`.
- An auto boost for a song that nobody heard: each `ended` event paid, so a seek to the end with Repeat on asked for
  40 payments in a second (2026-12-26). Pins: `check-boost-messages.ts`, the lane `held` of `e2e-keyboard.mjs` (rule 10).
- Payees a year out of date: the site read a feed again only by hand (2026-12-19). The nightly job does it now; a bad
  feed must never replace good payees. Pin: `check-payee-refresh.ts`.
- An admin write that fails silently on Vercel: pinned albums for ~5 months (cdd1011). No automated pin: the
  reviewer checks the `IS_VERCEL` + `commitFiles` pattern (Architecture Notes).
- A URL from a caller or a feed that the server fetches or serves: `..%2F` file read and proxy XSS
  (d575454), the open feed fetch (#22), the proxies (#23), HLS links that broke every Cloudflare video (#24).
  Pins: `check-feed-fetch.ts`, `check-media-proxy.ts`, `check-hls-rewrite.ts`, `security-smoke.sh` (rule 10).
- A stale closure behind an `exhaustive-deps` warning (296a3f0). Pins: the rule is an error in
  `.eslintrc.json`, and lint runs with `--max-warnings 0`, also for `contexts/`, `hooks/` and `utils/`,
  which `next lint` never reads.
- The three cache files drift apart (the duplicate-album incidents). Pin: the `dates` step of checks.sh.

## Testing Guidelines
1. Test on both desktop and mobile devices
2. Verify PWA functionality
3. Check CDN integration
4. Validate RSS feed parsing
5. Test audio playback across different scenarios
6. After touching auth, the media proxies, `/api/optimized-images` or the CSP, run `scripts/security-smoke.sh`

## Performance Requirements
1. Fast initial page load
2. Optimized image loading
3. Efficient audio streaming
4. Smooth transitions between pages
5. Reliable offline functionality

## Security Considerations
1. Secure API endpoints
2. Safe CDN usage
3. Protected admin routes — enforced in `middleware.ts`, see Architecture Notes
4. Proper environment variable handling — never `NEXT_PUBLIC_` a secret
5. Regular security audits — `scripts/security-smoke.sh` covers the known regressions
6. BoostBox API key is server-only (`BOOSTBOX_API_KEY`, used by `/api/boostbox`) since 2026-12-05; it was `NEXT_PUBLIC_` before, so the old shared key is public

Any route that takes a path segment or a URL from the caller is the risky shape here, and both have
already bitten this repo: `/api/optimized-images/[filename]` served `.env.local` and `/etc/hosts` via
`..%2F` (Next hands the segment over already percent-decoded, so `path.join` alone is not a defence),
and the media proxies served attacker HTML from this origin. Validate the input and re-check the
resolved result — do not trust that a framework decoded it safely.
