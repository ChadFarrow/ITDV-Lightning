// Browser test for the wallet secrets at rest (docs/wallet-storage.md). No real wallet, no payment.
//
//   node scripts/e2e-wallet-storage.mjs <base-url> [--pay]
//
// Run it against `npm run build && npm start` (the base URL of that server). It starts a fake NWC
// relay and wallet in this process (throwaway keys; it answers get_info and refuses every payment)
// on ws://127.0.0.1, or on wss:// with E2E_TLS_CERT and E2E_TLS_KEY (a self-signed pair; Chrome then
// runs with --ignore-certificate-errors), so a Content-Security-Policy with `connect-src wss:` lets it
// through. Then it drives headless Chrome over CDP:
//   1. migration: a plain `bc:config` and `nwc_connection_string` (the old storage) are moved into
//      IndexedDB as AES-GCM ciphertext under a non-extractable key, the plain copies are deleted, and
//      Bitcoin Connect connects with the decrypted config (the relay sees its key);
//   2. reload: still connected, localStorage still clean;
//   3. the dialog shows the budget and revoke hint (desktop and phone width), and a disconnect there
//      deletes both stored secrets;
//   4. a new connect (the `#nwc=` link) is stored encrypted, never in plain text, and survives a reload;
//   5. an old tab writes a plain `bc:config` again: the next load moves the newer value in; then a
//      `#?nwc=` link from someone else does not replace the saved wallet;
//   6. with --pay: an album boost takes the NWC path with the decrypted URL (the fake wallet receives
//      pay_keysend from the stored key and refuses it). Nothing leaves this machine but page loads.
// It collects console errors and Content-Security-Policy violations and prints them. Chrome runs muted
// on a throwaway profile, quits with Browser.close, and the profile is deleted.

import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { finalizeEvent, generateSecretKey, getPublicKey, matchFilter, nip04 } from 'nostr-tools';

const BASE = process.argv[2] || 'http://127.0.0.1:3456';
const PAY = process.argv.includes('--pay');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CDP_PORT = 9341;
const ALBUM = process.env.E2E_ALBUM || 'bloodshot-lies-the-album'; // keysend splits only: no LNURL host is asked
const TLS = process.env.E2E_TLS_CERT && process.env.E2E_TLS_KEY;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let checks = 0;
const failures = [];
function check(condition, message) {
  checks++;
  if (!condition) failures.push(message);
  console.log(`${condition ? '  ok  ' : '  FAIL'} ${message}`);
}

// ---------- fake relay + wallet ----------
const walletSk = generateSecretKey();
const walletPk = getPublicKey(walletSk);
const seen = []; // { pubkey, kind, method }
const reqs = []; // filters of each REQ
const sockets = new Set();
const httpsServer = TLS ? createHttpsServer({ cert: readFileSync(process.env.E2E_TLS_CERT), key: readFileSync(process.env.E2E_TLS_KEY) }) : null;
const wss = TLS ? new WebSocketServer({ server: httpsServer }) : new WebSocketServer({ host: '127.0.0.1', port: 0 });
const infoEvent = finalizeEvent({ kind: 13194, created_at: Math.floor(Date.now() / 1000), tags: [], content: 'get_info get_balance pay_invoice pay_keysend' }, walletSk);

