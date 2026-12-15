# Wallet secrets at rest

Read before you touch `lib/wallet-secret-store.ts`, `lib/bitcoin-connect-loader.ts`, `lib/http-url.ts`,
`lib/nwc-service.ts` (`connect`, `disconnect`, `getNWCService`), `hooks/useNWC.ts`,
`contexts/BitcoinConnectContext.tsx`, `components/BitcoinConnect.tsx`, `scripts/check-wallet-store.ts`,
or any code that stores a wallet secret or loads `@getalby/bitcoin-connect`.

## What is stored, and where (since 2026-12-15)

| Secret | Before | Now |
|---|---|---|
| Bitcoin Connect connector config (`nwcUrl`, a spending credential; an LNbits config holds an admin key) | plain `localStorage['bc:config']`, written by the library | IndexedDB `itdv-wallet` / `secrets`, key `bc-config`, AES-GCM |
| The app's NWC string (`NWCService`, `useNWC`) | plain `localStorage['nwc_connection_string']` | the same store, key `nwc` |

Each value is `{ iv, ct }`: AES-GCM 256 with a fresh 12-byte IV, under one non-extractable `CryptoKey`
(key `wrap` in the same store). The pattern is boostmebitch's `lib/nostr/local-key-store.ts`.

Why: security review 2026-12-15 (after Fountain's NWC leak), finding IT-1. Any script or extension that
read localStorage could copy a listener's spending credential.

**What it covers:** no spending credential sits in localStorage for a scrape (an extension, a dumped
localStorage, a script that only reads storage). Script on this origin cannot export the key.

**What it does not cover:**
- Script that runs on this origin can open the database and call `decrypt` with the key handle. The
  Content-Security-Policy is the defence against that.
- A copied browser profile: structured clone writes the raw key bytes into the IndexedDB record, so the
  profile holds the key and the ciphertext together.
- Every NWC connection still has the limits the user set in the wallet. The connect dialog says so (below).

## Bitcoin Connect: one loader, a fixed order

The library's boot code reads `localStorage['bc:config']` and connects **at module load**, before
`init()` runs, and `init()` replaces the whole config (it merges with the defaults, not with the last
call). So `lib/bitcoin-connect-loader.ts` is the only place that loads it, in this order:

1. `readSavedWallet()` moves a plain `bc:config` and a plain `nwc_connection_string` into the store, then
   deletes each plain copy. A plain copy is deleted only after the encrypted copy reads back equal (with
   the key that is on disk). It runs once per page load, on every page (the context calls it): an old
   tab or a cached old chunk can write a plain value again, and a plain value found at load is newer, so
   it replaces the stored one. An unparsable `bc:config` is deleted (the library's boot throws on it).
2. `import('@getalby/bitcoin-connect')`: its boot finds no `bc:config`.
3. `init({ appName: 'ITDV Lightning', showBalance: false, persistConnection: false })`: the library never
   writes `bc:config` again.
4. `connect(savedConfig)`.

It saves the config on every connect (`onConnected` + `getConnectorConfig()`, which also covers the
`#nwc=` auto-connect) and clears both keys only on a disconnect (`onDisconnected`). The library's own
`onDisconnected` fires only on a connected-to-disconnected change, so **a restore that fails (offline, a
relay down) keeps the saved config**: a bad network moment no longer forgets the wallet (the library
deleted `bc:config` then). A disconnect also drops the live `NWCService` connection
(`onWalletDisconnected`): before, the payment path kept paying with it until a reload.

Rules:
- Never `import('@getalby/bitcoin-connect')` anywhere else, and never call its `init()` elsewhere. An
  import without the loader's `init` writes the plain key again. `scripts/check-wallet-store.ts` pins it.
- Never write a wallet secret to localStorage, sessionStorage or a window global. `window.__nwcService`
  (removed) handed the live connection, secret included, to every script on the page; the context reads
  `isNwcServiceConnected()` instead.
- No IndexedDB or WebCrypto (some private modes): a value stays in memory for the page load
  (`isEphemeral`), and an old plain copy stays where it was, so the user stays connected. Nothing new is
  ever written in plain text.

## The context and the payment path

`contexts/BitcoinConnectContext.tsx` reads only the connector type (`currentConnectorType()`), never the
config. A stored NWC string alone no longer counts as "connected": after a Bitcoin Connect disconnect the
old plain `nwc_connection_string` stayed and showed a wallet that could not pay.

`components/BitcoinConnect.tsx` (`handlePayment`) picks NWC or WebLN from `bc.getConnectorConfig()`, or
the saved config while the library still restores it (`currentConnectorConfig()`), then falls back to the
`nwc` key. The routing is the same as before; only the source of the config changed.

The loader dispatches `bc:connected` and `bc:disconnected` on `window`. The context and the wallet button
listened for these names before, but the library never sent them, so a new connection showed only after
the next poll (up to 60 s) or a focus change.

## The connect dialog hint (review item 7)

While the Bitcoin Connect dialog is open, `BitcoinConnectWallet` shows one line above it (a portal to
`document.body`, `z-index` 21001; the dialog is 21000): set a small budget in the wallet, and revoke the
connection there. The home page renders the wallet button twice (phone and desktop header, one hidden),
so only the visible one shows the hint (`offsetParent`).

## Feed links (review IT-2)

`lib/http-url.ts` `httpUrlOrUndefined`: http and https only, with `new URL().protocol`, after the
textContent fallback. `lib/rss-parser.ts` applies it to `podcast:funding`, which the album page renders
as a link (React 18 does not block `javascript:` in `href`). The value is kept as written, so the cache
files do not change. The promo tracks' `website` link (`components/NowPlayingScreen.tsx`) is a constant
in `app/page.tsx`, not feed data. Boost note links were already http(s) only (`lib/boost-note.ts`,
`lib/boostr-note.ts`). Pin: the funding case in `scripts/check-feed-fetch.ts`.

## Reverting

The migration is one-way. A revert of this code finds no `bc:config` for a migrated listener, so that
listener must connect again. Fix forward instead.

## Tests

- `npx tsx scripts/check-wallet-store.ts` (checks.sh runs it): the store with an in-memory backend, the
  migration, `parseConnectorConfig`, `httpUrlOrUndefined`, and the source pins.
- The browser test (rule 10), against `npm run build && npm start`, headless Chrome with `--mute-audio`:
  seed a plain `bc:config` with a throwaway NWC string (a fresh random key, a relay that answers), load
  the page, and check that `localStorage` no longer holds it, that IndexedDB `itdv-wallet` holds `{iv,
  ct}` that is not the string, that the wallet shows connected, and that it is still connected after a
  reload. Then disconnect in the dialog and check that both keys are gone. Never use a real wallet's
  string, and make no payment.
