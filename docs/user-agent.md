# The one User-Agent: `lib/user-agent.js`

Read before you edit `lib/user-agent.js`, or add a request that server code or a script sends.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### One User-Agent for every server request (`lib/user-agent.js`)
Every request that server code or a script sends to another host says
`ITDV-Lightning/<package.json version> (+https://itdv.podtards.com)` (Chad, 2026-11-27): the app's own
name, the version from `package.json` (today the odd `1.2a587df`, unchanged since the first commit) and the
live site. No e-mail, no browser imitation. Until then the proxies sent names copied from other apps
(`Mozilla/5.0 (compatible; PodtardsImageProxy/1.0)`, `DoerfelVerse/1.0 (Video Proxy)`, `OGImageProxy`,
`RSS-Parser`, `HPM-StaticBuilder`, and `re.podtards.com` to Podcast Index), and `lib/github.ts`,
`admin/extract-colors`, `health`, the `/publisher/[name]` page and the relay WebSocket sent Node's bare `node`. Every host they reach
answered the same status and type to the old and the new name (probed 2026-11-27, PR body).

- `fetchProxyTarget` sets it on every proxy request, redirect hops and the SplitKit HEAD probes included.
  The routes do not set their own.
- `lib/relay-publish.ts` passes it as undici's WebSocket `headers` option (Node only; a browser would throw).
- The file is CommonJS so the Next build, the `tsx` checks and the plain-`node` scripts all load it. It reads
  `package.json`, so keep it out of client code. Node's native TS mode (`check-relay-publish.mjs`) needs
  the explicit `./user-agent.js` import.
- Browser fetches keep the browser's own header; code cannot set it there.
- `/api/proxy-video` keeps `Origin`/`Referer: https://re.podtards.com` on the Cloudflare Stream fetch. Those are not
  User-Agent strings and were left as they were.

`npx tsx scripts/check-user-agent.ts` asserts the form, the version and the link, and fails on any other
`'User-Agent': '…'` literal in `app/`, `lib/`, `scripts/`, `hooks/`, `utils/` and `middleware.ts`.
`check-media-proxy.ts`, `check-feed-fetch.ts` and `check-relay-publish.mjs` assert the header that the
local upstream receives.
