// Assertions for the page Content-Security-Policy (docs/csp.md): lib/csp.ts, the matcher and the order
// of middleware.ts, and the nonce in app/layout.tsx. Offline; the browser side is scripts/e2e-csp.mjs
// and the header side is scripts/security-smoke.sh.
//
//   npx tsx scripts/check-csp.ts

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { contentSecurityPolicy, newNonce } from '../lib/csp';
import { config as middlewareConfig } from '../middleware';

let bad = 0;
let passed = 0;
const out = (m: string) => process.stdout.write(m + '\n');
const check = (cond: boolean, m: string) => {
  if (cond) { out('ok     ' + m); passed++; } else { out('FAIL   ' + m); bad++; }
};
const root = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
const directive = (policy: string, name: string) =>
  policy.split(';').map((d) => d.trim()).find((d) => d === name || d.startsWith(name + ' ')) ?? '';
const sources = (policy: string, name: string) => directive(policy, name).split(/\s+/).slice(1);

// --- 1. the policy -------------------------------------------------------------
const prod = contentSecurityPolicy('TESTNONCE');
const script = sources(prod, 'script-src');
check(script.includes("'self'") && script.includes("'nonce-TESTNONCE'"), `script-src: 'self' and the nonce (${script.join(' ')})`);
check(!script.includes("'unsafe-inline'"), "script-src: no 'unsafe-inline' (an injected inline script or javascript: link would run)");
check(!script.includes("'unsafe-eval'"), "script-src: no 'unsafe-eval' in production");
check(script.length === 2, `script-src: only 'self' and the nonce in production (a new source needs a test in e2e-csp.mjs and this line)`);
check(!script.includes("'strict-dynamic'"), "script-src: no 'strict-dynamic' (it would drop 'self', which loads Next's chunks)");
check(!script.some((s) => /^https?:/.test(s) || s === '*' || s === 'https:' || s === 'data:'), 'script-src: no host, scheme or wildcard source');
for (const [name, want] of [['default-src', "'self'"], ['object-src', "'none'"], ['base-uri', "'self'"],
  ['form-action', "'self'"], ['frame-ancestors', "'none'"]] as const) {
  check(sources(prod, name).join(' ') === want, `${name} ${want}`);
}
const connect = sources(prod, 'connect-src');
check(connect.includes('https:') && connect.includes('wss:'), 'connect-src: https: and wss: (any NWC relay, LNURL host, Podcast Index, feeds)');
check(!connect.includes('ws:') && !connect.includes('http:'), 'connect-src: no plain ws: or http: in production');
check(sources(prod, 'worker-src').includes('blob:'), 'worker-src: blob: (hls.js, canvas-confetti)');
check(!/report-only/i.test(prod), 'the policy is one enforced header value');
const dev = contentSecurityPolicy('TESTNONCE', true);
check(sources(dev, 'script-src').includes("'unsafe-eval'") && sources(dev, 'connect-src').includes('ws:'),
  "dev adds 'unsafe-eval' (React dev) and ws: (hot reload), and only dev");

// --- 2. the nonce --------------------------------------------------------------
const nonces = new Set(Array.from({ length: 200 }, () => newNonce()));
check(nonces.size === 200, 'newNonce: 200 calls give 200 different nonces');
check(Array.from(nonces).every((n) => /^[A-Za-z0-9+/]{22}==$/.test(n)), 'newNonce: base64 of 16 random bytes');

// --- 3. the matcher ------------------------------------------------------------
// Next turns the matcher into regular expressions with this function at build time.
const require = createRequire(__filename);
const { getMiddlewareMatchers } = require('next/dist/build/analysis/get-page-static-info') as {
  getMiddlewareMatchers: (matcher: unknown, nextConfig: object) => { regexp: string; originalSource: string }[];
};
const matchers = getMiddlewareMatchers(middlewareConfig.matcher, {});
const runs = (p: string) => matchers.some((m) => new RegExp(m.regexp).test(p));
for (const p of ['/', '/about', '/boosts', '/feed-validator', '/admin', '/admin/feeds', '/album/bloodshot-lies-the-album',
  '/publisher/the-doerfels', '/no-such-page', '/api/admin', '/api/admin/feeds']) {
  check(runs(p), `middleware runs on ${p}`);
}
for (const p of ['/api/albums-static-cached', '/api/proxy-image', '/api/nostr/publish', '/_next/static/chunks/main.js',
  '/_next/image', '/manifest.json', '/sw.js', '/favicon.ico', '/logo.png']) {
  check(!runs(p), `middleware does not run on ${p}`);
}

// --- 4. source pins --------------------------------------------------------------
const mw = read('middleware.ts');
const body = mw.slice(mw.indexOf('export async function middleware'));
const adminAt = body.indexOf('adminGuard(request)');
const cspAt = body.indexOf('withContentSecurityPolicy(request)');
check(adminAt > 0 && cspAt > adminAt, 'middleware: the /api/admin guard runs first, the page policy after it');
check(/pathname === '\/api' \|\| pathname\.startsWith\('\/api\/'\)\)\s*\{\s*(\/\/[^\n]*\n\s*)*return adminGuard\(request\)/.test(body),
  'middleware: every /api path that reaches it goes to the guard (fail closed), never to the page branch');
check(/requestHeaders\.set\('Content-Security-Policy', policy\)/.test(mw) && /response\.headers\.set\('Content-Security-Policy', policy\)/.test(mw),
  'middleware: the policy goes on the request (Next reads the nonce there) and on the response');
check(!/Report-Only/i.test(mw + read('next.config.js')), 'no Report-Only policy in middleware.ts or next.config.js');
const layout = read('app/layout.tsx');
check(/\(await headers\(\)\)\.get\('x-nonce'\)/.test(layout), "layout: reads the nonce with headers() (every page renders per request, so Next can set it)");
check(/<script[^>]*\bnonce=\{nonce\}/.test(layout), 'layout: its inline script carries the nonce');
check(!/export const dynamic\s*=\s*['"]force-static['"]/.test(layout), 'layout: not forced static (a static page has no nonce)');

out(bad ? `${bad} FAILED, ${passed} passed` : `all ${passed} passed`);
process.exit(bad ? 1 : 0);
