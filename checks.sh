#!/usr/bin/env bash
# The review gate's checks for ITDV-Lightning (vibe-kit skills/review-gate/SKILL.md).
#
#   bash checks.sh            # from the repo root (or a worktree's root)
#
# The gate runs the copy of this file on origin/main, from the job folder, with
# the worktree as the current directory — so nothing here may find a file
# relative to $0. Every path is relative to the current directory. CI runs it
# too (.github/workflows/checks.yml), after `npm ci --ignore-scripts`.
#
# Set up a new worktree once (it downloads, so this file never runs it):
#   npm ci
#
# What it runs, in order, and why each is here:
#   1. deps        Node 24 (package.json engines ^24.22.1; Vercel builds on 24);
#                  node_modules matches package-lock.json; tsx is installed from
#                  the lockfile. A stale install checks old code, and a missing
#                  tsx would make `npx tsx` download one. Refuses with the command
#                  that fixes it; never installs.
#   2. typecheck   tsc --noEmit (CLAUDE.md's "fastest correctness check"), with its
#                  tsbuildinfo in a temp folder, so every run is a full check and
#                  the worktree is not written. tsconfig targets es5: tsc catches
#                  a for..of over a Map or Set (TS2802), but NOT a lookbehind
#                  regex (tested 2026-11-28); only the build sees that one.
#   3. lint        npm run lint (next lint) with --max-warnings 0 and --no-cache:
#                  the repo keeps zero warnings (CLAUDE.md, exhaustive-deps), and
#                  .eslintrc.json makes react-hooks/exhaustive-deps an error.
#                  next lint writes next-env.d.ts; this step removes it again when
#                  it was not there before.
#      lint-ratchet next lint reads only app, pages, components, lib and src, so
#                  contexts/, hooks/ and utils/ were never linted. They held 5
#                  exhaustive-deps warnings on 2026-11-28 (AudioContext x2,
#                  BitcoinConnectContext, useNWC, useSwipeGestures); all 5 were
#                  fixed on 2026-11-28. This step lints those three folders with
#                  --max-warnings 0, as step 3 does the others.
#   4-13.         The repo's check scripts, its stand-in for unit tests
#                  (CLAUDE.md "Local development & verification"):
#                  boost-messages (keysend records, LNURL comment, note text, the
#                  publish route with fake relays and a throwaway key),
#                  boostr-notes, streams, hls-rewrite, user-agent, feed-fetch
#                  (SSRF guard, time and size limits), payee-refresh (when the
#                  nightly job keeps the old payees), feed-validator (the tag
#                  list of /feed-validator against the namespace spec),
#                  media-proxy (the three
#                  proxy routes, with the ~30 s timeout cases: CHECK_SKIP_SLOW is
#                  unset), wallet-store (the encrypted wallet secrets, their
#                  migration out of localStorage, the http(s) link check, and
#                  source pins; docs/wallet-storage.md), and relay-publish
#                  (node --experimental-strip-types).
#                  Each FAILS on a non-zero exit, on no "passed" line, and on any
#                  SKIP line that is not in the allowed list below.
#  14. csp         scripts/check-csp.ts, same rules: the page Content-Security-
#                  Policy of lib/csp.ts, Next's middleware matcher compiled from
#                  the config, the /api/admin guard first, the nonce in
#                  app/layout.tsx (docs/csp.md).
#  15. dates       scripts/backfill-album-dates.ts on COPIES in a temp folder (it
#                  writes the cache files, and build-album-index.js writes next to
#                  itself): its extractor assertions, and then the three cache
#                  files must equal the tracked ones (album-index.json without
#                  indexedAt). A difference means the committed cache is not what
#                  the extractor and the overrides in data/feeds.json give.
#                  An admin feed add (lib/github.ts commits it to main, with no
#                  PR) whose description yields a date that EXPECTED_YEARS does
#                  not list fails this step ("unexpected matches") on every PR
#                  and on main's CI, until a PR verifies the year and adds it
#                  there (or sets originalReleaseYear in data/feeds.json).
#  16. shell       bash -n on this branch's checks.sh and scripts/security-smoke.sh.
#  17. clean       the worktree's git status (ignored files too, not node_modules)
#                  is the same after the steps as before: no check may write here.
# Steps 2-17 all run even when one fails, so one gate round shows every failure.
#
# The allowed skips. Each needs DNS or the internet, which this file blocks on
# macOS. Where the network is blocked (below), each of them MUST be printed: a
# DNS case that passes there means a lookup got out of the sandbox.
#   user-agent   "https://itdv.podtards.com not reached (...)": the link check
#                (a GET to the live site) is not run.
#   feed-fetch   "nip.io case: no DNS here (...)": one name that resolves to
#                127.0.0.1.
#   media-proxy  "no DNS: 127.0.0.1.nip.io not checked", "image: no DNS, ...",
#                "audio: no DNS, ...", and 4 x "video: no DNS for the allowed
#                hosts": the 127.0.0.1.nip.io cases and EVERY video case (the HLS
#                chain, SplitKit, the video size and time limits). On the Mac gate
#                these do not run. CI (Linux, DNS open) runs them, so a PR's CI
#                check is the only test of the video route.
#
# What it leaves out (each is named again in the PR that added this file):
#   - next build: minutes, it writes .next, and it breaks a running dev server
#     (CLAUDE.md). The Actions workflow build.yml builds every PR (Vercel builds
#     only main and ui-batch since 2026-12-13: vercel.json).
#   - scripts/security-smoke.sh and the e2e-*.mjs browser tests: they need a
#     running app, Chrome or the internet. They stay the builder's rule 10 test.
#   - check-streams-store.ts and check-webhook.ts: they need the local Postgres
#     of scripts/local-db.md, and they DELETE rows. Never run them from here.
#   - npm audit: it asks the registry. deps-check.mjs runs it every week.
#
# No network: on macOS every step runs under `sandbox-exec` with outbound
# traffic denied except to localhost, and DNS denied too (the mDNSResponder
# socket: getaddrinfo goes through it, not through an IP rule). Elsewhere (CI on
# Linux), or when sandbox-exec refuses to start (a shell that is already
# sandboxed), the steps run as they are, and the summary says so.
#
# No secrets, no production: the gate passes the agent's environment through.
# This file unsets every secret, database URL and mode switch the code reads
# (POSTGRES_URL in Vercel's env is the LIVE store; Production only since
# 2026-11-29). It never reads env.production or an .env file; next lint loads
# none that holds a secret (env.production has no leading dot and only public
# names).
#
# Exit 0: every step passed. Exit 1: a step failed, or the folder is not ready.

