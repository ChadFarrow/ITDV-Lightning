// Browser test: a boost that has no result yet stays known (lib/boost-runs.ts, docs/boost-payments.md).
// No real wallet, no payment, no note.
//
//   E2E_TLS_CERT=<cert.pem> E2E_TLS_KEY=<key.pem> node scripts/e2e-boost-runs.mjs <base-url>
//
// Run it against `npm run build && npm start`, built with NEXT_PUBLIC_SITE_NOSTR_NPUB=<any npub>. The
// certificate is a self-signed pair for localhost: the page policy allows wss:, not ws:. Each lane has its
// own browser context, and the lanes run side by side (about a minute). The wallet is a stub on the page
// (WebLN), or a fake NWC relay and wallet in this process (throwaway keys). What a lane counts is the
// payment requests that reach the wallet: a second one for the same boost is the bug.
//   reopen   album window, phone: close and open while the payment runs, then it is paid
//   closed   song windows: song A ends while song B's window is open; A ends while no window is open
//   reload   a reload while the payment runs; the double tap on "I looked in my wallet"
//   silent   the wallet never answers, then answers late
//   late     the wallet answers while the window says "may be paid": paid, then refused
//   refused  the wallet refuses while the window is closed: Send is back; then it gives up ("timeout")
//   partial  one row is paid and the others get no answer
//   tabs     the same song in two tabs
//   playing  Now Playing, phone: close and open; the next song while the window is open
//   stopped  an NWC wallet that gets its rows one by one: "I looked in my wallet" stops the rest
//   nwc      home page window, phone: an NWC wallet that answers no payment and knows no payment
// The page's timers of 60 s and 20 s and 8 s run faster (TIMERS). Requests for notes, BoostBox and LNURL
// end in the page, and it opens no socket but to localhost. E2E_SHOT_DIR=<folder> saves screenshots.

import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { finalizeEvent, generateSecretKey, getPublicKey, matchFilter, nip04 } from 'nostr-tools';

