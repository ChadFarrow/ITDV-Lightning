# Admin routes: the middleware guard and writes on Vercel

Read before you edit `middleware.ts`, `lib/admin-auth.ts`, a route under `app/api/admin/`, or an admin handler that writes a file.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### Admin route writes must be Vercel-aware
On Vercel the project filesystem is read-only, so any admin handler that mutates `data/*.json` or `public/*.json` must commit through GitHub — a raw `fs.writeFileSync` either throws `EROFS` or lands in per-instance tmpfs and silently disappears. Pattern (see `app/api/admin/manage-feeds/route.ts:11-107` and `app/api/admin/pinned-albums/route.ts`):
- Detect with `const IS_VERCEL = !!(process.env.VERCEL || process.env.VERCEL_URL);`
- On Vercel: `await commitFiles([{ path, content }, ...], '<msg>')` from `lib/github.ts` (auto-deploy ships the change).
- Locally: `fs.writeFileSync` directly.
- Return `{ success, error?, deployed? }` so the client can show a "redeploying…" toast on Vercel vs. instant-save locally.

The pinned-albums route used raw `fs.writeFileSync` and silently failed in prod for ~5 months before this was fixed. Don't add a third writer that bypasses the pattern.

### Admin API is guarded in middleware, not per-route (`middleware.ts`)
`middleware.ts` requires a valid session for every `/api/admin/*` path except `simple-auth`, so a new
admin route is protected the moment it exists. This exists because eight of sixteen admin routes once
shipped with no check at all — including a `DELETE FROM feeds` and a handler that wrote request text
into `app/page.tsx`. Handlers still call `isAuthenticatedRequest` themselves; that redundancy is
deliberate, so deleting the middleware degrades to the old per-route behaviour rather than opening
everything. Never add a route under `/api/admin` that is meant to be public — put it elsewhere.

Since 2026-12-15 the same middleware also sets the page Content-Security-Policy (`docs/csp.md`). The
`/api/admin` branch stays first and unchanged; the page policy runs only for the other matched paths, and
the matcher still lists `/api/admin/:path*` on its own. `scripts/check-csp.ts` pins the order.

`lib/admin-auth.ts` is Web Crypto, not `node:crypto`, specifically so middleware (Edge) and route
handlers (Node) share one implementation. Its functions are async as a result. Two things there are
load-bearing: comparisons use a length-tolerant constant-time helper, because `crypto.timingSafeEqual`
throws a `RangeError` on unequal lengths and one side is always attacker-supplied; and `verifyPassword`
compares HMACs rather than raw strings so password length doesn't leak through timing.