set -u

export TZ=UTC LC_ALL=C
export NO_UPDATE_NOTIFIER=1 npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false
export NEXT_TELEMETRY_DISABLED=1

unset NODE_ENV PORT VERCEL VERCEL_URL VERCEL_ENV GITHUB_TOKEN GH_TOKEN DATABASE_URL \
  STREAMS_TEST_DB LOCAL_NEON_PROXY CHECK_SKIP_SLOW CHECK_VERBOSE SITE_NOSTR_NSEC \
  HELIPAD_AUTH_TOKEN HELIPAD_WEBHOOK_SECRET BOOSTBOT_WEBHOOK_TOKEN NODE_OPTIONS
for v in $(compgen -v | grep -E '^(ADMIN_|POSTGRES_|PG|HELIPAD_|BOOSTBOT_|BOOSTBOX_|SITE_NOSTR_|NEXT_PUBLIC_|PODCAST_?INDEX_|BUNNY_|VERCEL_|E2E_|NWC|NOSTR_)'); do
  unset "$v"
done

if [ ! -f package.json ] || ! grep -q '"name": "hpm-lightning"' package.json || [ ! -f lib/boostagram.ts ]; then
  echo "checks.sh: run me from the ITDV-Lightning repo root (cwd is $(pwd))."
  exit 1
fi

tmp=$(mktemp -d "${TMPDIR:-/tmp}/itdv-checks.XXXXXX")
trap 'rm -rf "${tmp:?}"' EXIT