wss.on('connection', (ws) => {
  sockets.add(ws);
  const subs = new Map();
  const deliver = (event) => {
    for (const [id, filters] of subs) if (filters.some((f) => matchFilter(f, event))) ws.send(JSON.stringify(['EVENT', id, event]));
  };
  ws.on('close', () => sockets.delete(ws));
  ws.on('message', async (data) => {
    let msg;
    try { msg = JSON.parse(String(data)); } catch { return; }
    if (msg[0] === 'REQ') {
      const [, id, ...filters] = msg;
      subs.set(id, filters);
      reqs.push(filters);
      if (filters.some((f) => matchFilter(f, infoEvent))) ws.send(JSON.stringify(['EVENT', id, infoEvent]));
      ws.send(JSON.stringify(['EOSE', id]));
    } else if (msg[0] === 'CLOSE') {
      subs.delete(msg[1]);
    } else if (msg[0] === 'EVENT') {
      const ev = msg[1];
      ws.send(JSON.stringify(['OK', ev.id, true, '']));
      if (ev.kind !== 23194) return;
      let request;
      try { request = JSON.parse(await nip04.decrypt(walletSk, ev.pubkey, ev.content)); } catch { return; }
      seen.push({ pubkey: ev.pubkey, kind: ev.kind, method: request.method });
      let body;
      if (request.method === 'get_info') {
        body = { result_type: 'get_info', result: { alias: 'e2e fake wallet', network: 'regtest', methods: ['get_info', 'get_balance', 'pay_invoice', 'pay_keysend'] } };
      } else if (request.method === 'get_balance') {
        body = { result_type: 'get_balance', result: { balance: 0 } };
      } else {
        body = { result_type: request.method, error: { code: 'INSUFFICIENT_BALANCE', message: 'e2e fake wallet pays nothing' } };
      }
      const reply = finalizeEvent({
        kind: 23195, created_at: Math.floor(Date.now() / 1000),
        tags: [['p', ev.pubkey], ['e', ev.id]],
        content: await nip04.encrypt(walletSk, ev.pubkey, JSON.stringify(body)),
      }, walletSk);
      deliver(reply);
    }
  });
});

const relayPort = await new Promise((resolve) => {
  if (httpsServer) httpsServer.listen(0, '127.0.0.1', () => resolve(httpsServer.address().port));
  else wss.on('listening', () => resolve(wss.address().port));
});
const RELAY = TLS ? `wss://localhost:${relayPort}` : `ws://127.0.0.1:${relayPort}`;

function newConnection() {
  const sk = generateSecretKey();
  const url = `nostr+walletconnect://${walletPk}?relay=${encodeURIComponent(RELAY)}&secret=${Buffer.from(sk).toString('hex')}`;
  return { url, pubkey: getPublicKey(sk), secretHex: Buffer.from(sk).toString('hex') };
}
const bcConfigOf = (url) => JSON.stringify({ connectorName: 'NWC', connectorType: 'nwc.generic', nwcUrl: url });
const relaySaw = (pubkey) => seen.some((s) => s.pubkey === pubkey) || reqs.some((fs) => fs.some((f) => (f['#p'] || []).includes(pubkey) || (f.authors || []).includes(pubkey)));

