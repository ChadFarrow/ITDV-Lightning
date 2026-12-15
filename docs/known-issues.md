# Known issues: understood, not yet fixed

Read before you report a finding as new, or before you work on one of the areas below.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

## Known outstanding issues

Findings from the August 2026 audit that are understood but not yet fixed. Each needs a decision or
an environment change rather than just code, so don't treat them as fresh discoveries.

- **The old site Nostr key is compromised; rotation is deferred by choice.** `NEXT_PUBLIC_SITE_NOSTR_NSEC`
  was set in Vercel, so that private key shipped in every client bundle built while the code
  referenced it, and a Nostr identity cannot be revoked. Accepted risk: it is a bot account, and the
  exposure is impersonation only — it grants no admin access and no access to Lightning funds, which
  go through NWC/Bitcoin Connect and separate keys.

  Nothing is currently leaking: since signing moved server-side the client no longer reads that
  variable, so Next stopped inlining it. Verified against production — 14 chunks across `/`,
  `/boosts` and `/album/them` contain no `nsec` literal and no `NEXT_PUBLIC_SITE_NOSTR_*` reference.
  Git history is clean too.

  The stale `NEXT_PUBLIC_SITE_NOSTR_NSEC` var was **deleted from Vercel on 2026-10-30**, so the key
  cannot be re-inlined even if future code references that name again. The same key now lives in
  server-only `SITE_NOSTR_NSEC`. Full rotation (new pair, `SITE_NOSTR_NSEC` +
  `NEXT_PUBLIC_SITE_NOSTR_NPUB`, plus a migration note from the old key announcing the new npub) is
  only needed if the identity starts mattering.
- **`/api/albums` takes ~47 seconds.** It re-parses every RSS feed on a cache miss. It works in
  production (measured: 200, 1.5MB, 46.7s) but returns 500 locally, where Postgres is not
  provisioned. It only matters as the second fallback behind `/api/albums-static-cached` — there is
  a third, reading `public/static-albums.json` directly — so the site never depends on it. Nothing
  else calls it since the dead album-page loaders were removed. Treat it, `lib/db.ts` and
  `/api/admin/ensure-feed` as a candidate for deletion; do not wire new callers to it in the meantime.
  It is public: `?refresh=1` (or `?nocache=1`) skips its 5-minute cache with no auth and no rate limit,
  so each such call costs a full re-parse of function time. While the old database refused its password
  it failed fast to the static fallback; with the new store (2026-11-29) it does the full parse again.
- **Rate limits are per-instance.** Both `/api/admin/simple-auth` and `/api/nostr/publish` count
  attempts in a module-level `Map`, so a distributed caller gets the limit *per serverless instance*.
  They raise the cost of guessing; they are not a hard stop. A durable limit needs Vercel KV or similar.
- **The Lightning Node Connect connector does not work** (found 2026-12-15, before the CSP). In the
  Bitcoin Connect dialog it asks for a pairing phrase, then fails with "LNC is not available": the
  dynamic `import("@lightninglabs/lnc-web")` in the bundle gives a module whose `default` is not a
  constructor. A fix also needs `'wasm-unsafe-eval'` in `script-src` (`docs/csp.md`).
- **The Content-Security-Policy allows any `https:` and `wss:` host for `connect-src`** (since
  2026-12-15, `docs/csp.md`). Wallets name their own relays and boosts reach any LNURL host, so a list
  would break payments. The policy stops injected script from running; it does not stop a script that
  already runs from sending data out.
- **`data/optimized-images` is ~143MB of committed GIFs**, and `.git` is ~199MB. Every clone and CI
  checkout pays for it. Moving these to Bunny would be a real win but requires rewriting history.
- **Three admin routes were deleted** as unreferenced and dangerous: `add-to-hardcoded` (wrote caller
  text into `app/page.tsx`, and already broken — it targeted a `feedUrlMappings` array that no longer
  exists), `clear-feeds` (`DELETE FROM feeds`, no caller), and `migrate-feeds` (a 503 stub). Don't
  restore them. `admin/feeds/[id]` and `admin/feeds/[id]/refresh` are also 503 stubs, still called by
  `components/AdminPanel.tsx`, so its remove/refresh buttons do nothing — either implement or remove.
- **Boost gaps left open on 2026-11-16** (the boost metadata fix, see Architecture Notes):
  - An album boost's boostagram (TLV and BoostBox) still sends track 1's item GUID, which Helipad uses
    to name the boost. Its note no longer does (2026-11-17).
  - The home page and Now Playing boosts pay node splits only, so Lightning-address splits get nothing
    from them. The album page's track boost pays both.
  - The NWC fallback loop in `BitcoinConnect.tsx` ignores `fixedAmount`, so it skips the 2-sat
    "ITDV Site Metadata" payment.
  - `lib/nwc-service.ts` `payKeysend` reads an amount of 1,000,000 or more as msats.
  - Each split's boostagram gets its own `uuid`, so a receiver cannot group the splits of one boost.
  - /boosts shows "Auto boost for" as the message of the auto-boost notes posted before 2026-11-16 (the
    parser removes the title).
  - /boosts merges site and Helipad cards with the same title, artist and message (`deduplicateBoosts`,
    `lib/boost-dedupe.ts`) and ignores the sender, so two listeners who boost one track with the same
    message (or none) show as one card. Boostr Bot cards are exempt: they are keyed by event id.