const BASE = (process.argv[2] || 'http://127.0.0.1:3000').replace(/\/$/, '');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ALBUM = process.env.E2E_ALBUM || 'bloodshot-lies-the-album'; // keysend splits only
const SHOTS = process.env.E2E_SHOT_DIR;
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false };
const TIMERS = { 60000: 5000, 20000: 1500, 8000: 1000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let checks = 0;
const failures = [];
function check(lane, condition, message) {
  checks++;
  if (!condition) failures.push(`${lane}: ${message}`);
  console.log(`${condition ? '  ok  ' : '  FAIL'} [${lane}] ${message}`);
}

// ---------- fake NWC relay + wallet: answers get_info, answers no payment, knows no payment ----------
const walletSk = generateSecretKey();
const walletPk = getPublicKey(walletSk);
const nwcSeen = []; // { client, method, payee }
const slowClients = []; // the wallet answers these clients no lookup either
/** One NWC connection: each lane has its own key, so that a lane counts its own requests. */
function nwcConnection({ answersLookups = true } = {}) {
  const secret = generateSecretKey();
  const client = getPublicKey(secret);
  if (!answersLookups) slowClients.push(client);
  return {
    hash: `#?nwc=${encodeURIComponent(`nostr+walletconnect://${walletPk}?relay=${encodeURIComponent(`wss://localhost:${relayPort}`)}&secret=${Buffer.from(secret).toString('hex')}`)}`,
    asked: (method) => nwcSeen.filter((r) => r.client === client && r.method.startsWith(method)),
  };
}
if (!process.env.E2E_TLS_CERT || !process.env.E2E_TLS_KEY) throw new Error('Set E2E_TLS_CERT and E2E_TLS_KEY (a self-signed pair for localhost)');
const httpsServer = createServer({ cert: readFileSync(process.env.E2E_TLS_CERT), key: readFileSync(process.env.E2E_TLS_KEY) });
const wss = new WebSocketServer({ server: httpsServer });
wss.on('connection', (socket) => {
  const subs = new Map();
  socket.on('message', async (data) => {
    const msg = JSON.parse(String(data));
    if (msg[0] === 'REQ') { subs.set(msg[1], msg.slice(2)); socket.send(JSON.stringify(['EOSE', msg[1]])); }
    if (msg[0] === 'CLOSE') subs.delete(msg[1]);
    if (msg[0] !== 'EVENT') return;
    const ev = msg[1];
    socket.send(JSON.stringify(['OK', ev.id, true, '']));
    const request = JSON.parse(await nip04.decrypt(walletSk, ev.pubkey, ev.content));
    const boost = request.params?.tlv_records?.find((r) => r.type === 7629169);
    nwcSeen.push({ client: ev.pubkey, method: request.method, payee: boost && JSON.parse(Buffer.from(boost.value, 'hex').toString()).name });
    if (request.method.startsWith('pay_') || (request.method === 'lookup_invoice' && slowClients.includes(ev.pubkey))) return;
    const body = request.method === 'get_info'
      ? { result_type: 'get_info', result: { alias: 'e2e', methods: ['get_info', 'pay_invoice', 'pay_keysend', 'lookup_invoice'] } }
      : { result_type: request.method, error: { code: 'NOT_FOUND', message: 'not found' } };
    const reply = finalizeEvent({
      kind: 23195, created_at: Math.floor(Date.now() / 1000), tags: [['p', ev.pubkey], ['e', ev.id]],
      content: await nip04.encrypt(walletSk, ev.pubkey, JSON.stringify(body)),
    }, walletSk);
    for (const [id, filters] of subs) if (filters.some((f) => matchFilter(f, reply))) socket.send(JSON.stringify(['EVENT', id, reply]));
  });
});
const relayPort = await new Promise((resolve) => httpsServer.listen(0, '127.0.0.1', () => resolve(httpsServer.address().port)));

// ---------- what runs in each page before its own code ----------
function inPage(webln, timers) {
  const realTimeout = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms, ...args) => realTimeout(fn, timers[ms] || ms, ...args);
  const RealSocket = window.WebSocket;
  window.WebSocket = new Proxy(RealSocket, { construct: (T, args) => {
    if (!String(args[0]).startsWith('wss://localhost')) throw new Error('e2e: no socket leaves this machine');
    return new T(...args);
  } });
  const realFetch = window.fetch.bind(window);
  window.__notes = [];
  window.fetch = (input, init) => {
    const url = String(input?.url || input);
    if (/\/api\/nostr\/publish|\/api\/boostbox/.test(url)) {
      if (url.includes('nostr')) window.__notes.push(JSON.parse(init.body));
      return Promise.resolve(new Response(JSON.stringify({ success: true, event: {}, eventId: 'e2e', url: '' })));
    }
    if (url.includes('/lnurlp/')) return Promise.reject(new Error('e2e: no LNURL host'));
    return realFetch(input, init);
  };
  localStorage.setItem('lightning_enabled', 'true');
  window.__asked = [];
  if (!webln) return;
  // Payees can share a node, so a row is the node and the payee's name
  const ask = (what) => new Promise((resolve, reject) => {
    window.__asked.push(what);
    // __answer(null) pays what waits, __answer('text') refuses it
    (window.__waiting ||= []).push((error) => (error ? reject(new Error(error)) : resolve({ preimage: '00' })));
  });
  window.__answer = (error) => { for (const a of (window.__waiting || []).splice(0)) a(error); };
  window.webln = { enabled: true, enable: async () => {}, keysend: (args) => ask(`${args.destination} ${JSON.parse(args.customRecords['7629169']).name}`), sendPayment: ask };
}

// ---------- CDP ----------
let ws;
let nextId = 1;
const pending = new Map();
const pageErrors = [];
function send(method, params = {}, sessionId) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 30000);
    pending.set(id, (msg) => { clearTimeout(timer); if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result); });
  });
}

