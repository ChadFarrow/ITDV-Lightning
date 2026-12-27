// Browser test of the boosts (docs/boost-payments.md): a boost that has no result yet stays known
// (lib/boost-runs.ts), and each payment goes to the right payee with the right amount and records
// (lib/payment-recipients.ts). No real wallet, no payment, no note.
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
//   playing  Now Playing, phone: close and open; the next song starts while a payment runs, and while the window
//            says "I looked in my wallet"
//   stopped  an NWC wallet that gets its rows one by one: "I looked in my wallet" stops the rest
//   nwc      home page window, phone: an NWC wallet that answers no payment and knows no payment
// The next lanes play the albums of FIXTURES, and compare each payment with PAYS:
//   albumPage, homePage, videos (from a card, from the player, and a card while another one plays), nowPlaying,
//   autoBoost (album, shuffle and artist page), nwcRecords, offline (a payee with no route: the others are paid),
//   nobody (a song that names nobody, or too few sats: a line and no Send)
//   songChange (Now Playing: the song changes while its window is open, by its end, the lock screen, Shuffle and
//   Repeat, and while a payment runs), lateAlbum (the album data comes late), otherWindows (the song changes while
//   one of the other four windows is open): the window names and pays the song that it was opened for
// In the lanes above them the server of the site fee never answers with an invoice: the boosts must not notice.
// The page's timers of 60 s and 20 s and 8 s run faster (TIMERS). Requests for notes, BoostBox and LNURL
// end in the page, and it opens no socket but to localhost. E2E_SHOT_DIR=<folder> saves screenshots.

import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { bech32 } from 'bech32';
import { finalizeEvent, generateSecretKey, getPublicKey, matchFilter, nip04 } from 'nostr-tools';

const BASE = (process.argv[2] || 'http://127.0.0.1:3000').replace(/\/$/, '');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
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

// ---------- albums that no feed has, and what a boost of them pays ----------
const NODE = { shared: `02${'a'.repeat(64)}`, plain: `03${'b'.repeat(64)}`, badKey: `02${'c'.repeat(64)}`, gone: `02${'d'.repeat(64)}`,
  back: '035ad2c954e264004986da2d9499e1732e5175e1dcef2453c921c6cdcc3536e9d8' }; // a real node: the app paid it nothing from September 2025 to December 2026
const SITE_FEE = 'chadf@getalby.com 2'; // an address payment after the others
const FIXTURES = (() => {
  const value = (method, ...recipients) => ({ value: { type: 'lightning', method, recipients } });
  const row = (type, name, address, split, more) => ({ type, name, address, split, ...more });
  const pair = (customKey, customValue) => ({ customKey, customValue });
  const album = (title, block, ...tracks) => ({
    title, artist: 'E2E Doerfel', description: '', coverArt: '/placeholder-episode.jpg', releaseDate: '2026-01-01', feedGuid: `feed ${title}`, feedUrl: 'https://feeds.example/x.xml', ...block,
    tracks: tracks.map((track, i) => ({ title: `${title} ${i + 1}`, duration: '3:00', trackNumber: i + 1, url: '/e2e-silence.mp3', guid: `${title} ${i + 1}`, ...track })),
  });
  const wavlake = (id) => value('keysend', row('node', 'Wavlake', NODE.shared, 100, pair('16180339', id)));
  return [
    // The last track is the video of song 1, with a block of its own that a boost of it must not pay
    album('E2E Old', wavlake('album-id'), wavlake('track-1'), wavlake('track-2'), { title: 'E2E Old 1', url: undefined, videoUrl: '/e2e.mp4', guid: 'video of song 1', ...wavlake('concert') }),
    album('E2E New', value('lnaddress', row('lnaddress', 'Artist', 'artist@wavlake.example', 90), row('lnaddress', 'Wavlake', 'wavlake@wavlake.example', 10, { fee: true })), {}, {}),
    album('E2E Both', {}, value('keysend', row('node', 'A', NODE.shared, 50, pair('696969', 'user-a')), row('lnaddress', 'B', 'b@wavlake.example', 30), row('node', 'C', NODE.plain, 10), row('node', 'D', NODE.badKey, 10, pair('7629169', 'not a boostagram'))),
      { url: undefined, videoUrl: '/e2e.mp4', ...wavlake('video') }),
    album('E2E Nobody', {}, {}, {}),
    // Only its own page has this album
    album('E2E Offline', value('keysend', row('node', 'Back', NODE.back, 20), row('node', 'Gone', NODE.gone, 30), row('node', 'Plain', NODE.plain, 50)), {}),
  ];
})();
const MESSAGE = 'hello from e2e';
/** Payee, sats and the payee's own record of each payment, for a boost of these sats. */
const PAYS = {
  old: (sats, id) => [`${NODE.shared} ${sats} 16180339=${id}`, SITE_FEE],
  new: (artist, wavlake) => [`artist@wavlake.example ${artist}`, `wavlake@wavlake.example ${wavlake}`, SITE_FEE],
  both: (a, b, c, d) => [`${NODE.shared} ${a} 696969=user-a`, `b@wavlake.example ${b}`, `${NODE.plain} ${c}`, `${NODE.badKey} ${d}`, SITE_FEE],
  promo: (sats) => [`031ce2f133b570edf1c776e571e27d22a715dc6ea73956f0e79f4272d81d9dc0d5 ${sats}`, SITE_FEE],
  offline: [`${NODE.back} 10`, `${NODE.plain} 25`, SITE_FEE],
};
// An invoice that the app can read, for each amount that a row of these boosts can have
const INVOICES = Object.fromEntries(Array.from({ length: 60 }, (_, i) => (i + 1) * 1000)
  .map((msats) => [msats, bech32.encode(`lnbc${msats * 10}p`, Array.from({ length: 300 }, (_, i) => (i * 7) % 32), 2000)]));
