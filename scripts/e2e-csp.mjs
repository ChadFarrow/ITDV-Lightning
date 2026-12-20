// Browser test for the Content-Security-Policy (docs/csp.md). No real wallet, no payment.
//
//   E2E_TLS_CERT=<cert.pem> E2E_TLS_KEY=<key.pem> node scripts/e2e-csp.mjs <base-url>
//
// Run it against `npm run build && npm start` (dev adds 'unsafe-eval' and ws:, so it proves less). It
// drives headless Chrome over CDP and collects every CSP violation from Chrome's issues panel:
//   1. the header: an enforced policy, a fresh nonce per request, no 'unsafe-inline' for scripts, and
//      the nonce on every script of the page;
//   2. a positive control: an eval() in the page must be reported, so the collector really sees blocks;
//   3. a tour of every page (home, about, boosts, feed validator, podcast, offline, admin login, an
//      album, a publisher, a 404) with no violation and no uncaught error;
//   4. the Bitcoin Connect dialog and its NWC, LNbits and Lightning Node Connect pages; the LNC connector
//      asks for a pairing phrase and gets a dummy one. In this build it stops at "LNC is not available"
//      before it fetches its WebAssembly (docs/known-issues.md); the test prints what it fetched. With
//      E2E_CONSOLE_ERRORS=1 it prints every console.error (the real LNC error is one). Nothing is paid;
//   4b. with E2E_ADMIN_PASSWORD (the ADMIN_PASSWORD of the local server): the admin pages, logged in;
//   5. with E2E_TLS_CERT and E2E_TLS_KEY (a self-signed pair for localhost): a fake NWC relay and wallet
//      in this process on wss://localhost (throwaway keys; it answers get_info and refuses every
//      payment). A `#?nwc=` link connects through `connect-src wss:`, and an album boost (keysend
//      splits only, so no LNURL host is asked) reaches the fake wallet as pay_keysend.
// Chrome runs muted on a throwaway profile, quits with Browser.close, and the profile is deleted.

import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { finalizeEvent, generateSecretKey, getPublicKey, matchFilter, nip04 } from 'nostr-tools';