# The mDNSResponder rule must come first: with it last, the localhost allow
# stops matching and every test server on 127.0.0.1 gets EPERM (measured
# 2026-11-28 on macOS 27, stablekraft-app checks.sh).
NO_NET='(version 1)(allow default)(deny network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))'
if [ "$(uname -s)" = Darwin ] && [ -x /usr/bin/sandbox-exec ] && /usr/bin/sandbox-exec -p "$NO_NET" /usr/bin/true 2>/dev/null; then
  net="blocked (sandbox-exec: localhost only, no DNS)"
  blocked=1
  run() { /usr/bin/sandbox-exec -p "$NO_NET" "$@"; }
elif [ "$(uname -s)" = Darwin ]; then
  # A process already inside a sandbox cannot start another one.
  net="NOT blocked: sandbox-exec is missing or refused (already sandboxed?)"
  blocked=0
  run() { "$@"; }
else
  net="NOT blocked on $(uname -s): no sandbox-exec"
  blocked=0
  run() { "$@"; }
fi

names=() results=() secs=() logs=()
step() { # step <name> <command...>
  local name=$1; shift
  local log="$tmp/$name.log" t0=$SECONDS rc
  echo "=== $name"
  run "$@" >"$log" 2>&1 < /dev/null
  rc=$?
  cat "$log"
  names+=("$name") secs+=($((SECONDS - t0))) logs+=("$log")
  if [ $rc -eq 0 ]; then results+=(PASS); else results+=("FAIL (exit $rc)"); fi
  echo
}

summary() {
  local i failed=0
  for i in "${!names[@]}"; do
    case ${results[$i]} in
      PASS) ;;
      *) failed=1
         echo "--- last lines of ${names[$i]} ---"
         tail -n 25 "${logs[$i]}"
         echo ;;
    esac
  done
  echo "=== checks.sh summary (network: $net)"
  echo "not run: next build (build.yml builds each PR); security-smoke.sh and e2e-*.mjs (need a running app,"
  echo "  Chrome or the internet: the builder's rule 10 test); check-streams-store.ts and check-webhook.ts"
  echo "  (need the local Postgres, and they delete rows)"
  for i in "${!names[@]}"; do
    printf '%-15s %-14s %4ss\n' "${names[$i]}" "${results[$i]}" "${secs[$i]}"
  done
  echo "total ${SECONDS}s"
  if [ $failed -eq 0 ]; then echo "CHECKS: PASS"; else echo "CHECKS: FAIL"; fi
  return $failed
}

# ---- helper scripts, written to the temp folder ------------------------------

# Node 24; every package the lockfile installs is in node_modules at the locked
# version, and nothing installed is missing from the lockfile (optional packages
# the lockfile names for other platforms are not installed, so only what npm
# installed is compared both ways); tsx comes from the lockfile.
cat >"$tmp/deps.js" <<'JS'
const fs = require("node:fs");
const bad = [];
const major = Number(process.versions.node.split(".")[0]);
if (major !== 24) bad.push(`Node ${process.version}: package.json wants ^24.22.1. Use Node 24.`);
const read = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")).packages; } catch { return null; } };
const lock = read("package-lock.json");
const have = read("node_modules/.package-lock.json");
if (!lock) bad.push("package-lock.json is missing or unreadable.");
if (!have) bad.push("node_modules is missing (no node_modules/.package-lock.json): run npm ci.");
if (lock && have) {
  const diff = [];
  for (const [k, v] of Object.entries(lock)) {
    if (!k || v.optional || v.link) continue;
    if (!have[k]) diff.push(`missing  ${k}@${v.version}`);
    else if (have[k].version !== v.version) diff.push(`version  ${k}: installed ${have[k].version}, locked ${v.version}`);
  }
  for (const [k, v] of Object.entries(have)) {
    if (!lock[k]) diff.push(`extra    ${k}@${v.version}`);
    else if (lock[k].version !== v.version && lock[k].optional) diff.push(`version  ${k}: installed ${v.version}, locked ${lock[k].version}`);
  }
  if (diff.length) bad.push(`node_modules does not match package-lock.json (${diff.length}): run npm ci.\n  ${diff.slice(0, 20).join("\n  ")}`);
  else console.log(`node_modules matches package-lock.json (${Object.keys(have).length} packages).`);
  if (!lock["node_modules/tsx"]) bad.push("tsx is not in package-lock.json: the check scripts need it (devDependencies).");
}
for (const bin of ["tsx", "tsc", "next"]) {
  if (!fs.existsSync(`node_modules/.bin/${bin}`)) bad.push(`node_modules/.bin/${bin} is missing: run npm ci.`);
}
console.log(`Node ${process.version}.`);
if (bad.length) { for (const b of bad) console.error(b); process.exit(1); }
JS