async function openTab(browserContextId, { webln, screen }) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await cdp('Emulation.setDeviceMetricsOverride', screen);
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${inPage})(${!!webln}, ${JSON.stringify(TIMERS)})` });
  const run = async (fn, ...args) => {
    const r = await cdp('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (fn, args = [], ms = 20000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(100)) {
      const value = await run(fn, ...args).catch(() => undefined);
      if (value) return value;
    }
    return undefined;
  };
  const tab = {
    run, until,
    go: async (path, ready) => {
      await cdp('Page.navigate', { url: BASE + path });
      if (!await until(ready, [], 30000)) throw new Error(`${path} did not get ready`);
      await sleep(500);
    },
    reload: async (ready) => {
      await run(() => { window.__old = true; });
      await cdp('Page.reload');
      if (!await until(`() => !window.__old && (${ready})()`, [], 30000)) throw new Error('the reload did not get ready');
      await sleep(500);
    },
    // The open boost window: its status line, its one payment button, all its text
    win: () => run(() => {
      const b = [...document.querySelectorAll('button')].filter((x) => /^(Send \d+ sats|Processing|I looked in my wallet|Connect)/.test(x.textContent.trim())).pop();
      if (!b) return null;
      const r = b.getBoundingClientRect();
      const status = b.parentElement.querySelector('[role=status] > p');
      // Is the status line on the screen, with no scroll?
      const at = status?.getBoundingClientRect();
      const seen = !!at && [at.top + 2, at.bottom - 2].every((y) => status.contains(document.elementFromPoint(at.left + at.width / 2, y)));
      return { button: b.textContent.trim(), disabled: b.disabled, status: status?.textContent || '', seen, size: [Math.round(r.width), Math.round(r.height)], overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    }),
    waitWin: async (pattern, ms) => {
      await until((p) => [...document.querySelectorAll('button')].some((x) => new RegExp(p).test(x.textContent.trim())), [pattern], ms);
      return tab.win();
    },
    press: (pattern, times = 1) => run((p, n) => {
      const b = [...document.querySelectorAll('button')].filter((x) => new RegExp(p).test(x.textContent.trim())).pop();
      if (!b || b.disabled) return false;
      for (let i = 0; i < n; i++) b.click();
      return true;
    }, pattern, times),
    // The app ignores a tap in the first second after the button changed: nobody read the text yet
    looked: async () => { await sleep(1100); await tab.press('^I looked'); },
    close: () => run(() => {
      const overlay = [...document.querySelectorAll('.fixed.inset-0')].filter((x) => x.querySelector('textarea')).pop();
      (overlay.querySelector('button[title=Close]') || overlay.querySelector('button')).click();
    }),
    asked: () => run(() => window.__asked.length),
    answer: async (error = null) => { await run((e) => window.__answer(e), error); await sleep(600); },
    toasts: () => run(() => [...document.querySelectorAll('[role=alert],[role=status]')].filter((x) => x.querySelector('button[aria-label=Close]')).map((x) => x.textContent)),
    shot: async (name) => {
      if (!SHOTS) return;
      await run(() => document.querySelector('[role=status] > p')?.scrollIntoView({ block: 'center' }));
      await sleep(400);
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
    },
  };
  return tab;
}

const boostButton = () => [...document.querySelectorAll('button')].some((x) => x.textContent.trim() === 'Boost');
const openAlbum = (tab) => tab.run(() => [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Boost').click());
// The songs' Boost buttons come after the album's own one
const openSong = (tab, n) => tab.run((i) => [...document.querySelectorAll('button')].filter((x) => x.textContent.trim() === 'Boost')[i + 1].click(), n);
const NOT_PAID = /not paid|failed|unpaid/i;

const lanes = {
  async reopen(lane, context) {
    const tab = await openTab(context, { webln: true, screen: PHONE });
    await tab.go(`/album/${ALBUM}`, boostButton);
    await openAlbum(tab);
    const before = await tab.waitWin('^Send \\d+ sats');
    const sats = before.button.match(/\d+/)[0];
    await tab.press('^Send', 2); // a double tap
    await sleep(1500);
    const rows = await tab.asked();
    const payees = await tab.run(() => new Set(window.__asked).size);
    const running = await tab.win();
    check(lane, rows > 1 && rows === payees && /^Processing/.test(running.button), `a double tap on Send pays each payee once: ${rows} rows, ${payees} payees`);
    await tab.close();
    check(lane, (await tab.win()) === null, 'the window is closed');
    await openAlbum(tab);
    await tab.waitWin('^(Send|Processing)');
    const again = await tab.win();
    check(lane, /^Processing/.test(again.button) && again.disabled, `the window opens again on the payment (${again.button})`);
    check(lane, again.status.includes(`${sats} sats`) && !NOT_PAID.test(again.status), `it says so: "${again.status}"`);
    check(lane, again.seen && again.overflow <= 0, `on the screen at 390 px with no scroll, also not sideways (${again.overflow})`);
    await tab.shot('album-running-phone');
    await tab.press('^Send');
    await sleep(500);
    check(lane, await tab.asked() === rows, 'the wallet gets no second payment');
    await tab.answer();
    check(lane, (await tab.win()) === null, 'paid: the open window closes, as after a normal boost');
    check(lane, (await tab.run(() => window.__notes.length)) === 1, 'one note goes out');
    await openAlbum(tab);
    check(lane, /^Send/.test((await tab.waitWin('^(Send|Processing)')).button), 'then a new boost is possible');
  },

  async closed(lane, context) {
    const tab = await openTab(context, { webln: true, screen: DESKTOP });
    await tab.go(`/album/${ALBUM}`, boostButton);
    await openSong(tab, 0);
    await tab.waitWin('^Send');
    await tab.press('^Send');
    await sleep(1200);
    const rows = await tab.asked();
    await tab.close();
    await openSong(tab, 1);
    const other = await tab.waitWin('^(Send|Processing)');
    check(lane, /^Send/.test(other.button) && !other.status, 'another song offers Send, with no word on the first one');
    await tab.run(() => {
      const t = [...document.querySelectorAll('textarea')].pop();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'for song two');
      t.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await tab.answer();
    const kept = await tab.run(() => [...document.querySelectorAll('textarea')].pop()?.value);
    check(lane, kept === 'for song two' && /^Send/.test((await tab.win())?.button), 'the first song is paid: the window of the second one stays, with its message');
    const toasts = await tab.toasts();
    check(lane, toasts.length === 1 && /^Boost for “.+”: \d+ sats sent\./.test(toasts[0]), `and a toast names the first song: ${JSON.stringify(toasts)}`);
    await tab.shot('song-closed-paid-desktop');
    await tab.press('^Send');
    await sleep(1200);
    check(lane, await tab.asked() > rows, 'the second song is boosted');
    await tab.close();
    await tab.answer();
    check(lane, (await tab.toasts()).length === 2, 'a payment that ends with no window open gives a toast');
    check(lane, (await tab.run(() => window.__notes.length)) === 2, 'two boosts, two notes');
  },

  async reload(lane, context) {
    const tab = await openTab(context, { webln: true, screen: PHONE });
    await tab.go(`/album/${ALBUM}`, boostButton);
    await openAlbum(tab);
    await tab.waitWin('^Send');
    await tab.press('^Send');
    await sleep(1200);
    check(lane, await tab.asked() > 0, 'the payment runs');
    await tab.reload(boostButton);
    await openAlbum(tab);
    const after = await tab.waitWin('^(Send|I looked)');
    check(lane, after.button === 'I looked in my wallet', `after a reload the window offers no Send (${after.button})`);
    check(lane, /may be paid/.test(after.status) && !NOT_PAID.test(after.status), `it says: "${after.status}"`);
    check(lane, after.seen && after.size[0] >= 44 && after.size[1] >= 44 && after.overflow <= 0, `the text is on the screen with no scroll, the button is ${after.size.join(' by ')}`);
    await tab.shot('album-reloaded-phone');
    await tab.looked();
    await tab.press('^(I looked|Send)'); // the second tap of a double tap
    await sleep(300);
    check(lane, /^Send/.test((await tab.win()).button) && await tab.asked() === 0, 'a double tap on it gives Send, and sends nothing');
    await sleep(1000);
    await tab.press('^Send');
    await sleep(1000);
    check(lane, await tab.asked() > 0, 'the next tap on Send boosts');
    await tab.answer();
  },

  async silent(lane, context) {
    const tab = await openTab(context, { webln: true, screen: DESKTOP });
    await tab.go(`/album/${ALBUM}`, boostButton);
    await openAlbum(tab);
    await tab.waitWin('^Send');
    await tab.press('^Send');
    await sleep(1000);
    const rows = await tab.asked();
    const box = await tab.waitWin('^I looked', 12000);
    check(lane, box?.button === 'I looked in my wallet' && /may be paid/.test(box.status) && !NOT_PAID.test(box.status), `no answer: the open window says it may be paid (${box?.button})`);
    await tab.shot('album-silent-desktop');
    await tab.close();
    await openAlbum(tab);
    check(lane, (await tab.waitWin('^(Send|I looked)')).button === 'I looked in my wallet', 'and the next window too');
    check(lane, await tab.asked() === rows, 'the wallet gets no second payment');
    await tab.looked();
    await sleep(300);
    await tab.answer();
    const toasts = await tab.toasts();
    check(lane, /^Send/.test((await tab.win())?.button) && toasts.length === 1 && /sats sent\./.test(toasts[0]), `a late answer is told, and closes no window: ${JSON.stringify(toasts)}`);
  },

  async late(lane, context) {
    const tab = await openTab(context, { webln: true, screen: PHONE });
    await tab.go(`/album/${ALBUM}`, boostButton);
    await openSong(tab, 0);
    await tab.waitWin('^Send');
    await tab.press('^Send');
    await tab.waitWin('^I looked', 12000);
    await tab.answer();
    check(lane, (await tab.win()) === null, 'paid while the window says "may be paid": the window closes, as after a normal boost');
    await openSong(tab, 0);
    const next = await tab.waitWin('^(Send|I looked)');
    check(lane, /^Send/.test(next.button) && !next.status, 'and the boost is not remembered any more');
    await tab.press('^Send');
    const box = await tab.waitWin('^I looked', 12000);
    // The refusal comes just when the listener taps "I looked in my wallet": the tap lands on Send
    const rows = await tab.asked();
    const tapped = await tab.run(async () => {
      window.__answer('User rejected');
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 10));
        const send = [...document.querySelectorAll('button')].find((x) => /^Send \d+ sats$/.test(x.textContent.trim()));
        if (send) { send.click(); return true; }
      }
      return false;
    });
    await sleep(1200);
    const after = await tab.win();
    check(lane, tapped && /^Send/.test(after.button) && await tab.asked() === rows, 'a tap that lands on Send as the refusal comes in sends nothing');
    const toasts = await tab.toasts();
    check(lane, box?.button === 'I looked in my wallet' && /^Send/.test(after.button) && !after.status, `refused while it says so: Send is back (${after.button})`);
    check(lane, toasts.length === 1 && /User rejected/.test(toasts[0]), `and a toast says why: ${JSON.stringify(toasts)}`);
    await tab.press('^Send');
    await sleep(1000);
    check(lane, await tab.asked() > rows, 'the next tap on Send boosts');
  },

  async refused(lane, context) {
    const tab = await openTab(context, { webln: true, screen: DESKTOP });
    await tab.go(`/album/${ALBUM}`, boostButton);
    await openSong(tab, 0);
    await tab.waitWin('^Send');
    await tab.press('^Send');
    await sleep(1200);
    await tab.close();
    await tab.answer('User rejected');
    let toasts = await tab.toasts();
    check(lane, toasts.length === 1 && /^Boost for “.+”: No payment of this boost was confirmed\. .*User rejected\./.test(toasts[0]), `refused with no window open: ${JSON.stringify(toasts)}`);
    await openSong(tab, 0);
    check(lane, /^Send/.test((await tab.waitWin('^(Send|I looked)')).button), 'the wallet refused every row, so Send is back');
    await tab.press('^Send');
    await sleep(1200);
    await tab.answer('reply timeout: event e2e');
    const box = await tab.win();
    toasts = await tab.toasts();
    check(lane, box.button === 'I looked in my wallet', `a wallet that gave up may have paid: no Send (${box.button})`);
    check(lane, /may be paid/.test(toasts[1]) && !NOT_PAID.test(toasts[1]), `and the toast says so: ${toasts[1]}`);
  },

  async partial(lane, context) {
    const tab = await openTab(context, { webln: true, screen: PHONE });
    await tab.go(`/album/${ALBUM}`, boostButton);
    await openAlbum(tab);
    await tab.waitWin('^Send');
    await tab.press('^Send');
    await sleep(1200);
    await tab.run(() => window.__waiting.splice(0).forEach((answer, i) => answer(i ? 'reply timeout: event e2e' : null)));
    await sleep(600);
    const toasts = await tab.toasts();
    check(lane, (await tab.win()) === null && toasts.length === 1 && /^Boost sent, but .*may be paid/.test(toasts[0]), `one row paid, the others with no answer: ${JSON.stringify(toasts)}`);
    await openAlbum(tab);
    const box = await tab.waitWin('^(Send|I looked)');
    check(lane, box.button === 'I looked in my wallet' && box.overflow <= 0, `the next window offers no Send (${box.button})`);
  },

  async tabs(lane, context) {
    const [one, two] = await Promise.all([openTab(context, { webln: true, screen: DESKTOP }), openTab(context, { webln: true, screen: DESKTOP })]);
    // One after the other: LightningContext writes its default at load, and the other tab could read that
    for (const tab of [one, two]) { await tab.go(`/album/${ALBUM}`, boostButton); await openAlbum(tab); await tab.waitWin('^Send'); }
    await one.press('^Send');
    await sleep(1200);
    await two.press('^Send');
    await two.press('^I looked'); // the second tap of a double tap
    await sleep(1200);
    check(lane, await one.asked() > 0 && await two.asked() === 0, 'a second tab, with its window open before, sends nothing');
    check(lane, (await two.win()).button === 'I looked in my wallet', 'it shows the boost of the first tab');
  },

  async playing(lane, context) {
    const tab = await openTab(context, { webln: true, screen: PHONE });
    await tab.go(`/album/${ALBUM}`, boostButton);
    // Play the album, then open Now Playing from the bar
    await tab.run(() => [...document.querySelectorAll('button')].find((x) => /^Play/.test(x.textContent.trim())).click());
    await tab.until(() => {
      if (document.querySelector('[data-boost-button]')) return true;
      [...document.querySelectorAll('.fixed.bottom-0 .cursor-pointer, .fixed.bottom-0 [title*="ow playing" i]')].forEach((x) => x.click());
      return false;
    });
    const open = () => tab.run(() => document.querySelector('[data-boost-button]').click());
    await open();
    await tab.waitWin('^Send');
    await tab.press('^Send');
    await sleep(1200);
    const rows = await tab.asked();
    await tab.close();
    await open();
    const again = await tab.waitWin('^(Send|Processing)');
    check(lane, rows > 0 && /^Processing/.test(again.button) && again.seen && again.overflow <= 0, `Now Playing opens again on the payment (${again.button})`);
    await tab.shot('nowplaying-running-phone');
    await tab.run(() => document.querySelector('button[title="Next track"]').click());
    const next = await tab.waitWin('^Send');
    check(lane, /^Send/.test(next.button) && !next.status, 'the next song in the open window offers Send');
    await tab.answer();
    const toasts = await tab.toasts();
    check(lane, /^Send/.test((await tab.win())?.button) && toasts.length === 1 && /^Boost for “/.test(toasts[0]), `the first song is paid: the window of the next one stays, ${JSON.stringify(toasts)}`);
    check(lane, await tab.asked() === rows, 'the wallet got one payment');
  },

  async nwc(lane, context) {
    const tab = await openTab(context, { webln: false, screen: PHONE });
    const wallet = nwcConnection();
    const cards = () => !!document.querySelector('button[aria-label^="Boost "]');
    await tab.go(`/${wallet.hash}`, cards);
    for (let i = 0; i < 100 && !wallet.asked('get_info').length; i++) await sleep(100);
    const open = () => tab.run(() => document.querySelector('button[aria-label^="Boost "]').click());
    await open();
    await tab.waitWin('^Send', 30000);
    await tab.press('^Send');
    await sleep(1000);
    await tab.close();
    await open();
    const running = await tab.waitWin('^(Send|Processing|I looked)');
    check(lane, /^Processing/.test(running.button), `the home window opens again on the payment (${running.button})`);
    const box = await tab.waitWin('^I looked', 20000);
    check(lane, box?.button === 'I looked in my wallet' && wallet.asked('lookup_invoice').length > 0, `no answer and nothing found: no Send (${box?.button})`);
    const toasts = await tab.toasts();
    check(lane, toasts.length === 1 && /may be paid/.test(toasts[0]) && !NOT_PAID.test(toasts[0]), `the toast says it may be paid: ${JSON.stringify(toasts)}`);
    await tab.shot('home-nwc-silent-phone');
    const paid = wallet.asked('pay_').length;
    await tab.reload(cards);
    await open();
    check(lane, (await tab.waitWin('^(Send|I looked)', 30000)).button === 'I looked in my wallet', 'and after a reload too');
    check(lane, wallet.asked('pay_').length === paid, `the wallet got each row once (${paid})`);
  },
};

lanes.stopped = async (lane, context) => {
  const tab = await openTab(context, { webln: false, screen: PHONE });
  const wallet = nwcConnection({ answersLookups: false });
  await tab.go(`/album/${ALBUM}${wallet.hash}`, boostButton);
  for (let i = 0; i < 100 && !wallet.asked('get_info').length; i++) await sleep(100);
  // An extension with no keysend beside the NWC wallet: then the app pays row after row over NWC
  await tab.run(() => { window.webln = { enabled: true, enable: async () => {}, sendPayment: async () => {} }; });
  await openAlbum(tab);
  await tab.waitWin('^Send', 30000);
  await tab.press('^Send');
  await tab.waitWin('^I looked', 12000);
  await tab.looked();
  const first = wallet.asked('pay_').map((r) => r.payee);
  await sleep(1200);
  await tab.press('^Send');
  await tab.waitWin('^Processing');
  await sleep(4000); // the next row of the first boost was due 2.5 s after its last one
  const second = wallet.asked('pay_').slice(first.length).map((r) => r.payee);
  check(lane, first.length > 0 && first.length < 5, `rows go out one by one, and the box shows before the last one: ${first.join(', ')}`);
  check(lane, second.length > 0 && new Set(second).size === second.length && second.every((name, i) => name === [...first, ...second.slice(first.length)][i]), `after "I looked in my wallet" only the new boost sends: ${second.join(', ')}`);
  const toasts = await tab.toasts();
  check(lane, toasts.length === 1 && /Not sent/.test(toasts[0]), `the toast of the first boost says which rows were not sent: ${JSON.stringify(toasts)}`);
};

const profile = join(process.env.TMPDIR || tmpdir(), `chrome-${process.env.CLAUDE_CODE_SESSION_ID || 'e2e'}-boost-runs-${process.pid}`);
const chrome = spawn(CHROME, [
  '--headless=new', '--mute-audio', '--disable-features=MacAppCodeSignClone', `--user-data-dir=${profile}`,
  '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors',
  // The lanes run side by side: no tab may get slow timers because another one is in front
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  '--autoplay-policy=no-user-gesture-required', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const exited = new Promise((r) => chrome.on('exit', r));
try {
  const endpoint = await new Promise((resolve, reject) => {
    let text = '';
    chrome.stderr.on('data', (d) => { text += d; const m = text.match(/DevTools listening on (ws:\S+)/); if (m) resolve(m[1]); });
    setTimeout(() => reject(new Error('Chrome did not start')), 15000);
  });
  ws = new WebSocket(endpoint);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  ws.on('message', (data) => {
    const msg = JSON.parse(String(data));
    if (msg.id) { pending.get(msg.id)?.(msg); pending.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') pageErrors.push((msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text).split('\n')[0]);
  });
  const wanted = process.env.E2E_LANES ? process.env.E2E_LANES.split(',') : Object.keys(lanes);
  // Four lanes at a time, so that a lane is not slow only because the machine is busy
  const queue = wanted.slice();
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const lane = queue.shift();
      const { browserContextId } = await send('Target.createBrowserContext');
      await lanes[lane](lane, browserContextId).catch((e) => check(lane, false, `stopped: ${e.message}`));
      await send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    }
  }));
} finally {
  if (ws?.readyState === WebSocket.OPEN) await send('Browser.close').catch(() => {});
  await Promise.race([exited, sleep(5000)]);
  if (chrome.exitCode === null) { chrome.kill('SIGKILL'); await exited; }
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  for (const c of wss.clients) c.terminate();
  wss.close();
  httpsServer.close();
}
if (pageErrors.length) console.log(`  info uncaught page errors: ${[...new Set(pageErrors)].join(' | ')}`);
console.log(failures.length ? `\n${failures.length} FAILED, ${checks - failures.length} passed\n${failures.join('\n')}` : `\nall ${checks} passed`);
process.exit(failures.length ? 1 : 0);