// ---------- CDP ----------
let ws;
let session;
let nextId = 1;
const pending = new Map();
const consoleErrors = [];
const cspViolations = [];
function send(method, params = {}, sessionId) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
const page = (method, params) => send(method, params, session);
async function evaluate(expression) {
  const r = await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`evaluate: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
}
async function navigate(url) {
  await page('Page.navigate', { url });
  await sleep(500);
  for (let i = 0; i < 100; i++) {
    if (await evaluate('document.readyState').catch(() => '') === 'complete') return;
    await sleep(100);
  }
}
async function waitFor(expression, what, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await evaluate(expression).catch(() => false)) return true;
    await sleep(250);
  }
  console.log(`  .... timed out waiting for ${what}`);
  return false;
}
async function waitForNode(fn, what, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(250); }
  console.log(`  .... timed out waiting for ${what}`);
  return false;
}
async function setViewport(width, height, mobile) {
  await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 3 : 1, mobile });
}
async function screenshot(file) {
  const { data } = await page('Page.captureScreenshot', { format: 'png' });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`  shot ${file}`);
}

// In-page helpers: read the store the way the app does, and walk shadow roots.
const READ_STORE = `(async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('itdv-wallet'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  if (!db.objectStoreNames.contains('secrets')) { db.close(); return { empty: true }; }
  const get = (k) => new Promise((res, rej) => { const r = db.transaction('secrets').objectStore('secrets').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const [wrap, bc, nwc] = [await get('wrap'), await get('bc-config'), await get('nwc')];
  db.close();
  const open = async (s) => s ? new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: s.iv }, wrap, s.ct)) : null;
  const raw = (s) => s ? Array.from(new Uint8Array(s.ct)).map((b) => String.fromCharCode(b)).join('') : '';
  let exportable = true;
  try { await crypto.subtle.exportKey('raw', wrap); } catch { exportable = false; }
  return {
    wrapExtractable: wrap ? wrap.extractable : null, exportable,
    bcIvLen: bc ? bc.iv.length : 0, bcPlain: await open(bc), bcRaw: raw(bc),
    nwcIvLen: nwc ? nwc.iv.length : 0, nwcPlain: await open(nwc), nwcRaw: raw(nwc),
  };
})()`;
const DEEP = `function deep(root, pred, out = []) {
  for (const el of root.querySelectorAll('*')) { if (pred(el)) out.push(el); if (el.shadowRoot) deep(el.shadowRoot, pred, out); }
  return out;
}`;
const PLAIN = `JSON.stringify({ bc: localStorage.getItem('bc:config'), nwc: localStorage.getItem('nwc_connection_string') })`;

async function main() {
  const profile = join(process.env.TMPDIR || tmpdir(), `chrome-${process.env.CLAUDE_CODE_SESSION_ID || 'e2e'}-wallet`);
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
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
      }
      if (msg.method === 'Runtime.exceptionThrown') consoleErrors.push(`exception: ${(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text).slice(0, 300)}`);
      if (msg.method === 'Log.entryAdded' && /Content Security Policy|Refused to/i.test(msg.params.entry.text)) cspViolations.push(msg.params.entry.text.slice(0, 400));
      if (msg.method === 'Audits.issueAdded' && msg.params.issue.code === 'ContentSecurityPolicyIssue') {
        const d = msg.params.issue.details.contentSecurityPolicyIssueDetails;
        cspViolations.push(`${d.violatedDirective} blocked ${d.blockedURL || d.contentSecurityPolicyViolationType}`);
      }
    });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId: session } = await send('Target.attachToTarget', { targetId, flatten: true }));
    await page('Page.enable');
    await page('Runtime.enable');
    await page('Log.enable');
    await page('Audits.enable');
    await setViewport(1280, 800, false);

    // 1. Migration from the old plain storage.
    const first = newConnection();
    await navigate(`${BASE}/manifest.json`);
    await evaluate(`(async () => {
      localStorage.clear();
      await new Promise((r) => { const q = indexedDB.deleteDatabase('itdv-wallet'); q.onsuccess = q.onerror = q.onblocked = () => r(); });
      localStorage.setItem('lightning_enabled', 'true');
      localStorage.setItem('bc:config', ${JSON.stringify(bcConfigOf(first.url))});
      localStorage.setItem('nwc_connection_string', ${JSON.stringify(first.url)});
      return true;
    })()`);
    await navigate(`${BASE}/`);
    await waitFor(`localStorage.getItem('bc:config') === null && localStorage.getItem('nwc_connection_string') === null`, 'the plain copies to go');
    const plain1 = JSON.parse(await evaluate(PLAIN));
    check(plain1.bc === null && plain1.nwc === null, 'migrate: the plain bc:config and nwc_connection_string are deleted');
    const store1 = await evaluate(READ_STORE);
    check(store1.wrapExtractable === false && store1.exportable === false, 'migrate: the wrap key is non-extractable');
    check(store1.bcIvLen === 12 && store1.bcPlain === bcConfigOf(first.url), 'migrate: bc-config is stored and decrypts to the old value');
    check(store1.nwcIvLen === 12 && store1.nwcPlain === first.url, 'migrate: nwc is stored and decrypts to the old value');
    check(!store1.bcRaw.includes('walletconnect') && !store1.bcRaw.includes(first.secretHex.slice(0, 16)), 'migrate: the stored bytes are not the plain string');
    check(await waitForNode(() => relaySaw(first.pubkey), 'the relay to see the restored key'), 'migrate: Bitcoin Connect connects with the decrypted config (the relay sees its key)');
    const allKeys = await evaluate('JSON.stringify(Object.keys(localStorage))');
    check(!/walletconnect|bc:config|nwc_connection/.test(await evaluate('JSON.stringify(Object.entries(localStorage))')), `migrate: no wallet secret anywhere in localStorage (${allKeys})`);

    // 2. Reload: still connected.
    const before = seen.length + reqs.length;
    await navigate(`${BASE}/`);
    check(await waitForNode(() => seen.length + reqs.length > before && relaySaw(first.pubkey), 'a new relay request after reload'), 'reload: the saved wallet connects again');
    check(JSON.parse(await evaluate(PLAIN)).bc === null, 'reload: still no plain bc:config');
    const bcText = await evaluate(`(() => { ${DEEP}; const b = document.querySelector('bc-button'); return b ? deep(b.shadowRoot || b, () => true).map((e) => e.textContent).join(' ').replace(/\\s+/g, ' ').slice(0, 120) : 'no bc-button'; })()`);
    console.log(`  info bc-button text: ${bcText}`);

    // 3. The dialog: the hint, then a disconnect.
    const openDialog = async () => {
      await evaluate(`(() => { ${DEEP}; const b = [...document.querySelectorAll('bc-button')].find((x) => x.offsetParent !== null); const t = deep(b.shadowRoot, (e) => e.tagName === 'BUTTON' || e.getAttribute('role') === 'button')[0] || b; t.click(); return true; })()`);
      const shown = await waitFor(`!!document.querySelector('p[role=note]') && document.querySelector('p[role=note]').textContent.includes('small budget')`, 'the hint');
      await sleep(800); // the dialog fades in
      return shown;
    };
    check(await openDialog(), 'dialog: the budget and revoke hint shows while the dialog is open');
    check(await evaluate(`document.querySelectorAll('p[role=note]').length`) === 1, 'dialog: exactly one hint (the hidden header copy shows none)');
    const hintBox = await evaluate(`(() => { const r = document.querySelector('p[role=note]').getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, width: innerWidth }; })()`);
    check(hintBox.top >= 0 && hintBox.left >= 0 && hintBox.right <= hintBox.width, `dialog: the hint is inside the viewport (${JSON.stringify(hintBox)})`);
    await screenshot(join(process.env.E2E_SHOTS || tmpdir(), 'home-connected-desktop.png'));
    const clicked = await evaluate(`(() => { ${DEEP}; const els = deep(document, (e) => /^\\s*Disconnect\\s*$/i.test(e.textContent || '') && e.children.length === 0); const el = els[0]; if (!el) return false; (el.closest('button') || el).click(); return true; })()`);
    check(clicked, 'dialog: the first open after a page load shows Disconnect (not the self-closing "Connected!" page), and it was clicked');
    await waitFor(`(${READ_STORE}).then((s) => !s.bcPlain && !s.nwcPlain)`, 'both secrets to be deleted');
    const store3 = await evaluate(READ_STORE);
    check(store3.bcPlain === null && store3.nwcPlain === null, 'disconnect: both stored secrets are deleted');
    check(await waitFor(`!document.querySelector('p[role=note]')`, 'the hint to go', 5000), 'disconnect: the hint goes with the dialog');

    // No wallet: the dialog shows the connector list, with the hint (desktop, then phone width).
    await navigate(`${BASE}/`);
    await sleep(1500);
    check(await openDialog(), 'no wallet: the hint shows above the connector list');
    await screenshot(join(process.env.E2E_SHOTS || tmpdir(), 'home-desktop.png'));

    // Phone width: the hint fits, no horizontal overflow.
    await setViewport(390, 844, true);
    await navigate(`${BASE}/`);
    await sleep(1500);
    if (await openDialog()) {
      const m = await evaluate(`(() => { const r = document.querySelector('p[role=note]').getBoundingClientRect(); return { left: r.left, right: r.right, vw: innerWidth, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }; })()`);
      check(m.left >= 0 && m.right <= m.vw && m.sw <= m.cw, `phone: the hint fits and the page does not overflow (${JSON.stringify(m)})`);
      await screenshot(join(process.env.E2E_SHOTS || tmpdir(), 'home-phone.png'));
    } else {
      check(false, 'phone: the dialog opened with the hint');
    }
    await setViewport(1280, 800, false);

    // 4. A new connect through the #nwc= link: stored encrypted only, and it survives a reload.
    const second = newConnection();
    await navigate(`${BASE}/manifest.json`);
    await navigate(`${BASE}/#?nwc=${encodeURIComponent(second.url)}`);
    check(await waitForNode(() => relaySaw(second.pubkey), 'the relay to see the new key'), 'connect: the #nwc= link connects');
    await waitFor(`(${READ_STORE}).then((s) => !!s.bcPlain)`, 'the new config to be saved');
    const store4 = await evaluate(READ_STORE);
    check(store4.bcPlain && JSON.parse(store4.bcPlain).nwcUrl === second.url, 'connect: the new config is stored encrypted');
    check(JSON.parse(await evaluate(PLAIN)).bc === null, 'connect: Bitcoin Connect wrote no plain bc:config');
    const before4 = seen.filter((s) => s.pubkey === second.pubkey).length + reqs.length;
    await navigate(`${BASE}/`);
    check(await waitForNode(() => seen.filter((s) => s.pubkey === second.pubkey).length + reqs.length > before4, 'a reconnect'), 'connect: it survives a reload');

    // 5. An old tab writes a plain bc:config again: the newer plain value wins at the next load.
    const third = newConnection();
    await evaluate(`localStorage.setItem('bc:config', ${JSON.stringify(bcConfigOf(third.url))}); true`);
    await navigate(`${BASE}/`);
    await waitFor(`localStorage.getItem('bc:config') === null`, 'the plain copy to go');
    const store5 = await evaluate(READ_STORE);
    check(store5.bcPlain && JSON.parse(store5.bcPlain).nwcUrl === third.url, 'oldTab: the newer plain value replaced the stored one');
    check(await waitForNode(() => relaySaw(third.pubkey), 'the relay to see the third key'), 'oldTab: and it connects');

    // 5b. With a saved wallet, a #?nwc= link from someone else must not replace it (security review,
    // round 1: init() ran before the restore, so the link raced it and the faster connect was saved).
    const other = newConnection();
    await navigate(`${BASE}/manifest.json`);
    await navigate(`${BASE}/#?nwc=${encodeURIComponent(other.url)}`);
    await sleep(5000);
    check(!relaySaw(other.pubkey), 'link: a #?nwc= link does not connect while a wallet is saved');
    const store5b = await evaluate(READ_STORE);
    check(store5b.bcPlain && JSON.parse(store5b.bcPlain).nwcUrl === third.url, 'link: the saved wallet is unchanged');

    // 6. The payment path reads the decrypted URL (the fake wallet refuses every payment).
    if (PAY) {
      await navigate(`${BASE}/album/${ALBUM}`);
      await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Boost')`, 'the album Boost button');
      await evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Boost').click(); true`);
      await waitFor(`[...document.querySelectorAll('button')].some((b) => /^Send \\d+ sats$/.test(b.textContent.trim()) && !b.disabled)`, 'an enabled Send button');
      await evaluate(`[...document.querySelectorAll('button')].find((b) => /^Send \\d+ sats$/.test(b.textContent.trim()) && !b.disabled).click(); true`);
      check(await waitForNode(() => seen.some((s) => s.pubkey === third.pubkey && s.method === 'pay_keysend'), 'a pay_keysend request', 45000),
        'pay: the boost took the NWC path with the stored URL (pay_keysend from the stored key; the fake wallet refused it)');
      console.log(`  info wallet saw: ${JSON.stringify(seen.filter((s) => s.pubkey === third.pubkey).map((s) => s.method))}`);
    }
  } finally {
    try { if (ws && ws.readyState === WebSocket.OPEN) await send('Browser.close'); } catch { /* already gone */ }
    await Promise.race([exited, sleep(5000)]);
    if (chrome.exitCode === null) chrome.kill('SIGKILL');
    rmSync(profile, { recursive: true, force: true });
    for (const s of sockets) s.terminate();
    wss.close();
    httpsServer?.close();
  }

  console.log(`\nconsole errors (${consoleErrors.length}):`);
  for (const e of [...new Set(consoleErrors)].slice(0, 30)) console.log(`  - ${e}`);
  console.log(`CSP violations (${cspViolations.length}):`);
  for (const v of [...new Set(cspViolations)]) console.log(`  - ${v}`);
  if (process.argv.includes('--csp')) check(cspViolations.length === 0, 'csp: no Content-Security-Policy violation on any page');
  console.log(failures.length ? `\n${failures.length} FAILED, ${checks - failures.length} passed` : `\nall ${checks} passed`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
