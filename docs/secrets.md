# Secrets, the `NEXT_PUBLIC_` prefix and the BoostBox route

Read before you add or rename an environment variable, or edit `lib/boostbox-service.ts`, `lib/boostbox-guard.ts` or `app/api/boostbox/route.ts`.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### Secrets and the `NEXT_PUBLIC_` prefix
Next inlines every `NEXT_PUBLIC_*` value into the client bundle at build time. A private key with that
prefix is published to every visitor. The site's Nostr key was `NEXT_PUBLIC_SITE_NOSTR_NSEC` for this
reason; signing now happens in `/api/nostr/publish` using server-only `SITE_NOSTR_NSEC`, and the client
only ever sees the npub. Before adding any `NEXT_PUBLIC_` var, ask whether you would publish its value.

**The BoostBox key is server-only too (since 2026-12-05).** Until then the browser sent the shared
BoostBox key as `NEXT_PUBLIC_BOOSTBOX_API_KEY`, so it was in the public bundle. Now `postToBoostBox`
(`lib/boostbox-service.ts`) POSTs the fields to this site's `POST /api/boostbox`, and the route stores the
record on tardbox with `BOOSTBOX_API_KEY`: this app's own key, id `itdv-lightning` in tardbox's
`BB_APP_KEYS`, scope `store` (Vercel: Production only; `BOOSTBOX_URL` is optional and defaults to
`https://tardbox.com`). Outside the live site (`lib/outbound-guard.ts`, `docs/boost-notes.md`) the route stores
only on a BoostBox of the same machine, which `BOOSTBOX_URL` names (for example `http://localhost:8080`); else it
answers 200 `"skipped": true` and stores nothing, also when the key is there. The
route (`lib/boostbox-guard.ts`) sets `app_name` (`APP_NAME`) and `timestamp` itself, refuses a
cross-origin `Origin` and a body over 32 KB (counted while it streams, `lib/capped-body.ts`), allows 60
records a minute per IP and 600 per instance, and follows no redirect from tardbox (`redirect: 'error'`:
fetch keeps a custom header such as `X-Api-Key` on a redirect to another host).
Its checks are no stricter than tardbox's own schema, because a refused record is silent (the payment
has already gone out): action `boost` or `auto`, amounts whole msat ≥ 1 with no maximum, split ≥ 0; an
over-long name or title is cut, and an over-long GUID or a value that is not a string is left out.
`scripts/check-boost-messages.ts` pins all of it, and fails when browser code reads
`process.env.NEXT_PUBLIC_BOOSTBOX_API_KEY` again. tardbox logs each record under the key id; removing the
`itdv-lightning` entry from `BB_APP_KEYS` revokes the key.