# One check script's report: exit code, a "passed" line, and its SKIP lines
# against the allowed list (exact text, a (...) part may vary). Where the network
# is blocked, every expected skip must be there.
cat >"$tmp/report.js" <<'JS'
const fs = require("node:fs");
const [log, name, rcText, blocked] = process.argv.slice(2);
const text = fs.readFileSync(log, "utf8");
const rc = Number(rcText);
// [pattern, how many times it is printed where the network is blocked]
const ALLOWED = {
  "user-agent": [[/^https:\/\/itdv\.podtards\.com not reached \(.*\); the link is not checked$/, 1]],
  "feed-fetch": [[/^nip\.io case: no DNS here \(.*\)$/, 1]],
  "media-proxy": [
    [/^no DNS: 127\.0\.0\.1\.nip\.io not checked$/, 1],
    [/^image: no DNS, redirect to 127\.0\.0\.1\.nip\.io not checked$/, 1],
    [/^audio: no DNS, redirect to 127\.0\.0\.1\.nip\.io not checked$/, 1],
    [/^video: no DNS for the allowed hosts$/, 4],
  ],
};
const allowed = ALLOWED[name] || [];
const errors = [];
if (rc !== 0) errors.push(`${name} exited ${rc}.`);
if (name === "relay-publish") {
  if (!/^✅ /m.test(text)) errors.push("relay-publish printed no ✅ line.");
  if (/^❌/m.test(text)) errors.push("relay-publish printed a ❌ line.");
} else if (!/passed/.test(text)) {
  errors.push(`${name} printed no "passed" line: it did not run to its end.`);
}
const skips = [...text.matchAll(/^SKIP\s+(.*)$/gm)].map((m) => m[1].trim());
const seen = allowed.map(() => 0);
for (const s of skips) {
  const i = allowed.findIndex(([re]) => re.test(s));
  console.log(`skipped: ${s}${i < 0 ? "  <- not an allowed skip" : ""}`);
  if (i < 0) errors.push(`A skip that checks.sh does not allow: ${s}. Un-skip it, or say why in checks.sh on main.`);
  else seen[i]++;
}
const sum = text.match(/skipped: (\d+)/);
if (sum && Number(sum[1]) !== skips.length) errors.push(`The summary says ${sum[1]} skipped, but ${skips.length} SKIP line(s) were found.`);
if (blocked === "1") {
  allowed.forEach(([re, n], i) => {
    if (seen[i] !== n) errors.push(`The network is blocked, so "${re.source}" must be skipped ${n} time(s), not ${seen[i]}: a lookup or a request got out.`);
  });
}
console.log(`${name}: exit ${rc}, ${skips.length} skipped.`);
if (errors.length) { for (const e of errors) console.error(e); process.exit(1); }
JS

# Run one check script, keep its output, judge it.
cat >"$tmp/check.sh" <<'SH'
name=$1 blocked=$2 report=$3 out=$4; shift 4
"$@" >"$out" 2>&1
rc=$?
cat "$out"
node "$report" "$out" "$name" "$rc" "$blocked"
SH

# next lint, and away with the next-env.d.ts that it writes when there was none.
cat >"$tmp/lint.sh" <<'SH'
had=0; [ -e next-env.d.ts ] && had=1
npm run -s lint -- --max-warnings 0 --no-cache
rc=$?
if [ $had -eq 0 ] && [ -e next-env.d.ts ]; then rm -f next-env.d.ts; echo "(removed the next-env.d.ts that next lint wrote)"; fi
exit $rc
SH