/** One keysend as a line of PAYS. The records are text by their number; the app's own three must be there. */
function keysendLine(lane, destination, sats, records) {
  const { 7629169: boostagram, 7629171: message, 133773310: sphinx, ...own } = records;
  const boost = JSON.parse(boostagram);
  const rest = boost.action === 'auto' ? /^Auto boost: (E2E|Into the Doerfelverse) /.test(message) && !sphinx : message === MESSAGE && boost.message === MESSAGE && !!JSON.parse(sphinx);
  check(lane, boost.value_msat === sats * 1000 && boost.app_name === 'ITDV App' && rest,
    `keysend to ${boost.name}: ${sats} sats, action ${boost.action}, records ${Object.keys(records).join(', ')}`);
  return [destination, sats, ...Object.entries(own).map(([key, value]) => `${key}=${value}`)].join(' ');
}
const equalPays = (lane, got, want, what) => {
  const [a, b] = [got, want].map((list) => [...list].sort().join('\n       '));
  check(lane, a === b, a === b ? `${what}: ${want.map((l) => l.replace(/([0-9a-f]{8})[0-9a-f]{58}/, '$1…')).join(', ')}` : `${what}\n  want ${b}\n  got  ${a}`);
};

// ---------- fake NWC relay + wallet: answers get_info, answers no payment, knows no payment ----------
const walletSk = generateSecretKey();
const walletPk = getPublicKey(walletSk);
const nwcSeen = []; // { client, method, payee, params }
const slowClients = []; // the wallet answers these clients no lookup either
const payingClients = []; // the wallet pays for these clients
/** One NWC connection: each lane has its own key, so that a lane counts its own requests. */
function nwcConnection({ answersLookups = true, pays = false } = {}) {
  const secret = generateSecretKey();
  const client = getPublicKey(secret);
  if (!answersLookups) slowClients.push(client);
  if (pays) payingClients.push(client);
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
    nwcSeen.push({ client: ev.pubkey, method: request.method, params: request.params, payee: boost && JSON.parse(Buffer.from(boost.value, 'hex').toString()).name });
    const paid = payingClients.includes(ev.pubkey) && request.method.startsWith('pay_');
    if ((request.method.startsWith('pay_') && !paid) || (request.method === 'lookup_invoice' && slowClients.includes(ev.pubkey))) return;
    const body = request.method === 'get_info'
      ? { result_type: 'get_info', result: { alias: 'e2e', methods: ['get_info', 'pay_invoice', 'pay_keysend', 'lookup_invoice'] } }
      : request.params?.pubkey === NODE.gone ? { result_type: request.method, error: { code: 'PAYMENT_FAILED', message: 'no route' } }
      : paid ? { result_type: request.method, result: { preimage: request.params.preimage || '00'.repeat(32) } }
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
function inPage(webln, timers, fixtures, invoices) {
  const realTimeout = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms, ...args) => realTimeout(fn, timers[ms] || ms, ...args);
  const RealSocket = window.WebSocket;
  window.WebSocket = new Proxy(RealSocket, { construct: (T, args) => {
    if (!String(args[0]).startsWith('wss://localhost')) throw new Error('e2e: no socket leaves this machine');
    return new T(...args);
  } });
  const realFetch = window.fetch.bind(window);
  window.__notes = [];
  window.__boxes = []; // what BoostBox gets
  window.__gates = {}; // an answer that waits: the slug of an album, or 'invoice', and a promise
  window.__lnurls = []; // the address servers that the app asked: for a keysend album, only the one of the site fee
  window.fetch = (input, init) => {
    const url = String(input?.url || input);
    if (url.includes('/lnurlp/')) window.__lnurls.push(url);
    if (/\/api\/nostr\/publish|\/api\/boostbox/.test(url)) {
      (url.includes('nostr') ? window.__notes : window.__boxes).push(JSON.parse(init.body));
      return Promise.resolve(new Response(JSON.stringify({ success: true, event: {}, eventId: 'e2e', url: '' })));
    }
    const json = (body) => Promise.resolve(new Response(JSON.stringify(body)));
    if (fixtures) {
      const slug = (title) => title.toLowerCase().replace(/ /g, '-');
      const album = /\/api\/album\/(e2e-[^?]*)/.exec(url);
      if (album) return Promise.resolve(window.__gates[album[1]]).then(() => json({ success: true, album: fixtures.find((a) => slug(a.title) === album[1]) }));
      if (url.includes('/api/albums-static-cached')) return json({ albums: fixtures.filter((a) => a.title !== 'E2E Offline') });
      const { hostname, pathname, searchParams } = new URL(url, location.href);
      const payees = hostname === 'wavlake.example' || hostname === 'getalby.com';
      if (payees && pathname.includes('/lnurlp/')) {
        return json({ tag: 'payRequest', callback: `https://${hostname}/pay/${pathname.split('/').pop()}`, minSendable: 1000, maxSendable: 1e9, metadata: '[]', commentAllowed: 255 });
      }
      if (payees) {
        const msats = searchParams.get('amount');
        window.__invoices.push({ line: `${pathname.split('/').pop()}@${hostname} ${msats / 1000}`, invoice: invoices[msats], comment: searchParams.get('comment') });
        return Promise.resolve(window.__gates.invoice).then(() => json({ pr: invoices[msats] }));
      }
    }
    if (url.includes('/lnurlp/')) return Promise.reject(new Error('e2e: no LNURL host'));
    return realFetch(input, init);
  };
  window.__invoices = []; // what the payees were asked for
  if (fixtures) {
    // The player plays nothing, and the test ends a song by hand
    const RealAudio = window.Audio;
    window.Audio = function (...args) { return (window.__audio = new RealAudio(...args)); };
    HTMLMediaElement.prototype.play = () => Promise.resolve();
  }
  window.__fixtures = fixtures;
  // The lock screen and the media keys
  window.__media = {};
  const setHandler = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
  navigator.mediaSession.setActionHandler = (action, fn) => { window.__media[action] = fn; setHandler(action, fn); };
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
  if (fixtures) {
    // A wallet that pays at once. __paid holds the exact arguments
    window.__paid = { keysends: [], invoices: [] };
    const pay = (list) => async (what) => { if (/^02d{64}$/.test(what.destination)) throw new Error('no route'); list.push(structuredClone(what)); return { preimage: '00' }; };
    window.webln = { enabled: true, enable: async () => {}, keysend: pay(window.__paid.keysends), sendPayment: pay(window.__paid.invoices) };
    return;
  }
  window.webln = { enabled: true, enable: async () => {}, keysend: (args) => { const { name, episode } = JSON.parse(args.customRecords['7629169']); (window.__songs ||= []).push(episode); return ask(`${args.destination} ${name}`); }, sendPayment: ask };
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

async function openTab(browserContextId, { webln, screen, fixtures = false }) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await cdp('Emulation.setDeviceMetricsOverride', screen);
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${inPage})(${[!!webln, TIMERS, fixtures ? FIXTURES : null, fixtures ? INVOICES : null].map((x) => JSON.stringify(x)).join()})` });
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
    run, until, cdp,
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
      const note = document.getElementById(b.getAttribute('aria-describedby'))?.textContent || ''; // a screen reader reads it with the button
      return { button: b.textContent.trim(), note, disabled: b.disabled, status: status?.textContent || '', seen, size: [Math.round(r.width), Math.round(r.height)], overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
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
    type: (message) => run((text) => {
      const t = [...document.querySelectorAll('textarea')].pop();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, text);
      t.dispatchEvent(new Event('input', { bubbles: true }));
    }, message),
    asked: () => run(() => window.__asked.length),
    fees: () => run(() => window.__lnurls.length),
    answer: async (error = null) => { await run((e) => window.__answer(e), error); await sleep(600); },
    /** The payments since the last call, as lines of PAYS. `count` of them must come. */
    paid: async (lane, count) => {
      await until((n) => window.__paid.keysends.length + window.__paid.invoices.length >= n, [count]);
      await sleep(700); // and no more than that
      const { keysends, invoices, asked } = await run(() => ({ keysends: window.__paid.keysends.splice(0), invoices: window.__paid.invoices.splice(0), asked: window.__invoices.splice(0) }));
      check(lane, asked.map((a) => a.invoice).sort().join() === invoices.sort().join() && asked.every((a) => (a.line === SITE_FEE ? a.comment === 'Site fee of itdv.podtards.com' : a.comment.endsWith(a.comment.startsWith('Auto') ? 'from Auto Boost' : `: ${MESSAGE}`))), `the wallet pays the ${invoices.length} invoices that the app asked for, each one with its comment`);
      const boosts = keysends.map((k) => JSON.parse(k.customRecords['7629169']));
      tab.named = [...new Set(boosts.map((b) => `${b.episode} / ${b.episode_guid}`))].join();
      tab.feeds = [...new Set(boosts.map((b) => b.feed))].join();
      tab.places = [...new Set(boosts.map((b) => `${b.guid} at ${b.ts}`))].join();
      return keysends.map((k) => keysendLine(lane, k.destination, k.amount, k.customRecords)).concat(asked.map((a) => a.line));
    },
    toasts: () => run(() => [...document.querySelectorAll('[data-behind-dialog=keep] button[aria-label=Close]')].map((x) => x.parentElement.textContent)),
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
/** The song or album that the open boost window names: its name for a screen reader, and the title that is seen. */
const windowNames = (tab) => tab.run(() => {
  const box = [...document.querySelectorAll('[role=dialog]')].filter((x) => x.querySelector('textarea')).pop();
  if (!box) return null;
  const [spoken, seen] = [box.getAttribute('aria-label').replace(/^Boost /, ''), box.querySelector('strong, h3.text-xl, h2.text-xl')?.textContent];
  return spoken === seen ? seen : `${spoken}, but ${seen} is seen`;
});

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
    check(lane, again.status.includes(`${sats} sats`) && !NOT_PAID.test(again.status) && again.note === '', `it says so: "${again.status}"`);
    check(lane, again.seen && again.overflow <= 0, `on the screen at 390 px with no scroll, also not sideways (${again.overflow})`);
    await tab.shot('album-running-phone');
    await tab.press('^Send');
    await sleep(500);
    check(lane, await tab.asked() === rows, 'the wallet gets no second payment');
    await tab.answer();
    check(lane, (await tab.win()) === null, 'paid: the open window closes, as after a normal boost');
    check(lane, (await tab.run(() => window.__notes.length)) === 1, 'one note goes out');
    check(lane, (await tab.fees()) === 1 && (await tab.toasts()).length === 0, 'the site fee is asked for once, fails, and nobody hears of it');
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
    await tab.type('for song two');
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
    check(lane, await tab.fees() === 0, 'the listener put this boost away: the wallet gets no site fee any more');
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

    // Enter held down on "I looked in my wallet": the browser clicks again and again, and Send is in the same place
    await tab.waitWin('^I looked', 12000);
    await sleep(1100);
    const sent = await tab.asked();
    await tab.run(() => [...document.querySelectorAll('button')].filter((x) => /^I looked/.test(x.textContent.trim())).pop().focus());
    const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    for (let i = 0; i < 60; i++) { await tab.cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', autoRepeat: i > 0 }); await sleep(30); }
    await tab.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
    const held = await tab.win();
    check(lane, /^Send/.test(held.button) && await tab.asked() === sent, `Enter held down on "I looked in my wallet" for 2 seconds sends nothing (${held.button})`);
    // A held Tab goes on from the button. Shift+Tab first, so that the held Tab comes in on it
    const tabKey = (type, more) => tab.cdp('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, ...more });
    const inFocus = () => tab.run(() => document.activeElement.textContent.trim());
    await tabKey('rawKeyDown', { modifiers: 8 });
    await tabKey('keyUp', { modifiers: 8 });
    const passed = [];
    for (let i = 0; i < 3; i++) { await tabKey('rawKeyDown', { autoRepeat: i > 0 }); passed.push(await inFocus()); }
    await tabKey('keyUp');
    check(lane, /^Send/.test(passed[0]) && !/^Send/.test(passed[1]), `Tab held down goes on from the button (${JSON.stringify(passed)})`);
    await tab.run(() => [...document.querySelectorAll('button')].filter((x) => /^Send/.test(x.textContent.trim())).pop().focus());
    await tab.cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r' });
    await tab.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
    await sleep(1000);
    check(lane, await tab.asked() > sent, 'and a new press of Enter on Send boosts');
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
    check(lane, await tab.fees() === 0, 'nobody was paid: no site fee');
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
    // The next song starts. The window stays with its own song, and with its payment
    const title = () => tab.run(() => navigator.mediaSession.metadata.title);
    const songs = () => tab.run(() => [...new Set(window.__songs.splice(0))].join());
    const first = await title();
    check(lane, await songs() === first, `the wallet was asked for the song that plays (${first})`);
    const next = async () => { const was = await title(); await tab.run(() => window.__media.nexttrack()); await sleep(500); return was !== await title(); };
    let moved = await next();
    let box = await tab.win();
    check(lane, moved && /^Processing/.test(box?.button) && await windowNames(tab) === first, `the next song starts: the open window stays on its payment (${box?.button}, ${await windowNames(tab)})`);
    await tab.close();
    await open();
    box = await tab.waitWin('^(Send|Processing)');
    const second = await windowNames(tab);
    check(lane, /^Send/.test(box.button) && !box.status && second === await title() && second !== first, `opened again, it is the window of the song that plays now, and offers Send (${second})`);
    await tab.answer();
    let toasts = await tab.toasts();
    check(lane, /^Send/.test((await tab.win())?.button) && toasts.length === 1 && toasts[0].startsWith(`Boost for “${first}”: `), `the first song is paid: the window of the second one stays, ${JSON.stringify(toasts)}`);
    check(lane, await tab.asked() === rows, 'the wallet got one payment');

    // A boost with no answer, and the next song starts: "I looked in my wallet" is still about the boost of this window
    await tab.press('^Send');
    await tab.waitWin('^I looked', 12000);
    await songs();
    moved = await next();
    box = await tab.win();
    check(lane, moved && box?.button === 'I looked in my wallet' && await windowNames(tab) === second, `the next song starts: the window still says "${box?.button}", for ${await windowNames(tab)}`);
    await tab.looked();
    check(lane, /^Send/.test((await tab.waitWin('^Send', 3000))?.button), 'the listener looked in the wallet: Send is back');
    await sleep(1100);
    await tab.press('^Send');
    await sleep(1200);
    check(lane, await songs() === second, 'and it boosts the song of the window, not the one that plays');
  },

  async nwc(lane, context) {
    const tab = await openTab(context, { webln: false, screen: PHONE });
    const wallet = nwcConnection();
    const cards = () => !!document.querySelector('button[aria-label^="Boost "]');
    await tab.go(`/${wallet.hash}`, cards);
    for (let i = 0; i < 100 && !wallet.asked('get_info').length; i++) await sleep(100);
    // Not the first card: its payees can be addresses, and then the wallet gets no payment to leave without an answer
    const open = () => tab.run(() => document.querySelector('button[aria-label="Boost Bloodshot Lies - The Album"]').click());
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

// Open the window, press Send, and compare what the wallet got. The window has 50 sats.
async function boost(lane, tab, open, want, what) {
  await open();
  const { note, overflow } = await tab.waitWin('^Send 50 sats');
  check(lane, note === '+ 2 sats site fee (52 sats in all)' && overflow <= 0, `${what}: the window says what leaves the wallet ("${note}")`);
  await tab.type(MESSAGE);
  await tab.press('^Send');
  equalPays(lane, await tab.paid(lane, want.length), want, what);
  const toasts = await tab.toasts();
  check(lane, (await tab.win()) === null && toasts.every((t) => /^⚡ Boost sent successfully/.test(t)), `${what}: the window closes, with no problem to tell ${toasts.filter((t) => !t.startsWith('⚡'))}`);
}

lanes.albumPage = async (lane, context) => {
  const tab = await openTab(context, { webln: true, screen: PHONE, fixtures: true });
  const album = () => openAlbum(tab);
  const song = (n) => () => openSong(tab, n);
  await tab.go('/album/e2e-old', boostButton);
  await openAlbum(tab);
  await tab.waitWin('^Send');
  await tab.shot('album-fee-phone');
  await tab.close();
  await boost(lane, tab, album, PAYS.old(50, 'album-id'), 'old Wavlake feed, the album');
  await boost(lane, tab, song(1), PAYS.old(50, 'track-2'), 'old Wavlake feed, song 2');
  await tab.go('/album/e2e-new', boostButton);
  await boost(lane, tab, album, PAYS.new(45, 5), 'new Wavlake feed, the album');
  await boost(lane, tab, song(1), PAYS.new(45, 5), 'new Wavlake feed, a song with no block');
  await openAlbum(tab);
  await tab.waitWin('^Send');
  const amount = (sats) => tab.run((v) => {
    const input = [...document.querySelectorAll('.fixed.inset-0 input[type=number]')].pop();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, sats);
  await amount('1000');
  check(lane, (await tab.waitWin('^Send 1000 sats')).note === '+ 2 sats site fee (1002 sats in all)', 'another amount: the line goes with it');
  await amount('50');
  await tab.waitWin('^Send 50 sats');
  await tab.run(() => [...document.querySelectorAll('button')].find((x) => /Show Payment Splits/.test(x.textContent)).click());
  await sleep(300);
  const splits = await tab.run(() => [...document.querySelectorAll('button')].find((x) => /Hide Payment Splits/.test(x.textContent)).parentElement.textContent);
  check(lane, /among 2 recipients.*Artist.*90\.0%.*45 sats.*Wavlake.*10\.0%.*5 sats/.test(splits), `"Show Payment Splits" lists the same rows: ${splits}`);
  check(lane, (await tab.win()).overflow <= 0, 'no sideways scroll at 390 px');
  await tab.run(() => [...document.querySelectorAll('button')].find((x) => /Hide Payment Splits/.test(x.textContent)).scrollIntoView());
  await tab.shot('album-splits-phone');
  await tab.go('/album/e2e-both', boostButton);
  await boost(lane, tab, song(0), PAYS.both(25, 15, 5, 5), 'both types, a row with no pair and one with a bad customKey');
};

lanes.homePage = async (lane, context) => {
  const tab = await openTab(context, { webln: true, screen: DESKTOP, fixtures: true });
  const card = (title) => () => tab.run((t) => {
    const at = [...document.querySelectorAll('[aria-label^="View album details"]')].find((x) => x.getAttribute('aria-label').includes(t));
    at.querySelector('button[aria-label^="Boost "]').click();
  }, title);
  await tab.go('/', () => document.querySelectorAll('button[aria-label^="Boost "]').length > 3);
  await card('E2E Old')();
  await tab.waitWin('^Send');
  await tab.shot('home-fee-desktop');
  await tab.close();
  await boost(lane, tab, card('E2E Old'), PAYS.old(50, 'album-id'), 'old Wavlake feed');
  await boost(lane, tab, card('E2E New'), PAYS.new(45, 5), 'new Wavlake feed');
  await boost(lane, tab, card('E2E Both'), PAYS.both(25, 15, 5, 5), 'both types');
  await card('E2E New')();
  await tab.waitWin('^Send');
  await tab.run(() => [...document.querySelectorAll('button')].find((x) => /Show Payment Splits/.test(x.textContent)).click());
  await tab.shot('home-splits-desktop');
  await tab.close();
};

lanes.videos = async (lane, context) => {
  const tab = await openTab(context, { webln: true, screen: DESKTOP, fixtures: true });
  // A card is in a .group, the Boost button of the player is not
  const card = (album, button) => () => tab.run((t, b) => {
    const at = [...document.querySelectorAll('.group')].find((x) => x.textContent.includes(t) && x.querySelector('button[title="Boost this video"]'));
    (b ? at.querySelector('button[title="Boost this video"]') : at).click();
  }, album, button);
  const player = () => tab.run(() => [...document.querySelectorAll('button[title="Boost this video"]')].find((x) => !x.closest('.group')).click());
  const video = async (open, id, title, guid, what) => {
    let shown;
    await boost(lane, tab, async () => { await open(); shown = await tab.until(() => [...document.querySelectorAll('.fixed.inset-0 h2')].pop()?.textContent); }, PAYS.old(50, id), what);
    check(lane, shown === title && tab.named === `${title} / ${guid}`, `${what}: the window (${shown}) and the records (${tab.named}) name it`);
  };
  await tab.go('/', () => document.querySelectorAll('button[aria-label^="Boost "]').length > 3);
  await tab.run(() => [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Video').click());
  await tab.until(() => !!document.querySelector('button[title="Boost this video"]'));
  await video(card('E2E Both', true), 'video', 'E2E Both 2', 'E2E Both 2', 'a video, from its card');
  await card('E2E Old', false)();
  await tab.until(() => [...document.querySelectorAll('h2')].some((x) => x.textContent === 'Video Player'));
  await video(player, 'track-1', 'E2E Old 1', 'video of song 1', 'another one, from the player: it pays its song');
  await video(card('E2E Both', true), 'video', 'E2E Both 2', 'E2E Both 2', 'the first one, from its card, while the other one plays');
  await video(player, 'track-1', 'E2E Old 1', 'video of song 1', 'the one that plays, again');

  // A video that starts on the album page is still in the player of the home page. Back to "Tracks" first:
  // while a video is open there, the page draws without end and follows no link (seen 2026-12-19, also live)
  await tab.go('/album/e2e-old', boostButton);
  await tab.run(() => [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Video').click());
  await tab.until(() => !!document.querySelector('button[title="Play video"]'));
  await tab.run(() => [...document.querySelectorAll('button[title="Play video"]')].pop().click());
  await sleep(500);
  await tab.run(() => [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Tracks').click());
  await sleep(300);
  await tab.run(() => document.querySelector('a[title="Back to albums"]').click());
  await tab.until(() => location.pathname === '/' && [...document.querySelectorAll('h2')].some((x) => x.textContent === 'Video Player'));
  await video(player, 'track-1', 'E2E Old 1', 'video of song 1', 'a video that started on the album page');
  check(lane, tab.feeds === 'https://feeds.example/x.xml', `its records name the feed (${tab.feeds})`);
};

const playAlbum = (tab) => tab.run(() => [...document.querySelectorAll('button')].find((x) => /^Play/.test(x.textContent.trim())).click());
const openNowPlaying = (tab) => tab.until(() => {
  if (document.querySelector('[data-boost-button]')) return true;
  [...document.querySelectorAll('.fixed.bottom-0 .cursor-pointer, .fixed.bottom-0 [title*="ow playing" i]')].forEach((x) => x.click());
  return false;
});

lanes.nowPlaying = async (lane, context) => {
  const tab = await openTab(context, { webln: true, screen: PHONE, fixtures: true });
  for (const [path, want, what] of [['e2e-old', PAYS.old(50, 'track-1'), 'old Wavlake feed'], ['e2e-new', PAYS.new(45, 5), 'new Wavlake feed'], ['e2e-both', PAYS.both(25, 15, 5, 5), 'both types']]) {
    await tab.go(`/album/${path}`, boostButton);
    await playAlbum(tab);
    await openNowPlaying(tab);
    await boost(lane, tab, () => tab.run(() => document.querySelector('[data-boost-button]').click()), want, what);
  }
  await shuffleAll(tab);
  await toPromo(tab);
  await boost(lane, tab, () => tab.run(() => document.querySelector('[data-boost-button]').click()), PAYS.promo(50), 'the promo in "Shuffle All"');
};
async function shuffleAll(tab) {
  await tab.go('/', () => document.querySelectorAll('button[aria-label^="Boost "]').length > 3);
  await tab.run(() => [...document.querySelectorAll('button[title="Shuffle All Tracks"]')].pop().click());
  await openNowPlaying(tab);
  // "🎲 Shuffling … tracks" is no word about a payment
  await tab.until(() => document.querySelector('button[aria-label=Close]')?.click() || !document.querySelector('button[aria-label=Close]'));
}
async function toPromo(tab) {
  await tab.until(() => /True Crime Promo$/.test(navigator.mediaSession.metadata?.title) || void document.querySelector('button[title="Next track"]').click());
  await sleep(300);
}

const songBoost = (tab) => tab.run(() => document.querySelector('[data-boost-button]').click());
/** The place in the song that plays. The test's player plays nothing. */
const playAt = (tab, seconds) => tab.run((at) => {
  Object.defineProperty(window.__audio, 'currentTime', { value: at, writable: true, configurable: true });
  window.__audio.dispatchEvent(new Event('timeupdate'));
}, seconds);
const endSong = (tab) => tab.run(() => { window.__audio.dispatchEvent(new Event('ended')); });
const media = (tab, action) => tab.run((a) => window.__media[a](), action);
const hold = (tab, what) => tab.run((w) => { window.__gates[w] = new Promise((open) => { (window.__open ||= {})[w] = open; }); }, what);
const release = async (tab, what) => { await tab.run((w) => window.__open[w](), what); await sleep(500); };
const nowPlays = (tab) => tab.run(() => navigator.mediaSession.metadata?.title);

/** Send in the open window, and compare: the payments, and the song that the records, the note and BoostBox name. */
async function sendNow(lane, tab, want, title, what) {
  await tab.run(() => { window.__notes.length = window.__boxes.length = 0; });
  await tab.type(MESSAGE);
  check(lane, await tab.press('^Send'), `${what}: there is a Send`);
  equalPays(lane, await tab.paid(lane, want.length), want, what);
  const posted = await tab.run(() => window.__notes.concat(window.__boxes).map((x) => JSON.stringify(x)));
  check(lane, posted.length === 2 && posted.every((p) => p.includes(`"${title}"`)), `${what}: the note and BoostBox name ${title}`);
}

lanes.songChange = async (lane, context) => {
  const tab = await openTab(context, { webln: true, screen: PHONE, fixtures: true });
  const click = (title) => tab.run((t) => document.querySelector(`button[title="${t}"]`).click(), title);
  const [one, two] = [['E2E Old 1', 'track-1'], ['E2E Old 2', 'track-2']];
  for (const [what, before, change, [title, id], after] of [
    ['the song ends', () => {}, endSong, one, two[0]],
    ['the lock screen or a media key goes on', () => {}, () => media(tab, 'nexttrack'), one, two[0]],
    ['the lock screen or a media key goes back', () => media(tab, 'nexttrack'), () => media(tab, 'previoustrack'), two, one[0]],
    // Math.random picks the second of the three songs
    ['the song ends, with Shuffle', () => click('Toggle shuffle'), async () => { await tab.run(() => { Math.random = () => 0.4; }); await endSong(tab); }, one, two[0]],
    ['the song ends, with Repeat', () => click('Toggle repeat'), endSong, one, one[0]],
    ['the song ends, with the auto boost on', () => tab.run(() => document.querySelector('button[title^="Auto boost disabled"]').click()), async () => { await endSong(tab); equalPays(lane, await tab.paid(lane, 2), PAYS.old(25, 'track-1'), 'the auto boost pays the song that ended'); }, one, two[0]],
  ]) {
    await tab.go('/album/e2e-old', boostButton);
    await playAlbum(tab);
    await openNowPlaying(tab);
    await before();
    await sleep(300);
    await playAt(tab, 42);
    await songBoost(tab);
    await tab.waitWin('^Send 50 sats');
    const opened = await windowNames(tab);
    await change(tab);
    await sleep(300);
    await playAt(tab, 7);
    await sleep(300);
    check(lane, opened === title && await nowPlays(tab) === after && await windowNames(tab) === title, `${what}: ${await nowPlays(tab)} plays, and the window names ${await windowNames(tab)}`);
    await sendNow(lane, tab, PAYS.old(50, id), title, what);
    check(lane, tab.named === `${title} / ${title}` && tab.places === 'feed E2E Old at 42', `${what}: the records name the song, and the place in it (${tab.named}, ${tab.places})`);
    check(lane, await tab.win() === null, `${what}: paid, and the window closes`);
    await songBoost(tab);
    await tab.waitWin('^Send 50 sats');
    check(lane, await windowNames(tab) === after, `${what}: the next window is for the song that plays (${await windowNames(tab)})`);
  }
  await sendNow(lane, tab, PAYS.old(50, 'track-2'), 'E2E Old 2', 'the next window');

  // The wallet and an address server still work on the boost when the song changes
  await tab.go('/album/e2e-both', boostButton);
  await playAlbum(tab);
  await openNowPlaying(tab);
  await songBoost(tab);
  await tab.waitWin('^Send 50 sats');
  await hold(tab, 'invoice');
  await tab.type(MESSAGE);
  await tab.press('^Send');
  await sleep(500);
  await media(tab, 'nexttrack');
  await sleep(500);
  const running = await tab.win();
  check(lane, await nowPlays(tab) === 'E2E Both 2' && /^Processing/.test(running?.button) && await windowNames(tab) === 'E2E Both 1', `a payment runs and the song changes: the window stays on it (${running?.button}, ${await windowNames(tab)})`);
  await release(tab, 'invoice');
  equalPays(lane, await tab.paid(lane, 5), PAYS.both(25, 15, 5, 5), 'a payment runs and the song changes');
  check(lane, await tab.win() === null && (await tab.toasts()).length === 0, `paid: the window closes, with no toast (${await tab.toasts()})`);
};

lanes.lateAlbum = async (lane, context) => {
  const tab = await openTab(context, { webln: true, screen: PHONE, fixtures: true });
  const home = () => tab.go('/', () => document.querySelectorAll('button[aria-label^="Boost "]').length > 3);
  const play = async (album) => {
    await tab.run((a) => document.querySelector(`[aria-label^="View album details for ${a}"] button[aria-label^="Play "]`).click(), album);
    await openNowPlaying(tab);
    await sleep(300);
  };
  // The data of the first album comes when the second one plays already
  await home();
  await hold(tab, 'e2e-old');
  await play('E2E Old');
  await tab.run(() => document.querySelector('button[title=Close]').click());
  await sleep(500);
  await play('E2E Nobody');
  await release(tab, 'e2e-old');
  await songBoost(tab);
  const box = await tab.waitWin('^(Send|Connect)');
  check(lane, await windowNames(tab) === 'E2E Nobody 1' && box.disabled && /names nobody to pay/.test(box.status), `the data of another album comes late: its artist is not paid for this song (${box.button}, "${box.status}")`);
  await tab.press('^Send');
  equalPays(lane, await tab.paid(lane, 0), [], 'and the wallet gets nothing');

  // The data of the own album comes when the window is open already, and after it the next song starts
  await home();
  await hold(tab, 'e2e-both');
  await play('E2E Both');
  await playAt(tab, 42);
  await songBoost(tab);
  await tab.waitWin('^Send 50 sats');
  await release(tab, 'e2e-both');
  await media(tab, 'nexttrack');
  await sleep(300);
  await sendNow(lane, tab, PAYS.both(25, 15, 5, 5), 'E2E Both 1', 'the data of the album comes late');
  check(lane, tab.named === 'E2E Both 1 / E2E Both 1' && tab.places === 'feed E2E Both at 42', `the records name the song and its feed (${tab.named}, ${tab.places})`);

  // A song that names nobody, and the album data brings a payee: as before, the window then offers Send
  await home();
  await hold(tab, 'e2e-nobody');
  await play('E2E Nobody');
  await songBoost(tab);
  const early = await tab.waitWin('^(Send|Connect)');
  await media(tab, 'nexttrack');
  await tab.run(() => { window.__fixtures.find((a) => a.title === 'E2E Nobody').value = window.__fixtures.find((a) => a.title === 'E2E Old').value; });
  await release(tab, 'e2e-nobody');
  check(lane, early.disabled && !(await tab.win()).disabled, `nobody to pay, until the data of its album names somebody (${early.status})`);
  await sendNow(lane, tab, PAYS.old(50, 'album-id'), 'E2E Nobody 1', 'the payees come with the album data');
};

lanes.otherWindows = async (lane, context) => {
  const tab = await openTab(context, { webln: true, screen: DESKTOP, fixtures: true });
  const stays = async (open, want, title, what, change = () => media(tab, 'nexttrack')) => {
    await open();
    await tab.waitWin('^Send 50 sats');
    const was = await nowPlays(tab);
    await change();
    await sleep(500);
    check(lane, was !== await nowPlays(tab) && await windowNames(tab) === title, `${what}: ${await nowPlays(tab)} plays after ${was}, and the window names ${await windowNames(tab)}`);
    await sendNow(lane, tab, want, title, `${what}, the song changed`);
  };
  await tab.go('/album/e2e-old', boostButton);
  await playAlbum(tab);
  await sleep(500);
  await stays(() => openAlbum(tab), PAYS.old(50, 'album-id'), 'E2E Old', 'the album page, the album', () => endSong(tab));
  await tab.run(() => window.__media.previoustrack());
  await sleep(300);
  await stays(() => openSong(tab, 0), PAYS.old(50, 'track-1'), 'E2E Old 1', 'the album page, a song', () => endSong(tab));

  await tab.go('/', () => document.querySelectorAll('button[aria-label^="Boost "]').length > 3);
  const card = (title, button) => tab.run((t, b) => document.querySelector(`[aria-label^="View album details for ${t}"] button[aria-label^="${b} "]`).click(), title, button);
  await card('E2E Old', 'Play');
  await openNowPlaying(tab);
  await tab.run(() => document.querySelector('button[title=Close]').click());
  await sleep(500);
  await stays(() => card('E2E New', 'Boost'), PAYS.new(45, 5), 'E2E New', 'the home page, an album');
  await media(tab, 'previoustrack');
  await tab.run(() => [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Video').click());
  await tab.until(() => !!document.querySelector('button[title="Boost this video"]'));
  await stays(() => tab.run(() => [...document.querySelectorAll('.group')].find((x) => x.textContent.includes('E2E Both')).querySelector('button[title="Boost this video"]').click()), PAYS.old(50, 'video'), 'E2E Both 2', 'the home page, a video');
};

lanes.autoBoost = async (lane, context) => {
  const tab = await openTab(context, { webln: true, screen: PHONE, fixtures: true });
  const turnOn = () => tab.run(() => document.querySelector('button[title^="Auto boost disabled"]').click());
  const end = () => tab.run(() => { window.__audio.dispatchEvent(new Event('ended')); });
  const WHOLE = '25 sats + 2 sats site fee (27 sats in all)';
  const autoTitle = () => tab.run(() => document.querySelector('button[title^="Auto boost"]').title);
  const autoShot = async (name) => {
    check(lane, await tab.run(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 0 && await tab.run(() => [...document.querySelectorAll('[data-behind-dialog=keep] button[aria-label=Close]')].every((t) => { const r = t.parentElement.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })), `${name}: the toast fits on the phone`);
    await tab.shot(name);
  };
  for (const [path, want, what] of [['e2e-old', PAYS.old(25, 'track-1'), 'old Wavlake feed'], ['e2e-new', PAYS.new(22, 2), 'new Wavlake feed'], ['e2e-both', PAYS.both(12, 7, 2, 2), 'both types']]) {
    await tab.go(`/album/${path}`, boostButton);
    await playAlbum(tab);
    await openNowPlaying(tab);
    await end();
    await sleep(800);
    check(lane, await tab.run(() => window.__paid.keysends.length) === 0, 'auto boost is off: the end of a song pays nothing');
    await tab.run(() => document.querySelector('button[title="Previous track"]')?.click());
    await sleep(300);
    const off = await autoTitle();
    await turnOn();
    await sleep(300);
    const on = (await tab.toasts()).find((t) => t.startsWith('🔥')) || '';
    check(lane, off === `Auto boost disabled - ${WHOLE}` && await autoTitle() === `Auto boost enabled - ${WHOLE}` && on.startsWith(`🔥 Auto boost enabled! Songs will auto boost ${WHOLE} when finished`), `the button and a toast say what leaves the wallet: "${off}", "${on}"`);
    if (path === 'e2e-old') await autoShot('auto-on-phone');
    await end();
    equalPays(lane, await tab.paid(lane, want.length), want, `${what}, at the end of a song`);
    check(lane, (await tab.toasts()).some((t) => t.startsWith(`⚡ Auto boosted "E2E ${path === 'e2e-old' ? 'Old' : path === 'e2e-new' ? 'New' : 'Both'} 1" with ${WHOLE}!`)), 'and a toast says so');
    if (path === 'e2e-old') await autoShot('auto-boosted-phone');
  }

  await tab.go('/album/e2e-nobody', boostButton);
  await playAlbum(tab);
  await openNowPlaying(tab);
  await turnOn();
  await sleep(300);
  await end();
  await sleep(1500);
  equalPays(lane, await tab.paid(lane, 0), [], 'a feed that names nobody: nothing, not even the site fee');
  const toasts = await tab.toasts();
  check(lane, toasts.some((t) => /^No auto boost for "E2E Nobody 1": its feed names nobody to pay/.test(t)) && !toasts.some((t) => /boosted "/.test(t)), `and a toast says so: ${JSON.stringify(toasts)}`);
  await tab.shot('auto-nobody-phone');

  // The song's own list comes along from every place that starts a queue
  await tab.go('/publisher/e2e-doerfel', () => !!document.querySelector('button[title="Play E2E New"]'));
  await tab.run(() => document.querySelector('button[title="Play E2E New"]').click());
  await openNowPlaying(tab);
  await turnOn();
  await sleep(300);
  await end();
  equalPays(lane, await tab.paid(lane, 3), PAYS.new(22, 2), 'new Wavlake feed, played from the artist page');

  await tab.go('/', () => document.querySelectorAll('button[aria-label^="Boost "]').length > 3);
  await tab.run(() => document.querySelector('[aria-label^="View album details for E2E New"] button[aria-label^="Play "]').click());
  await openNowPlaying(tab);
  await turnOn();
  await sleep(300);
  await end();
  equalPays(lane, await tab.paid(lane, 3), PAYS.new(22, 2), 'new Wavlake feed, played from the home page');

  await shuffleAll(tab);
  await turnOn();
  // The queue is in a random order: go on to the first song of the new feed
  await tab.until(() => /^E2E New/.test(navigator.mediaSession.metadata?.title) || void document.querySelector('button[title="Next track"]').click());
  await sleep(300);
  await end();
  equalPays(lane, await tab.paid(lane, 3), PAYS.new(22, 2), 'new Wavlake feed, in "Shuffle All"');

  // The promo: its payee is in the code, not in a feed
  await toPromo(tab);
  await end();
  equalPays(lane, await tab.paid(lane, 2), PAYS.promo(25), 'the promo in "Shuffle All", at its end');
};

lanes.nwcRecords = async (lane, context) => {
  const tab = await openTab(context, { webln: false, screen: DESKTOP, fixtures: true });
  const wallet = nwcConnection({ pays: true });
  const paid = async (from, count) => {
    for (let i = 0; i < 200 && wallet.asked('pay_').length < from + count; i++) await sleep(100);
    await sleep(700);
    const asked = await tab.run(() => window.__invoices.splice(0));
    return wallet.asked('pay_').slice(from).filter(({ params }) => params.pubkey !== NODE.gone).map(({ method, params }) => {
      if (method === 'pay_invoice') return asked.splice(asked.findIndex((a) => a.invoice === params.invoice), 1)[0]?.line;
      check(lane, params.tlv_records.every((r) => Number.isInteger(r.type) && /^([0-9a-f]{2})+$/.test(r.value)), 'each record has a number and hex');
      return keysendLine(lane, params.pubkey, params.amount / 1000, Object.fromEntries(params.tlv_records.map((r) => [r.type, Buffer.from(r.value, 'hex').toString()])));
    });
  };
  for (const [path, open, want, what] of [['e2e-old', () => openAlbum(tab), PAYS.old(50, 'album-id'), 'old Wavlake feed, the album'], ['e2e-new', () => openSong(tab, 0), PAYS.new(45, 5), 'new Wavlake feed, a song'], ['e2e-both', () => openSong(tab, 0), PAYS.both(25, 15, 5, 5), 'both types'], ['e2e-offline', () => openAlbum(tab), PAYS.offline, 'a node that is offline stops no other payee']]) {
    const infos = wallet.asked('get_info').length;
    await tab.go(`/album/${path}${wallet.hash}`, boostButton);
    for (let i = 0; i < 100 && wallet.asked('get_info').length === infos; i++) await sleep(100);
    const before = wallet.asked('pay_').length;
    await open();
    await tab.waitWin('^Send 50 sats', 30000);
    await tab.type(MESSAGE);
    await tab.press('^Send');
    equalPays(lane, await paid(before, want.length), want, `${what}, over NWC`);
  }
  await saysWhoIsGone(lane, tab);

  // An extension with no keysend beside the NWC wallet: the app pays row after row over NWC, and the site fee too
  await tab.go('/album/e2e-old', boostButton);
  await tab.run(() => { window.webln = { enabled: true, enable: async () => {}, sendPayment: async () => {} }; });
  const before = wallet.asked('pay_').length;
  await openAlbum(tab);
  await tab.waitWin('^Send 50 sats', 30000);
  await tab.type(MESSAGE);
  await tab.press('^Send');
  equalPays(lane, await paid(before, 2), PAYS.old(50, 'album-id'), 'old Wavlake feed, row after row over NWC');
};

async function saysWhoIsGone(lane, tab) {
  const toasts = (await tab.toasts()).filter((t) => !t.startsWith('⚡'));
  check(lane, toasts.join() === 'Boost sent, but 1 of 3 payments had a problem. Gone: no route.', `the listener reads who was not paid: ${JSON.stringify(toasts)}`);
}
lanes.offline = async (lane, context) => {
  const tab = await openTab(context, { webln: true, screen: PHONE, fixtures: true });
  await tab.go('/album/e2e-offline', boostButton);
  await openAlbum(tab);
  await tab.waitWin('^Send 50 sats');
  await tab.type(MESSAGE);
  await tab.press('^Send');
  equalPays(lane, await tab.paid(lane, PAYS.offline.length), PAYS.offline, 'a node that is offline stops no other payee');
  await saysWhoIsGone(lane, tab);
};

lanes.nobody = async (lane, context) => {
  const tab = await openTab(context, { webln: true, screen: PHONE, fixtures: true });
  const line = () => tab.run(() => [...document.querySelectorAll('p')].filter((x) => x.textContent.startsWith('No boost here')).pop()?.textContent);
  const noSend = async (open, what) => {
    await open();
    const box = await tab.waitWin('^Send');
    check(lane, box?.disabled && box.note === await line() && box.note === 'No boost here: its feed names nobody to pay.' && box.overflow <= 0, `${what}: a line and no Send ("${await line()}", ${box?.button})`);
    await tab.press('^Send');
  };
  await tab.go('/album/e2e-nobody', boostButton);
  await noSend(() => openAlbum(tab), 'the album');
  await tab.shot('album-nobody-phone');
  await tab.close();
  await noSend(() => openSong(tab, 0), 'a song');
  await tab.close();
  await playAlbum(tab);
  await openNowPlaying(tab);
  await noSend(() => tab.run(() => document.querySelector('[data-boost-button]').click()), 'Now Playing');
  await tab.shot('nowplaying-nobody-phone');
  await tab.go('/', () => document.querySelectorAll('button[aria-label^="Boost "]').length > 3);
  await noSend(() => tab.run(() => [...document.querySelectorAll('[aria-label^="View album details"]')].find((x) => x.getAttribute('aria-label').includes('E2E Nobody')).querySelector('button[aria-label^="Boost "]').click()), 'the home page');
  equalPays(lane, await tab.paid(lane, 0), [], 'the wallet gets nothing, and no site fee');
  check(lane, await tab.fees() === 0 && (await tab.toasts()).length === 0, 'and no address server is asked');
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
