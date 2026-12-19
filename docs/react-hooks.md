# React contexts and hook dependency arrays

Read before you edit a file in `contexts/` or `hooks/`, or a `useEffect`, `useCallback` or `useMemo` dependency list anywhere.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### Context callbacks must be memoized (`contexts/AudioContext.tsx`)
`AudioContext` publishes `currentTime` on every `timeupdate`, so its value object is rebuilt several
times a second during playback and every `useAudio()` consumer re-renders. That is fine as long as the
functions it exposes keep a stable identity — consumers pass them straight into `React.memo`'d children
(`AlbumCard` takes `onPlay`), and an unstable one silently defeats memoization across the whole grid.
When this was measured, the 49 album cards re-rendered 2254 times in six seconds; with
`playAlbum`/`playAlbumAndOpenNowPlaying` wrapped in `useCallback` (and the matching handlers in
`app/page.tsx`), the same window produces 4. Anything added to the context value needs the same
treatment. These callbacks read only refs and setState — never state — which is what makes their empty
dependency lists correct; keep it that way or they will capture stale values.

### Hook dependency arrays — the repo keeps zero `exhaustive-deps` warnings
`npm run build` runs lint and this repo currently reports **no** `react-hooks/exhaustive-deps`
warnings. Keep it that way, and fix the cause rather than adding a blanket disable — several of the
eight warnings cleared in August 2026 were reporting genuine stale-closure bugs, not style issues.
Since 2026-11-28 `.eslintrc.json` makes the rule an **error**, so a new one fails `npm run lint` and
`npm run build`, and with it the Vercel deploy.

`next lint` reads only `app`, `pages`, `components`, `lib` and `src`. It never read `contexts/`, `hooks/`
or `utils/`, and `npm run lint` and the build still do not. `checks.sh` lints those three with
`--max-warnings 0` (its `lint-ratchet` step), so CI and the review gate catch a warning there. Linted on
2026-11-28 they held 5 warnings, all fixed the same day:
- `AudioContext.tsx`: `nextTrack` and `previousTrack` did not list `getProxiedAudioUrl`. It is
  `useCallback(…, [])`, so listing it changes nothing at run time: the `ended` effect, which fires the
  auto boost, re-subscribes no more often than before.
- `BitcoinConnectContext.tsx`: `checkConnection` was a plain function, and the effect's listeners and
  timers kept the copy from the last `isLightningEnabled` change, so its reads of `isConnected` (two early
  returns and the change log) were stale. It is now `useCallback([isLightningEnabled])` and reads
  `isConnectedRef`. The effect depends on `[checkConnection]`, so it re-runs exactly when it did before.
  Do not put `isConnected` in the callback's deps: the effect would then re-run on every connect and
  disconnect, and its cleanup never removes the debug listeners (`debugEventHandler(name)` returns a new
  function on each call).
- `useNWC.ts`: the auto-connect effect is mount-only on purpose; it carries a disable with the reason.
- `useSwipeGestures.ts`: the touch handlers moved into the effect, so its dependency list is exact.

**A callback that outlives the render that created it must read state through a ref.**
`app/boosts/page.tsx` reads `boosts` inside the Nostr subscription's `onBoost`. That effect has no
dependencies deliberately — listing `boosts` would tear down and rebuild the subscription on every
incoming boost — so a direct read was pinned to the first render's empty array and the Helipad
duplicate check silently never matched. It now mirrors state into `boostsRef`, kept in sync by a
small effect. Anything scheduled with `setTimeout`, `requestIdleCallback`, or a relay subscription
needs the same treatment.

A warning here is also worth reading as a question about whether the code should exist at all. The
same class of bug in `AlbumDetailClient`'s deferred loaders turned out to be unreachable: they
populated `relatedAlbums`/`podrollAlbums`, which were read only by a `getCombinedRelatedAlbums` that
nothing called. Chasing the closure bug first, and only then checking who consumed the output, meant
fixing ~240 lines that were then deleted outright. Check the consumer before the mechanism.

**A value that a hook makes in each render is not a dependency.** `useDeviceDetection` called
`logger.component('useDeviceDetection')` in its body and listed the result in an effect that sets state.
`logger.component()` returns a new object each time, so the effect ran after every render and caused the
next one. `VideoPlayer` uses the hook, so from 2025-11-09 to 2026-12-19 a page with a video rendered without
end (more than 80,000 DOM changes a second, one CPU), and **no link of that page worked**: Next follows a
link in a transition, and a page that always has a new render waiting never gets to it. Browser Back worked,
because React renders the transition of a `popstate` at once. `exhaustive-deps` does not see this: it knows object
literals, not calls. So `logger.component()` stands at the top of the file, and `.eslintrc.json`
(`no-restricted-syntax`) refuses it inside a function. Pins: that rule, and `scripts/e2e-video-back.mjs`.

**Declare a callback before whatever names it in a dependency array.** Dependency arrays evaluate at
render time, so naming a `const` declared further down throws a TDZ `ReferenceError` — this is why
`loadAlbumsData` sits above `loadCriticalAlbums` in `app/page.tsx` and why `PublisherDetailClient`'s
mount effect sits below its loaders. Moving them back to "read better" will break at runtime, not at
build.

**Timer handles are refs, not state** (`components/CDNImage.tsx`). Holding one in `useState`
re-renders on every set/clear and makes it a reactive value, which is what forced the disables that
used to live on those effects.

**Mount-only disables are legitimate and stay**: the bootstrap effect in `app/page.tsx`. `loadCriticalAlbums`
depends on `albums.length`, so listing it would re-run the initial load the moment it sets albums —
a refetch loop. The auto-connect effect in `hooks/useNWC.ts` is the second: `connect` changes with
`isConnected` (through `refreshBalance`), so listing it would reconnect the wallet after every connect and
every drop, and `connect` is declared below the effect, so naming it would throw (TDZ). Each carries an
explicit comment saying so; anything similar should too.
