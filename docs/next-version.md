# The Next version pin

Read before you change the `next` version or the `overrides` in `package.json`.

Moved word for word from `CLAUDE.md` on 2026-12-05. An "above" or "below" here can name a paragraph that is now in another doc; the table in `CLAUDE.md` names every doc.

### Next is pinned to 15.5.28 on purpose (`package.json`)
Next 15.5.29 (its fix for GHSA-pc58-hwjq-p385) strips `content-length`, `content-encoding` and
`transfer-encoding` from **every** route-handler response. `/api/proxy-audio` then answered a Range
request with a chunked 206 and no `Content-Length`, where production on 15.4.8 sent one (measured
2026-11-23). Typecheck, lint and build stay green; only a running build shows it, so the last two checks
of `security-smoke.sh` assert the 206's `Content-Length` and `Content-Range`. 15.5.28 already has the
critical and high Next fixes. The three moderates it leaves open do not apply here: two are for
self-hosted Next (this site runs on Vercel), and one is for Edge-runtime route handlers that set
cookies (there are none). Move past 15.5.28 only to a version on which `security-smoke.sh` passes
against `next start`.

`overrides.next.postcss` lifts the `postcss` that Next 15 pins (8.4.31) to the patched 8.5 line. The
compiled CSS was byte-identical with and without it. Drop the override when Next itself ships
postcss ≥ 8.5.23 (Next 16 does).
