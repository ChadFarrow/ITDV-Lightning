# The page Content-Security-Policy

Read before you touch `lib/csp.ts`, the page part of `middleware.ts`, the nonce in `app/layout.tsx`, any
new inline `<script>`, a new third-party script, style, font or iframe, a new WebSocket or fetch host
outside `https:`/`wss:`, `scripts/check-csp.ts`, `scripts/e2e-csp.mjs`, or the CSP section of
`scripts/security-smoke.sh`.

## Why (since 2026-12-15)

Security review 2026-12-15 (after Fountain's NWC leak), finding IT-1: the site keeps spending credentials
(NWC strings, a Bitcoin Connect config) in the browser, and it had no Content-Security-Policy. Encryption
at rest (`docs/wallet-storage.md`) stops a storage scrape, but script that runs on this origin can still
use the key. The CSP is the defence against that: an injected inline script, an inline event handler or a
`javascript:` link does not run.

## The policy (`lib/csp.ts`)

```
default-src 'self'
script-src 'self' 'nonce-<per request>'
style-src 'self' 'unsafe-inline'
img-src / media-src 'self' data: blob: https: http:
font-src 'self' data:
connect-src 'self' https: wss:
worker-src 'self' blob:
manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
```

- **Scripts:** this origin and the nonce only. Never add `'unsafe-inline'` or `'unsafe-eval'`, and never
  a host or a scheme (`https:`): each one gives an injection a way to load script. No
  `'wasm-unsafe-eval'` either: only the Lightning Node Connect connector compiles WebAssembly, and in
  this build it stops before that with "LNC is not available" (`docs/known-issues.md`; not the policy:
  a `TypeError` in the module import, and no violation). Whoever fixes LNC adds `'wasm-unsafe-eval'`
  (it does not allow `eval()` of JavaScript) and checks with `e2e-csp.mjs` that the WebAssembly loads.
  Production builds contain an `eval` in vm-browserify and a `Function()` in is-generator-function: both
  sit in code that never runs on these pages or in a try/catch, and the browser test shows no violation.
- **connect-src `https: wss:`** is broad on purpose: a wallet names its own relay, and boosts reach LNURL
  hosts of any artist. A list of hosts would break payments for a wallet on a relay that is not on it.
  So the CSP does not stop a script that already runs from sending data out; it stops the script from
  running.
- **Styles** keep `'unsafe-inline'`: React style attributes, next/font and Bitcoin Connect's style tags.
  A style cannot run script.
- **Images and media** allow `http:` too: feed art and audio come from many hosts, some still on http.
- **Dev** (`NODE_ENV=development`) adds `'unsafe-eval'` (React dev tools) and `ws:` (hot reload). The
  browser test proves less there; run it against `npm run build && npm start`.

## The nonce needs every page rendered per request

`middleware.ts` makes a fresh nonce for each page request, sets the policy on the **request** (Next's
renderer reads the nonce there and puts it on all of its own `<script>` tags) and on the response.
`app/layout.tsx` reads it with `headers()` for its one inline script (the error handler). A page that Next
builds once at build time has no nonce on its scripts, and the policy would block every one of them, so
reading `headers()` in the root layout is load-bearing: it makes every page dynamic (`ƒ` in the build).
Cost measured on `next start`: the home page answers in about 3 ms instead of about 2 ms. On Vercel each
page view now runs the function instead of the CDN copy; the pages are client components, so the render
is small.

Rules:
- Never `export const dynamic = 'force-static'` or `revalidate` in a page or a layout: the page loses its
  nonce, and the policy blocks all of its scripts. `scripts/check-csp.ts` pins the layout.
- A new inline script gets `nonce={nonce}` from `headers()`. Better: put the code in a file.
- The middleware keeps the `/api/admin` guard first and unchanged (`docs/admin.md`). The page policy runs
  on every other matched path. The matcher leaves out `/api/*`, `/_next/static`, `/_next/image`, static
  files from `public/` (by extension) and router prefetches. API routes keep their own headers (the media
  proxies send a sandbox policy for active content, `docs/media-proxies.md`).
- Enforced, not Report-Only: the browser test runs the whole site with no violation. Never add a
  Report-Only header beside it.

## Tests

- `npx tsx scripts/check-csp.ts` (checks.sh step `csp`): the policy (no `'unsafe-inline'`, no
  `'unsafe-eval'` in production, the fixed directives), the nonce, Next's own matcher compiled from the
  config (pages in, API and static files out), the order in the middleware, the nonce in the layout.
- `scripts/security-smoke.sh` (rule 10): the header on a running app, a fresh nonce per request.
- `node scripts/e2e-csp.mjs <base-url>` (rule 10), with `E2E_TLS_CERT` and `E2E_TLS_KEY` (a self-signed
  pair for localhost: `openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 1
  -subj /CN=localhost -addext subjectAltName=DNS:localhost`): the header, a positive control (an inline
  script with no nonce must be blocked and reported, so the test can see a block), every page, the Bitcoin
  Connect dialog and three connector pages, and a fake NWC wallet over `wss:` that receives an album boost
  as `pay_keysend` and refuses it. No real wallet, no payment.
- `node scripts/e2e-media-proxy.mjs <base-url>`: audio, the HLS player with its blob: worker, and the big
  GIF under the policy; it fails on any violation.
- Not tested: a WebLN browser extension. Alby and others inject `window.webln` themselves, and browsers
  usually exempt extension scripts from a page policy, but headless Chrome has no extension. The auto
  boost uses only WebLN, so test one boost with your own extension before you trust it. Also not
  tested: Safari and Firefox (the policy uses only CSP Level 3 sources that both support).
