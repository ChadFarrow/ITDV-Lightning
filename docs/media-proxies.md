# Media proxies: `/api/proxy-image`, `/api/proxy-audio`, `/api/proxy-video`, `/api/og-image`

Read before you edit `lib/proxy-guard.ts`, `lib/hls-rewrite.ts`, a proxy route under `app/api/proxy-*/`, `app/api/og-image/route.ts`, or `scripts/security-smoke.sh`.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### Media proxies: one address guard, limits, media type (`lib/proxy-guard.ts`)
`/api/proxy-image`, `/api/proxy-audio` and `/api/proxy-video` fetch a caller-supplied URL and stream it
back **from our own origin**, so two things must hold for every one of them.

**The destination is a public address, on every hop.** The proxies use the feed parser's guard,
`lib/safe-fetch.ts`, so there is one list of refused addresses (see "Feed fetches" below for what it
refuses and its stated residual risk, DNS rebinding). `validateProxyTarget` takes HTTPS only on the way in
and runs that list on the URL as written. `fetchProxyTarget` then fetches through `safeFetch`: it resolves
the name, refuses if any address is private, and follows redirects by hand (at most 5), checking each hop
the same way. A redirect hop may be plain http, as for feeds. The list has no rule for IPv6 multicast
(`ff00::/8`), so `validateProxyTarget` refuses that literal itself; TCP cannot connect to multicast, so a
name that resolves to one fails at connect. Do not add an address rule to `proxy-guard.ts`: take it from
the recipe, so the parser gets it too. Never call a plain `fetch` in a proxy route, also not for a probe
or a page that the route reads (the SplitKit HTML, the HEAD probes): use `fetchProxyTarget`.

**Time and size limits** (`MEDIA_LIMITS`). One `AbortSignal.timeout` covers the connection, the redirects
and the whole body: 15 s for an image, 30 s for a GIF, audio and video, which are the values the routes
had before (they already ended a streamed body in production, so a shorter one cuts playback). The body
is counted as it streams through `capStream` and stops at 64 MB for an image, 200 MB for audio and video,
per response (a Range response counts its own part); a declared `Content-Length` over the limit is
refused with 502 before any body is read. On 2026-11-25 the largest proxied GIF was 41.7 MB
(Autumn Rust) and the largest track 21.3 MB. An HLS playlist is read whole to rewrite it, so it gets
8 MB (a long video's playlist is large: the 2.5-hour CityBeach set has 1.53 MB playlists); a SplitKit page
2 MB. Upstream requests ask for `Accept-Encoding: identity`: media is compressed already,
and a decoded body would not match the forwarded `Content-Length`. A refusal answers 403 "Destination not
allowed", a timeout 504, anything else 502, each with a fixed text. The guard's own messages name the
host and are for logs only; never put one in a response.

**The media type is checked on the final response.** Passing the upstream `Content-Type` through
unchecked turned `/api/proxy-image?url=…/evil.html` into script execution on this domain, and the final
response can come from a redirect. Every route calls `isAllowedMediaType` after the fetch and
sends `nosniff`; the image route applies `hardeningHeadersFor` — SVG is an `image/*` type that can carry
script, so it gets a sandbox CSP. `application/octet-stream` is permitted for audio and video only,
because podcast hosts commonly serve MP3s that way.

### `/api/og-image`: the link-preview PNG (since 2026-12-10)
`app/album/[id]/page.tsx` sends GIF album art to `/api/og-image?url=…` for its `og:image`, because link
previews show a GIF badly. Until 2026-12-10 the route used a plain `fetch` with no address guard, no size
limit and no type check, and it passed every non-GIF body through with the upstream `Content-Type` and a
one-month CDN cache: `?url=https://<attacker>/x.html` served attacker HTML from this origin, where a
script can read a listener's NWC string from `localStorage` (found by the review gate of PR #33). Now it
takes the recipe above (`validateProxyTarget`, `fetchProxyTarget` with `MEDIA_LIMITS.gif`,
`isAllowedMediaType(['image/'])`, `nosniff`) and **always** re-encodes the first frame with sharp to a
PNG, so no upstream byte or type leaves the route; bytes that sharp cannot decode answer 415. Pins:
section 1-3 and "5b" of `scripts/check-media-proxy.ts`, and two `og-image` lines of `security-smoke.sh`.

**HLS playlists: every link goes back through the video route** (`lib/hls-rewrite.ts`). The route reads a
playlist whole and rewrites each link to a root-relative `/api/proxy-video?url=<absolute URL>`. The rule is
the format's own (RFC 8216 4.1), not a list of file names: every non-blank line that does not start with
`#` is a URI, and so is every `URI="…"` attribute of a tag (`EXT-X-MAP`, `EXT-X-KEY`, `EXT-X-MEDIA`,
`EXT-X-I-FRAME-STREAM-INF` …). Each link resolves against the URL of the final response, after any
redirect; only `http(s)` links are rewritten (`data:` and `skd:` keys stay). Until 2026-11-25 the route
matched names (`.m3u8`, `.ts`, `segment_N.ts`), so Cloudflare Stream's `../../<id>/video/<n>/seg_N.mp4?p=…`
lines stayed relative, resolved against this site, and no Cloudflare video played (production too). The
rewrite decides nothing about safety: each rewritten link is a new request to the route, so the host
allow-list, the guard, the media-type check and the limits apply to it as to the first. Root-relative
links keep the cached body (`public, max-age=3600`) free of the request's Host. The largest rewritten
playlist on 2026-11-25 was 1.83 MB: the audio rendition of the 2.5-hour CityBeach video, 1.53 MB upstream
(every rendition of the three videos measured).
`npx tsx scripts/check-hls-rewrite.ts` asserts the rewrite on synthetic copies of the real shapes.

`npx tsx scripts/check-media-proxy.ts` drives the three route handlers against a local server: 42
private address forms, a name that resolves to 127.0.0.1, redirects to private addresses and a redirect
loop, an endless and a falsely declared body, a server that never answers and one that drips, HTML behind
an allowed video host, the SplitKit page and probes, the real-use shapes (Range 206 with its headers,
a public redirect, an upstream 304), and the HLS chain a player walks (master, media playlist, init
segment, `../../` segment, key, audio rendition, a redirected playlist), with playlist links that the route
must refuse once followed (private address, foreign host, plain http, HTML). The timeout cases take about 30 s; `CHECK_SKIP_SLOW=1` skips them.
On 2026-11-25 each rule of the guard, of `safe-fetch.ts` and of the route wiring was removed once (52
removals), and a check failed every time. One needs `check-feed-fetch.ts`: the recipe's scheme check,
which the proxy's own HTTPS rule covers.

`scripts/security-smoke.sh` asserts the proxy refusals and the real media, including an op3.dev track
through its redirect and a Cloudflare Stream playlist down to its first segment (53 checks with the Helipad
webhook ones). Run it against a dev server after touching auth, the proxies, or `/api/optimized-images`,
and against `next start` after a change to a proxy
(the 206 framing only shows on a running build, see "Next is pinned").