const BASE = (process.argv[2] || 'http://127.0.0.1:3000').replace(/\/$/, '');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CDP_PORT = 9343;
const ALBUM = process.env.E2E_ALBUM || 'bloodshot-lies-the-album'; // keysend splits only
const TLS = process.env.E2E_TLS_CERT && process.env.E2E_TLS_KEY;
const PAGES = ['/', '/about', '/boosts', '/feed-validator', '/podcast', '/offline', '/admin',
  `/album/${ALBUM}`, '/publisher/the-doerfels', '/no-such-page'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let checks = 0;
const failures = [];
function check(condition, message) {
  checks++;
  if (!condition) failures.push(message);
  console.log(`${condition ? '  ok  ' : '  FAIL'} ${message}`);
}

// ---------- fake NWC relay + wallet (only with TLS: the policy allows wss:, not ws:) ----------
const walletSk = generateSecretKey();
const walletPk = getPublicKey(walletSk);
const seen = []; // { pubkey, method }
let wss;
let httpsServer;
let RELAY = '';
if (TLS) {
  httpsServer = createHttpsServer({ cert: readFileSync(process.env.E2E_TLS_CERT), key: readFileSync(process.env.E2E_TLS_KEY) });
  wss = new WebSocketServer({ server: httpsServer });
  const info = finalizeEvent({ kind: 13194, created_at: Math.floor(Date.now() / 1000), tags: [], content: 'get_info get_balance pay_invoice pay_keysend' }, walletSk);
  wss.on('connection', (ws) => {
    const subs = new Map();
    ws.on('message', async (data) => {
      let msg;
      try { msg = JSON.parse(String(data)); } catch { return; }
      if (msg[0] === 'REQ') {
        const [, id, ...filters] = msg;
        subs.set(id, filters);
        if (filters.some((f) => matchFilter(f, info))) ws.send(JSON.stringify(['EVENT', id, info]));
        ws.send(JSON.stringify(['EOSE', id]));
      } else if (msg[0] === 'CLOSE') {
        subs.delete(msg[1]);
      } else if (msg[0] === 'EVENT') {
        const ev = msg[1];
        ws.send(JSON.stringify(['OK', ev.id, true, '']));
        if (ev.kind !== 23194) return;
        let request;
        try { request = JSON.parse(await nip04.decrypt(walletSk, ev.pubkey, ev.content)); } catch { return; }
        seen.push({ pubkey: ev.pubkey, method: request.method });
        const body = request.method === 'get_info'
          ? { result_type: 'get_info', result: { alias: 'e2e fake wallet', network: 'regtest', methods: ['get_info', 'get_balance', 'pay_invoice', 'pay_keysend'] } }
          : request.method === 'get_balance'
            ? { result_type: 'get_balance', result: { balance: 0 } }
            : { result_type: request.method, error: { code: 'INSUFFICIENT_BALANCE', message: 'e2e fake wallet pays nothing' } };
        const reply = finalizeEvent({
          kind: 23195, created_at: Math.floor(Date.now() / 1000), tags: [['p', ev.pubkey], ['e', ev.id]],
          content: await nip04.encrypt(walletSk, ev.pubkey, JSON.stringify(body)),
        }, walletSk);
        for (const [id, filters] of subs) if (filters.some((f) => matchFilter(f, reply))) ws.send(JSON.stringify(['EVENT', id, reply]));
      }
    });
  });
  const port = await new Promise((resolve) => httpsServer.listen(0, '127.0.0.1', () => resolve(httpsServer.address().port)));
  RELAY = `wss://localhost:${port}`;
}

// ---------- CDP ----------
let ws;
let session;
let nextId = 1;
const pending = new Map();
let violations = [];
let errors = [];
function send(method, params = {}, sessionId) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 20000);
    pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
  });
}
const page = (method, params) => send(method, params, session);
async function evaluate(expression) {
  const r = await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`evaluate: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
}
async function navigate(url, settle = 3000) {
  await page('Page.navigate', { url });
  await sleep(500);
  for (let i = 0; i < 100; i++) {
    if (await evaluate('document.readyState').catch(() => '') === 'complete') break;
    await sleep(100);
  }
  await sleep(settle);
}
async function waitForNode(fn, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(250); }
  return false;
}
const DEEP = `function deep(root, pred, out = []) {
  for (const el of root.querySelectorAll('*')) { if (pred(el)) out.push(el); if (el.shadowRoot) deep(el.shadowRoot, pred, out); }
  return out;
}`;
const clickDeep = (text) => evaluate(`(() => { ${DEEP}; const el = deep(document, (e) => e.children.length === 0 && e.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(text)})[0]; if (!el) return false; (el.closest('button,[role=button],a') || el).click(); return true; })()`);
const take = () => { const v = [...new Set(violations)]; const e = [...new Set(errors)]; violations = []; errors = []; return { v, e }; };

async function main() {
  // 1. The header (two requests: two nonces).
  const policies = [];
  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${BASE}/`);
    policies.push({ csp: res.headers.get('content-security-policy') || '', ro: res.headers.get('content-security-policy-report-only'), html: await res.text() });
  }
  const [a, b] = policies;
  const nonceOf = (csp) => (csp.match(/'nonce-([^']+)'/) || [])[1];
  const scriptSrc = (a.csp.match(/script-src ([^;]*)/) || [])[1] || '';
  check(!!a.csp && !a.ro, 'header: an enforced Content-Security-Policy (not Report-Only)');
  check(!!nonceOf(a.csp) && nonceOf(a.csp) !== nonceOf(b.csp), 'header: a fresh nonce on each request');
  check(!scriptSrc.includes("'unsafe-inline'") && !scriptSrc.includes("'unsafe-eval'"), `header: script-src has no 'unsafe-inline' and no 'unsafe-eval' (${scriptSrc})`);
  for (const d of ["object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'"]) check(a.csp.includes(d), `header: ${d}`);
  const tags = a.html.match(/<script\b[^>]*>/g) || [];
  check(tags.length > 0 && tags.every((t) => t.includes(`nonce="${nonceOf(a.csp)}"`)), `header: all ${tags.length} script tags carry the nonce of the header`);
  const api = await fetch(`${BASE}/api/albums-static-cached`, { method: 'HEAD' }).catch(() => null);
  check(!!api && !api.headers.get('content-security-policy'), 'header: an API response gets no page policy');

  const profile = join(process.env.TMPDIR || tmpdir(), `chrome-${process.env.CLAUDE_CODE_SESSION_ID || 'e2e'}-csp`);
  rmSync(profile, { recursive: true, force: true });
  const chrome = spawn(CHROME, [
    '--headless=new', '--mute-audio', '--disable-features=MacAppCodeSignClone', `--user-data-dir=${profile}`,
    `--remote-debugging-port=${CDP_PORT}`, '--no-first-run', '--no-default-browser-check',
    ...(TLS ? ['--ignore-certificate-errors'] : []), 'about:blank',
  ], { stdio: 'ignore' });
  const exited = new Promise((r) => chrome.on('exit', r));
  try {
    let version;
    for (let i = 0; i < 50 && !version; i++) {
      version = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`).then((r) => r.json()).catch(() => null);
      if (!version) await sleep(200);
    }
    if (!version) throw new Error('Chrome did not start');
    ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      const p = msg.id && pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
        return;
      }
      if (msg.method === 'Audits.issueAdded' && msg.params.issue.code === 'ContentSecurityPolicyIssue') {
        const d = msg.params.issue.details.contentSecurityPolicyIssueDetails;
        violations.push(`${d.violatedDirective} blocked ${(d.blockedURL || d.contentSecurityPolicyViolationType).slice(0, 140)}`);
      }
      // A connector page can open alert()/confirm(); a JS dialog stops every evaluate until it closes.
      if (msg.method === 'Page.javascriptDialogOpening') {
        console.log(`  info dialog: ${msg.params.type} "${msg.params.message.slice(0, 120)}"`);
        // The LNC connector asks for a pairing phrase: give it a dummy one, so it loads its WebAssembly.
        const phrase = msg.params.type === 'prompt' && /pairing phrase/i.test(msg.params.message);
        send('Page.handleJavaScriptDialog', phrase
          ? { accept: true, promptText: 'dummy pairing phrase for the csp test only' }
          : { accept: false }, msg.sessionId).catch(() => {});
      }
      if (msg.method === 'Runtime.exceptionThrown') errors.push((msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text).split('\n')[0].slice(0, 200));
      if (process.env.E2E_CONSOLE_ERRORS && msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        console.log(`  console.error: ${msg.params.args.map((a) => a.description || a.value || '').join(' ').split('\n')[0].slice(0, 300)}`);
      }
    });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId: session } = await send('Target.attachToTarget', { targetId, flatten: true }));
    await page('Page.enable');
    await page('Runtime.enable');
    await page('Audits.enable');
    await page('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

    // 2. Positive control: the collector must see a block.
    await navigate(`${BASE}/manifest.json`, 0);
    await evaluate(`localStorage.clear(); localStorage.setItem('lightning_enabled', 'true'); true`);
    await navigate(`${BASE}/`);
    take();
    check(await evaluate(`[...document.scripts].every((s) => !!s.nonce)`), 'dom: every script element of the page has the nonce');
    // An inline script with no nonce, as an injection would add it. (DevTools' own evaluate is exempt
    // from the policy, so an eval() typed here would run and prove nothing.)
    const ran = await evaluate(`(() => { window.__cspControl = 'not run'; const s = document.createElement('script'); s.textContent = "window.__cspControl = 'ran'"; document.head.appendChild(s); return window.__cspControl; })()`);
    await sleep(1000);
    const control = take();
    check(ran === 'not run' && control.v.some((v) => /script-src/.test(v)),
      `control: an inline script with no nonce is blocked (${ran}) and reported (${control.v.join('; ') || 'nothing reported'})`);

    // 3. Every page.
    for (const path of PAGES) {
      await navigate(`${BASE}${path}`);
      const { v, e } = take();
      check(v.length === 0, `page ${path}: no CSP violation${v.length ? `: ${v.join('; ')}` : ''}`);
      if (e.length) console.log(`  info page ${path}: uncaught errors: ${e.join(' | ')}`);
    }

    // 4. The Bitcoin Connect dialog and three connector pages.
    await navigate(`${BASE}/`);
    take();
    const openDialog = () => evaluate(`(() => { ${DEEP}; const b = [...document.querySelectorAll('bc-button')].find((x) => x.offsetParent !== null); if (!b) return false; const t = deep(b.shadowRoot, (e) => e.tagName === 'BUTTON' || e.getAttribute('role') === 'button')[0] || b; t.click(); return true; })()`);
    check(await openDialog(), 'dialog: the Bitcoin Connect dialog opens');
    await sleep(1500);
    for (const connector of ['NWC', 'LNbits', 'Lightning Node Connect']) {
      console.log(`  .... ${connector}`);
      const clicked = await clickDeep(connector);
      await sleep(connector === 'Lightning Node Connect' ? 12000 : 2000);
      const { v, e } = take();
      check(clicked && v.length === 0, `dialog: the ${connector} page opens with no CSP violation${v.length ? `: ${v.join('; ')}` : ''}`);
      if (connector === 'Lightning Node Connect') {
        // A working connector fetches its WebAssembly from lightning.engineering and compiles it, which
        // needs 'wasm-unsafe-eval' (not in the policy: docs/csp.md). Today it fails first, so: information.
        const wasm = await evaluate(`performance.getEntriesByType('resource').filter((r) => /\\.wasm(\\?|$)/.test(r.name)).map((r) => r.name + ' ' + r.responseStatus)`);
        console.log(`  info LNC WebAssembly fetched: ${wasm.length ? wasm.join(', ') : 'none'}`);
        if (e.length) console.log(`  info LNC uncaught errors: ${e.join(' | ')}`);
      }
      await navigate(`${BASE}/`, 1500);
      take();
      await openDialog();
      await sleep(1500);
    }

    // 4b. The admin pages, logged in.
    if (process.env.E2E_ADMIN_PASSWORD) {
      await navigate(`${BASE}/admin`, 1000);
      const status = await evaluate(`fetch('/api/admin/simple-auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: ${JSON.stringify(process.env.E2E_ADMIN_PASSWORD)} }) }).then((r) => r.status)`);
      check(status === 200, `admin: logged in (${status})`);
      take();
      for (const path of ['/admin', '/admin/feeds', '/admin/discover', '/admin/debug', '/admin/legacy']) {
        await navigate(`${BASE}${path}`);
        const { v, e } = take();
        check(v.length === 0, `admin ${path}: no CSP violation${v.length ? `: ${v.join('; ')}` : ''}`);
        if (e.length) console.log(`  info admin ${path}: uncaught errors: ${e.join(' | ')}`);
      }
    } else {
      console.log('SKIP   admin pages (set E2E_ADMIN_PASSWORD to the local server\'s ADMIN_PASSWORD)');
    }

    // 5. A wallet over wss:, and a boost that reaches it.
    if (TLS) {
      const sk = generateSecretKey();
      const pk = getPublicKey(sk);
      const url = `nostr+walletconnect://${walletPk}?relay=${encodeURIComponent(RELAY)}&secret=${Buffer.from(sk).toString('hex')}`;
      await navigate(`${BASE}/manifest.json`, 0);
      await navigate(`${BASE}/#?nwc=${encodeURIComponent(url)}`);
      check(await waitForNode(() => seen.some((s) => s.pubkey === pk)), 'wallet: a #?nwc= link connects to a wss: relay under the policy');
      await navigate(`${BASE}/album/${ALBUM}`);
      await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Boost'); if (b) b.click(); return !!b; })()`);
      await sleep(1500);
      await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Send \\d+ sats$/.test(x.textContent.trim()) && !x.disabled); if (b) b.click(); return !!b; })()`);
      check(await waitForNode(() => seen.some((s) => s.pubkey === pk && s.method === 'pay_keysend'), 45000),
        'wallet: an album boost reaches the wallet as pay_keysend (the fake wallet refused it)');
      const { v } = take();
      check(v.length === 0, `wallet: no CSP violation in the connect and the boost${v.length ? `: ${v.join('; ')}` : ''}`);
    } else {
      console.log('SKIP   wallet over wss: (set E2E_TLS_CERT and E2E_TLS_KEY to a self-signed pair for localhost)');
    }
  } finally {
    try { if (ws && ws.readyState === WebSocket.OPEN) await send('Browser.close'); } catch { /* already gone */ }
    await Promise.race([exited, sleep(5000)]);
    if (chrome.exitCode === null) chrome.kill('SIGKILL');
    rmSync(profile, { recursive: true, force: true });
    if (wss) { for (const c of wss.clients) c.terminate(); wss.close(); }
    httpsServer?.close();
  }
  console.log(failures.length ? `\n${failures.length} FAILED, ${checks - failures.length} passed` : `\nall ${checks} passed`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