# next lint for the folders it does not read by default, also with no warning allowed.
cat >"$tmp/lint-ratchet.sh" <<'SH'
had=0; [ -e next-env.d.ts ] && had=1
./node_modules/.bin/next lint --max-warnings 0 --no-cache --dir contexts --dir hooks --dir utils
rc=$?
if [ $had -eq 0 ] && [ -e next-env.d.ts ]; then rm -f next-env.d.ts; echo "(removed the next-env.d.ts that next lint wrote)"; fi
exit $rc
SH

# The date extractor and the cache set, on copies: backfill-album-dates.ts
# writes the two album files, and build-album-index.js writes next to itself.
cat >"$tmp/dates.sh" <<'SH'
root=$(pwd) d=$1
mkdir -p "$d/public" "$d/data" || exit 1
cp -R lib scripts "$d/" && cp package.json tsconfig.json "$d/" && cp data/feeds.json "$d/data/" \
  && cp public/static-albums.json public/albums-static-cached.json public/album-index.json "$d/public/" || exit 1
(cd "$d" && "$root/node_modules/.bin/tsx" scripts/backfill-album-dates.ts) || exit 1
bad=0
for f in public/static-albums.json public/albums-static-cached.json; do
  if ! cmp -s "$d/$f" "$f"; then echo "$f is not what the extractor and data/feeds.json give: run npx tsx scripts/backfill-album-dates.ts and commit the result."; bad=1; fi
done
if ! diff <(grep -v '"indexedAt"' "$d/public/album-index.json") <(grep -v '"indexedAt"' public/album-index.json) >/dev/null; then
  echo "public/album-index.json does not match public/static-albums.json: run node scripts/build-album-index.js and commit the result."; bad=1
fi
[ $bad -eq 0 ] && echo "The cache files match the extractor, the overrides and the index."
exit $bad
SH

# Folders are listed as one line (a used checkout has thousands of files in .next).
state() { git status --porcelain --ignored --untracked-files=normal | grep -vE '^!! node_modules/$' ; }

# ---- the steps ----------------------------------------------------------------

state >"$tmp/state-before"

step deps node "$tmp/deps.js"
if [ "${results[0]}" != PASS ]; then
  summary
  exit 1
fi

TSX=./node_modules/.bin/tsx
step typecheck ./node_modules/.bin/tsc --noEmit --tsBuildInfoFile "$tmp/tsbuildinfo"
step lint bash "$tmp/lint.sh"
step lint-ratchet bash "$tmp/lint-ratchet.sh"
for c in boost-messages boostr-notes streams hls-rewrite user-agent feed-fetch payee-refresh feed-validator media-proxy wallet-store; do
  step "$c" bash "$tmp/check.sh" "$c" "$blocked" "$tmp/report.js" "$tmp/$c.out" "$TSX" "scripts/check-$c.ts"
done
step relay-publish bash "$tmp/check.sh" relay-publish "$blocked" "$tmp/report.js" "$tmp/relay-publish.out" \
  node --experimental-strip-types --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/check-relay-publish.mjs
# csp: the page Content-Security-Policy (docs/csp.md): lib/csp.ts, the middleware matcher and order, and
# the nonce in app/layout.tsx. Same rules as the check scripts of steps 4-13.
step csp bash "$tmp/check.sh" csp "$blocked" "$tmp/report.js" "$tmp/csp.out" "$TSX" scripts/check-csp.ts
step dates bash "$tmp/dates.sh" "$tmp/dates"
step shell bash -c 'bash -n checks.sh && bash -n scripts/security-smoke.sh && echo "bash -n: checks.sh, scripts/security-smoke.sh"'

state >"$tmp/state-after"
step clean bash -c 'if diff "$1" "$2"; then echo "No step wrote into the worktree."; else echo "A step changed the worktree (< before, > after)."; exit 1; fi' _ \
  "$tmp/state-before" "$tmp/state-after"

summary
exit $?
