// Browser test: the site without a mouse and without a screen, at 390 and 1280 px (docs/accessibility.md).
//
//   node scripts/e2e-keyboard.mjs <base-url>
//   E2E_LANES=album-390,page-1280 node scripts/e2e-keyboard.mjs <base-url>   # some lanes only
//
// Needs a running app (dev, or next start) and nothing else: the albums, the songs and the wallet are made
// here, no payment leaves the page, and the page opens no socket. Real key events only (Input.dispatchKeyEvent);
// names and roles come from Chrome's accessibility tree, contrast from the pixels of a screenshot.
// Lines with "as before" were true before 2026-12-26 too; every other one failed then.
//   album  choose a song, seek, volume, full player, boost window, a payment that runs, the live region
//   held   Auto boost and Repeat on: a seek to the end by key or mouse pays nothing, a song that was heard pays once
//   mouse  a click on a row, a drag of the seek knob by touch, the video tab
//   home   filters, menu, boost window, video list
//   page   zoom, field size, contrast, reduced motion, landmarks and headings
//   window each boost window with the player bar on the page: nothing covers a control, also on a low screen and
//          with the keyboard of a phone open (a smaller visualViewport); and a toast covers no control
// Chrome runs muted on a throwaway profile, which it deletes.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';

const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SCREENS = {
  390: { width: 390, height: 844, deviceScaleFactor: 1, mobile: true },
  1280: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
let checks = 0;
function check(lane, condition, message) {
  checks++;
  if (!condition) failures.push(`${lane}: ${message}`);
  console.log(`${condition ? '  ok  ' : '  FAIL'} [${lane}] ${message}`);
}

// ---------- albums, songs and a wallet ----------
const value = { type: 'lightning', method: 'keysend', recipients: [{ type: 'node', name: 'Artist', address: `02${'a'.repeat(64)}`, split: 100 }] };
const song = (title, url, more) => ({ title, url, duration: '4:05', guid: title, value, ...more });
const album = (title, tracks) => ({
  title, artist: 'E2E Doerfel', description: '', coverArt: '/placeholder-episode.jpg', releaseDate: '2026-01-01', feedGuid: title, feedUrl: 'https://feeds.example/x.xml', value,
  tracks: tracks.map((t, i) => ({ trackNumber: i + 1, ...t })),
});
const ALBUMS = [
  { ...album('E2E Keys', [
    song('First Song', '/e2e-1.wav'), song('Second Song', '/e2e-2.wav'), song('Broken Song', '/e2e-broken.wav'),
    song('Filmed Song', undefined, { videoUrl: '/e2e-film.mp4' }),
  ]), funding: [{ url: 'https://example.com/give', message: 'Give' }] },
  album('E2E Other', [song('Other Song', '/e2e-3.wav')]),
];
/** 245 seconds of silence */
const WAV = (() => {
  const rate = 3000, size = rate * 245, b = Buffer.alloc(44 + size, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + size, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28);
  b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(size, 40);
  return b;
})();

/** Runs in the page before its own code. */
function inPage(albums) {
  // `next dev` keeps its own socket, or the page does not start
  window.WebSocket = new Proxy(window.WebSocket, { construct: (T, args) => {
    if (!String(args[0]).startsWith(`ws://${location.host}/_next/`)) throw new Error('e2e: no socket leaves this page');
    return new T(...args);
  } });
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = String(input?.url || input);
    const json = (body) => Promise.resolve(new Response(JSON.stringify(body)));
    if (/\/api\/nostr\/publish|\/api\/boostbox|\/lnurlp\//.test(url)) return Promise.reject(new Error('e2e: nothing is posted'));
    const one = /\/api\/album\/(e2e-[^?]*)/.exec(url);
    if (one) return json({ success: true, album: albums.find((a) => a.title.toLowerCase().replace(/ /g, '-') === one[1]) });
    if (url.includes('/api/albums-static-cached')) return json({ albums });
    return realFetch(input, init);
  };
  // A wallet that asks nobody and never answers: the payment stays under way
  window.__asked = 0;
  window.webln = { enabled: true, enable: async () => {}, keysend: () => { window.__asked++; return new Promise(() => {}); }, sendPayment: () => new Promise(() => {}) };
  localStorage.setItem('lightning_enabled', 'true');
  // The keyboard of a phone: it makes the visual viewport smaller, and the page keeps its size
  let keyboard = 0;
  const { get } = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'height');
  Object.defineProperty(VisualViewport.prototype, 'height', { get() { return get.call(this) - keyboard; } });
  window.__keyboard = (px) => { keyboard = px; window.visualViewport.dispatchEvent(new Event('resize')); };
  // Each start of a song, and the element that plays
  window.__starts = [];
  const { play } = HTMLMediaElement.prototype;
  HTMLMediaElement.prototype.play = function () { window.__media = this; window.__starts.push(`${this.tagName} ${this.currentSrc || this.src}`); return play.call(this); };
  // Everything that a live region says about the player
  window.__said = [];
  document.addEventListener('DOMContentLoaded', () => new MutationObserver((changes) => {
    const regions = new Set(changes.map((c) => (c.target.nodeType === 1 ? c.target : c.target.parentElement)?.closest('[aria-live],[role=status],[role=alert]')).filter(Boolean));
    regions.forEach((r) => { const text = r.textContent.trim(); if (/Song|Video error/.test(text)) window.__said.push(text); });
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true }));
}

// ---------- CDP ----------
const profile = mkdtempSync(join(tmpdir(), `chrome-${process.env.CLAUDE_CODE_SESSION_ID || 'e2e'}-keyboard-`));
const chrome = spawn(CHROME, [
  '--headless=new', '--mute-audio', '--disable-features=MacAppCodeSignClone', '--no-first-run', '--autoplay-policy=no-user-gesture-required',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const exited = new Promise((r) => chrome.once('exit', r));
const endpoint = await new Promise((resolve, reject) => {
  let text = '';
  chrome.stderr.on('data', (d) => { text += d; const m = text.match(/listening on (ws:\S+)/); if (m) resolve(m[1]); });
  chrome.once('error', reject);
  setTimeout(() => reject(new Error('Chrome did not start')), 30000).unref();
});
const ws = new WebSocket(endpoint, { maxPayload: 1e8 });
await new Promise((r) => ws.once('open', r));
let nextId = 1;
const waiting = new Map();
const onEvent = new Map(); // sessionId -> handler
ws.on('message', (data) => {
  const m = JSON.parse(data);
  if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); } else onEvent.get(m.sessionId)?.(m);
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = nextId++;
  const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`${method}: no answer in 20 s`)); }, 20000);
  waiting.set(id, (m) => { clearTimeout(timer); if (m.error) reject(new Error(`${method}: ${m.error.message}`)); else resolve(m.result); });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});

const KEYS = {
  Tab: ['Tab', 9], Enter: ['Enter', 13, '\r'], Space: [' ', 32, ' '], Escape: ['Escape', 27],
  ArrowRight: ['ArrowRight', 39], ArrowLeft: ['ArrowLeft', 37],
};

async function openTab(screen) {
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  await cdp('Page.enable');
  await cdp('Accessibility.enable');
  await cdp('Emulation.setDeviceMetricsOverride', screen);
  if (screen.mobile) await cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${inPage})(${JSON.stringify(ALBUMS)})` });
  onEvent.set(sessionId, ({ method, params }) => {
    if (method !== 'Fetch.requestPaused') return;
    const { requestId, request } = params;
    const range = /bytes=(\d+)-(\d*)/.exec(request.headers.Range || request.headers.range || '');
    const from = Number(range?.[1] || 0), to = Number(range?.[2] || WAV.length - 1);
    const broken = !/e2e-\d\.wav/.test(request.url);
    cdp('Fetch.fulfillRequest', broken ? { requestId, responseCode: 404 } : {
      requestId, responseCode: range ? 206 : 200, body: WAV.subarray(from, to + 1).toString('base64'),
      responseHeaders: Object.entries({
        'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': String(to + 1 - from),
        ...(range ? { 'Content-Range': `bytes ${from}-${to}/${WAV.length}` } : {}),
      }).map(([name, v]) => ({ name, value: v })),
    }).catch(() => {});
  });
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/e2e-*.wav*' }, { urlPattern: '*/e2e-*.mp4*' }] });

  const run = async (fn, ...args) => {
    const r = await cdp('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (fn, args = [], ms = 8000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(50)) if (await run(fn, ...args).catch(() => false)) return true;
    return false;
  };
  const node = (n) => n && {
    role: n.role?.value, name: n.name?.value ?? '',
    ...Object.fromEntries((n.properties || []).map((p) => [p.name, p.value.value])),
  };
  const tab = {
    run, until, cdp,
    close: () => send('Target.closeTarget', { targetId }).catch(() => {}),
    go: async (path, ready) => {
      await cdp('Page.navigate', { url: BASE + path });
      if (!await until(ready, [], 30000)) throw new Error(`${path} did not get ready: ${await run(() => `${document.readyState}, ${document.body?.innerText.slice(0, 200)}`).catch((e) => e.message)}`);
      await sleep(500); // React takes the page over
    },
    key: async (name, modifiers = 0) => {
      const [key, code, text] = KEYS[name];
      const common = { key, code: name, windowsVirtualKeyCode: code, modifiers };
      await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...common, ...(text ? { text } : {}) });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...common });
      await sleep(30);
    },
    /** What a screen reader says about the control in focus. */
    focus: async () => {
      const { result } = await cdp('Runtime.evaluate', { expression: 'document.activeElement' });
      const { nodes } = await cdp('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false });
      // The tree of CDP gives the bare number of a range input ("3"), also when it has an aria-valuetext
      return { ...node(nodes[0]), valuetext: await run(() => document.activeElement.getAttribute('aria-valuetext')) };
    },
    /** Presses Tab until the control in focus has this name. Null when it does not come. */
    tabTo: async (pattern, limit = 60) => {
      for (let i = 0; i < limit; i++) {
        await tab.key('Tab');
        const f = await tab.focus();
        if (pattern.test(`${f.role} ${f.name}`)) return f;
      }
      return null;
    },
    /** Every element that a screen reader can reach. */
    tree: async () => (await cdp('Accessibility.getFullAXTree')).nodes.filter((n) => !n.ignored).map(node),
    dialog: async () => (await tab.tree()).filter((n) => n.role === 'dialog').pop(),
    said: () => run(() => window.__said.splice(0)),
    media: () => run(() => ({ starts: window.__starts.map((s) => s.replace(/^(\w+) .*(e2e-\w+).*$/, '$1 $2')), time: window.__media?.currentTime ?? -1, paused: window.__media?.paused })),
    /** The lowest contrast of a text with the pixels behind it. */
    contrast: async (pattern) => {
      const found = await run((p) => {
        const e = [...document.querySelectorAll('button,a,h2')].find((x) => x.getClientRects().length && new RegExp(p).test(x.textContent.trim()));
        e.scrollIntoView({ block: 'center', behavior: 'instant' });
        const color = getComputedStyle(e).color.match(/[\d.]+/g).slice(0, 3).map(Number);
        e.style.transition = 'none';
        e.style.color = 'transparent';
        const r = e.getBoundingClientRect();
        window.__restore = () => { e.style.color = ''; e.style.transition = ''; };
        return { color, box: [r.x + 4, r.y + 4, r.width - 8, r.height - 8] };
      }, pattern.source);
      await sleep(300);
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      return run(async (png, { color, box }) => {
        window.__restore();
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))]));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
        canvas.drawImage(bitmap, 0, 0);
        const { data: px } = canvas.getImageData(...box.map(Math.round));
        const light = (rgb) => { const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const text = light(color);
        let worst = 21;
        for (let i = 0; i < px.length; i += 4) {
          const [a, b] = [text, light([px[i], px[i + 1], px[i + 2]])];
          worst = Math.min(worst, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));
        }
        return Math.round(worst * 100) / 100;
      }, data, found);
    },
  };
  return tab;
}

// ---------- parts of more than one lane ----------
const inDialog = () => document.activeElement.closest('[role=dialog]') !== null;

/** A dialog is open: its name, and Tab and Shift+Tab stay in it. */
async function checkDialog(lane, tab, name, what) {
  const d = await tab.dialog();
  check(lane, d?.name === name, `${what}: a dialog with the name "${name}"${d ? '' : ' (there is no dialog)'}`);
  check(lane, await tab.run(inDialog), `${what}: the focus goes in`);
  await tab.key('Tab');
  check(lane, await tab.run(() => {
    const d = [...document.querySelectorAll('[role=dialog]')].pop();
    return !!d && document.activeElement === [...d.querySelectorAll('a[href],button,input,textarea')].find((e) => e.getClientRects().length && !e.disabled);
  }), `${what}: the first Tab goes to its first control`);
  const seen = new Set();
  let out = 0;
  for (const modifiers of [0, 8]) for (let i = 0; i < 16; i++) {
    await tab.key('Tab', modifiers);
    const f = await tab.focus();
    seen.add(`${f.role} "${f.name}"`);
    if (!await tab.run(inDialog)) out++;
  }
  check(lane, out === 0, `${what}: 16 times Tab and 16 times Shift+Tab stay in it (${out} times out)`);
  const nameless = [...seen].filter((s) => s.endsWith('""'));
  check(lane, !!d && nameless.length === 0, `${what}: each control has a name (${nameless.join(', ') || [...seen].join(', ')})`);
}
/** Escape closes it, and the focus is on the control that opened it. */
async function checkEscape(lane, tab, name, back, what) {
  await tab.key('Escape');
  await sleep(200);
  const f = await tab.focus();
  const still = (await tab.tree()).some((n) => n.role === 'dialog' && n.name === name);
  check(lane, !still && back.test(`${f.role} ${f.name}`), `${what}: Escape closes it, and the focus comes back (on ${f.role} "${f.name}")`);
}
const hitHeight = (name) => {
  const e = [...document.querySelectorAll('input[type=range]')].find((x) => x.getClientRects().length && x.getAttribute('aria-label') === name);
  return Math.round(e?.getBoundingClientRect().height ?? 0);
};

// ---------- lanes ----------
async function albumLane(lane, tab, screen) {
  await tab.go('/album/e2e-keys', () => /Second Song/.test(document.body.innerText));

  // A song by keys
  const second = await tab.tabTo(/^button Play Second Song$/);
  check(lane, !!second, 'Tab reaches a button "Play Second Song"');
  if (second) await tab.key('Enter');
  await tab.until(() => window.__media?.currentTime > 0.2);
  let m = await tab.media();
  check(lane, m.starts.join() === 'AUDIO e2e-2' && m.time > 0, `Enter starts the second song once (${m.starts.join(', ') || 'nothing'})`);
  await sleep(2500);
  const said = await tab.said();
  check(lane, said.join() === 'Track: Second Song by E2E Doerfel', `a live region says the song once, and nothing at each second (${said.join(' | ') || 'nothing'})`);
  if (!second) { // go on with a click, so that the other lines say something about the old code too
    await tab.run(() => [...document.querySelectorAll('h3')].find((x) => x.textContent === 'Second Song').click());
    await tab.until(() => window.__media?.currentTime > 0.2);
  }

  // Seek and volume
  const seek = await tab.tabTo(/^slider Seek$/, 80);
  check(lane, /^0:\d\d of 4:05$/.test(seek?.valuetext), `Tab reaches a slider "Seek" that says "0:02 of 4:05" (${seek?.valuetext ?? 'not there'})`);
  if (seek) {
    m = await tab.media();
    for (let i = 0; i < 4; i++) await tab.key('ArrowRight');
    const ahead = (await tab.media()).time - m.time;
    await tab.key('ArrowLeft');
    const back = (await tab.media()).time - m.time;
    check(lane, ahead > 18 && ahead < 24 && back > 13 && back < 19.5, `4 times the right arrow: ${ahead.toFixed(1)} s ahead; then the left arrow: ${back.toFixed(1)} s`);
    const text = (await tab.focus()).valuetext;
    check(lane, /^0:(1[5-9]|2\d) of 4:05$/.test(text), `the slider says the new time (${text})`);
  } else check(lane, false, 'the arrow keys seek');
  const height = await tab.run(hitHeight, 'Seek');
  check(lane, height >= 24, `the seek slider takes a press on ${height} px (24 or more)`);
  if (await tab.run(() => [...document.querySelectorAll('.fixed.bottom-0 input[type=range]')].filter((x) => x.getClientRects().length).length > 1)) {
    const volume = await tab.tabTo(/^slider Volume$/, 20);
    check(lane, volume?.valuetext === '100%', `a slider "Volume" that says "100%" (${volume?.valuetext ?? 'not there'})`);
    if (volume) await tab.key('ArrowLeft');
    const now = await tab.run(() => window.__media.volume);
    check(lane, now > 0.9 && now < 1, `the left arrow makes it less loud (${now})`);
  }

  // The full player
  const opener = /^button Open full player: Second Song/;
  const open = await tab.tabTo(opener, 80);
  check(lane, !!open, 'Tab reaches a button that opens the full player and names the song');
  if (open) await tab.key('Enter');
  else await tab.run(() => [...document.querySelectorAll('.fixed.bottom-0 .cursor-pointer')].filter((x) => x.getClientRects().length && x.tagName !== 'INPUT')[0].click());
  await sleep(400);
  await checkDialog(lane, tab, 'Player', 'full player');
  const large = await tab.tabTo(/^slider Seek$/, 20);
  check(lane, / of 4:05$/.test(large?.valuetext) && await tab.run(() => document.activeElement.getBoundingClientRect().height >= 44), `full player: a slider "Seek" of 44 px or more that says the time (${large?.valuetext ?? 'not there'})`);
  const boost = await tab.tabTo(/^button Boost/, 20);
  if (boost) {
    await tab.key('Enter');
    await sleep(300);
    await checkDialog(lane, tab, 'Boost Second Song', 'boost window of the player');
    if (screen.mobile) {
      const sizes = await tab.run(() => [...(document.activeElement.closest('[role=dialog]')?.querySelectorAll('input,textarea') ?? [])].map((e) => getComputedStyle(e).fontSize));
      check(lane, sizes.length === 3 && sizes.every((px) => parseFloat(px) >= 16), `boost window of the player: the text of each field is 16 px or more (${sizes.join(', ') || 'no fields'})`);
    }
    await tab.key('Escape');
    await sleep(200);
    const left = (await tab.tree()).filter((n) => n.role === 'dialog').map((n) => n.name).join();
    check(lane, left === 'Player', `boost window of the player: Escape closes this window only (still open: ${left || 'nothing'})`);
  } else check(lane, false, 'Tab reaches the Boost button of the full player');
  await checkEscape(lane, tab, 'Player', opener, 'full player');

  // A song that cannot play
  await tab.run(() => document.activeElement.blur());
  await tab.said();
  await tab.run(() => [...document.querySelectorAll('h3')].find((x) => x.textContent === 'Broken Song').click());
  await sleep(2500);
  const errors = (await tab.said()).filter((s) => /cannot play/.test(s));
  check(lane, errors.join() === 'Broken Song cannot play', `a live region says once that a song cannot play (${errors.join(' | ') || 'nothing'})`);

  // The boost window of a song, and a payment that runs
  await tab.go('/album/e2e-keys', () => /Second Song/.test(document.body.innerText));
  const boostSong = /^button Boost Second Song$/;
  const has = await tab.tabTo(boostSong);
  check(lane, !!has, 'the Boost button of a song names the song');
  if (has) await tab.key('Enter');
  else await tab.run(() => [...document.querySelectorAll('button')].filter((x) => x.textContent.trim() === 'Boost')[2].click());
  await sleep(300);
  await checkDialog(lane, tab, 'Boost Second Song', 'boost window');
  await checkEscape(lane, tab, 'Boost Second Song', boostSong, 'boost window');
  const reopen = async () => {
    await tab.run(() => [...document.querySelectorAll('button')].filter((x) => x.textContent.trim() === 'Boost')[2].click());
    await sleep(300);
    return tab.run(() => { const b = [...document.querySelectorAll('textarea')].pop().closest('.fixed').querySelectorAll('button'); return b[b.length - 1].textContent.trim(); });
  };
  const before = await reopen();
  if (await tab.tabTo(/^button Send \d+ sats/, 20)) await tab.key('Enter');
  await tab.until(() => window.__asked > 0);
  await tab.key('Escape');
  await sleep(200);
  const closed = await tab.run(() => !document.querySelector('textarea'));
  const afterEscape = await reopen();
  await tab.run(() => [...document.querySelectorAll('textarea')].pop().closest('.fixed').querySelector('button').click()); // its close button
  await sleep(200);
  const afterButton = await reopen();
  const asked = await tab.run(() => window.__asked);
  check(lane, closed && before !== afterEscape && afterEscape === afterButton && asked === 1, `Escape while a payment runs does what the close button does: "${before}", then "${afterEscape}" and "${afterButton}", ${asked} payment asked`);
}

async function mouseLane(lane, tab, screen) {
  await tab.go('/album/e2e-keys', () => /Second Song/.test(document.body.innerText));
  const click = (selector, text) => tab.run(async (s, t) => {
    const e = [...document.querySelectorAll(s)].find((x) => x.textContent.trim() === t);
    e.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = e.getBoundingClientRect();
    return [r.x + 10, r.y + r.height / 2];
  }, selector, text).then(async ([x, y]) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await tab.cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    await sleep(700);
  });
  await click('h3', 'First Song');
  await tab.until(() => window.__media?.currentTime > 0.2);
  let { starts } = await tab.media();
  check(lane, starts.join() === 'AUDIO e2e-1', `as before: a click on the row starts the song once (${starts.join(', ')})`);
  if (screen.mobile) {
    // A tap on the bar, then a drag of the knob from the start to the middle
    const [x, y, width, tapX, tapY] = await tab.run(() => {
      const r = [...document.querySelectorAll('.fixed.bottom-0 input[type=range]')].find((e) => e.getClientRects().length).getBoundingClientRect();
      const t = [...document.querySelectorAll('.fixed.bottom-0 span')].find((e) => /^\d:\d\d$/.test(e.textContent)).getBoundingClientRect();
      return [r.x, r.y + r.height / 2, r.width, t.x + t.width / 2, t.y + t.height / 2];
    });
    const touch = (type, px, py) => tab.cdp('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: px, y: py }] });
    await touch('touchStart', tapX, tapY);
    await touch('touchEnd');
    await touch('touchStart', x + 6, y);
    for (let i = 1; i <= 10; i++) { await touch('touchMove', x + 6 + (width / 2 - 6) * (i / 10), y); await sleep(20); }
    await touch('touchEnd');
    await sleep(700);
    const m = await tab.media();
    check(lane, m.starts.join() === 'AUDIO e2e-1' && m.time > 110 && m.time < 135, `as before: a drag of the seek knob to the middle goes there, and is no swipe to another song (${Math.round(m.time)} s, ${m.starts.join(', ')})`);
  }
  await click('button', 'Video');
  const film = await tab.tabTo(/^button Play video Filmed Song$/, 80);
  check(lane, !!film, 'video tab: Tab reaches a button "Play video Filmed Song"');
  if (film) await tab.key('Enter');
  check(lane, !!film && await tab.until(() => document.querySelectorAll('video').length === 1, [], 4000), 'video tab: Enter opens the video');
  check(lane, !!film && !!await tab.tabTo(/^slider Seek in the video$/, 80), 'the video player has a slider "Seek in the video"');
  const errors = (await tab.said()).filter((s) => s.startsWith('Video error'));
  check(lane, errors.length === 1, `a live region says once that the video cannot play (${errors.join(' | ') || 'nothing'})`);
  await tab.go('/album/e2e-keys', () => /Second Song/.test(document.body.innerText));
  await click('button', 'Video');
  await click('h3', 'Filmed Song');
  check(lane, await tab.until(() => document.querySelectorAll('video').length === 1, [], 4000), 'as before: a click on the row opens the video');
}

/** Auto boost pays for a song that was heard to its end, and not when a seek went there (utils/payment-utils.ts). */
async function heldKeyLane(lane, tab) {
  await tab.go('/album/e2e-keys', () => /Second Song/.test(document.body.innerText));
  await tab.run(() => [...document.querySelectorAll('h3')].find((x) => x.textContent === 'First Song').click());
  await tab.until(() => window.__media?.currentTime > 0.2);
  await tab.run(() => [...document.querySelectorAll('.fixed.bottom-0 .cursor-pointer')].find((x) => x.getClientRects().length && x.tagName !== 'INPUT').click());
  await tab.until(() => !!document.querySelector('button[title^="Auto boost disabled"]'));
  const knob = await tab.run(() => {
    window.__ends = 0;
    window.__media.addEventListener('ended', () => { window.__ends++; });
    const auto = document.querySelector('button[title^="Auto boost disabled"]');
    auto.click();
    auto.closest('.fixed').querySelector('button[title="Toggle repeat"]').click();
    const slider = auto.closest('.fixed').querySelector('input[type=range]');
    slider.focus();
    const r = slider.getBoundingClientRect();
    return { right: r.right, y: r.top + r.height / 2 };
  });
  /** What happened since the last call: ends of the song, payments, the place in the song. */
  let last = { ends: 0, paid: 0 };
  const news = async () => {
    const now = await tab.run(() => ({ ends: window.__ends, paid: window.__asked, time: Math.round(window.__media.currentTime) }));
    const since = { ends: now.ends - last.ends, paid: now.paid - last.paid, time: now.time };
    last = now;
    return since;
  };
  const say = (n) => `(${n.ends} ends, ${n.paid} payments, at ${n.time} s)`;
  const hold = async (key, code, times) => {
    for (let i = 0; i < times; i++) { await tab.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: code, autoRepeat: i > 0 }); await sleep(15); }
    await tab.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
    await sleep(800);
    return news();
  };
  const held = await hold('ArrowRight', 39, 100);
  check(lane, held.ends === 0 && held.paid === 0 && held.time > 235, `the right arrow held down stops before the end ${say(held)}`);
  await tab.key('ArrowRight');
  await sleep(1000);
  const end = await news();
  check(lane, end.ends === 1 && end.paid === 0 && end.time < 5, `one more press ends the song: it starts again, and no auto boost goes out ${say(end)}`);
  const toasts = () => tab.run(() => [...document.querySelectorAll('[data-behind-dialog=keep] button[aria-label=Close]')].map((x) => x.parentElement.textContent).filter((x) => x.startsWith('No auto boost')));
  const told = await toasts();
  check(lane, told.length === 1 && told[0].includes('"First Song"'), `and a toast says so: ${JSON.stringify(told)}`);
  const key = await hold('End', 35, 40);
  check(lane, key.ends === 1 && key.paid === 0, `the End key held down ends it once more, and pays nothing ${say(key)}`);
  const mouse = (type, x) => tab.cdp('Input.dispatchMouseEvent', { type, x, y: knob.y, button: 'left', buttons: 1, clickCount: type === 'mouseMoved' ? 0 : 1 });
  await mouse('mousePressed', knob.right - 60);
  for (let i = 0; i < 40; i++) { await mouse('mouseMoved', knob.right - (i % 2)); await sleep(20); }
  await mouse('mouseReleased', knob.right);
  await sleep(500);
  const drag = await news();
  check(lane, drag.ends > 0 && drag.paid === 0, `the knob moved about at the end pays nothing ${say(drag)}`);
  check(lane, (await toasts()).length <= 1, 'and the toast does not come again for each end');
  /** From this second on, listen to the end, 8 times as fast. */
  const listen = async (from) => {
    await tab.run((t) => { window.__media.currentTime = t; window.__media.playbackRate = 8; }, from);
    await tab.until((n) => window.__ends > n, [last.ends]);
    await tab.run(() => { window.__media.playbackRate = 1; });
    await sleep(500);
    return news();
  };
  const heard = await listen(230);
  check(lane, heard.ends === 1 && heard.paid === 1, `a song heard to its end pays one auto boost, also after a seek to 15 seconds before it ${say(heard)}`);
  const skipped = await listen(238);
  check(lane, skipped.ends === 1 && skipped.paid === 0, `a seek into the last 10 seconds pays nothing ${say(skipped)}`);
  check(lane, (await toasts()).length === 1, 'and a toast says so again');
  const again = await listen(200);
  check(lane, again.ends === 1 && again.paid === 1, `the next time that it is heard pays again ${say(again)}`);
  // No Repeat: skip, back to the same song, skip it again
  await sleep(5000); // the toasts go away
  await tab.run(() => document.querySelector('button[title="Toggle repeat"]').click());
  const skip = async () => {
    const starts = (await tab.media()).starts.length;
    await tab.run(() => { window.__media.currentTime = window.__media.duration - 0.1; });
    await tab.until((n) => window.__starts.length > n, [starts]);
    await sleep(500);
  };
  await skip();
  await tab.run(() => document.querySelector('button[title="Previous track"]').click());
  await tab.until(() => window.__media.currentTime > 0.1 && /e2e-1/.test(window.__media.src));
  await skip();
  const twice = await news();
  const said = (await toasts()).filter((x) => x.includes('"First Song"'));
  check(lane, twice.ends === 2 && twice.paid === 0 && said.length === 2, `a song that is played and skipped again tells it again ${say(twice)}, ${said.length} toasts`);
}

async function homeLane(lane, tab, screen) {
  await tab.go('/', () => !!document.querySelector('a[href^="/album/e2e-"]'));
  const names = (await tab.tree()).filter((n) => n.role === 'button').map((n) => n.name);
  check(lane, names.includes('Play E2E Keys') && names.includes('Play E2E Other'), 'the play button of an album names the album');

  // The menu
  const hidden = (await tab.tree()).filter((n) => n.role === 'link' && /Submit Feedback|Feed Validator|Boosts/i.test(n.name));
  check(lane, hidden.length === 0, `the closed menu is out of reach (${hidden.length} links)`);
  await tab.run(() => document.activeElement.blur());
  const menu = await tab.tabTo(/^button .*menu/i, 20);
  check(lane, menu?.expanded === false, 'the menu button says that the menu is closed');
  await tab.key('Enter');
  await sleep(400);
  await checkDialog(lane, tab, 'Menu', 'menu');
  await checkEscape(lane, tab, 'Menu', /^button .*menu/i, 'menu');
  await tab.key('Enter');
  await sleep(400);
  const close = await tab.tabTo(/^button Close menu$/, 10);
  if (close) await tab.key('Enter');
  await sleep(200);
  check(lane, !!close && !await tab.dialog() && /menu/i.test((await tab.focus()).name), 'menu: a close button inside does the same, for a phone with no Escape key');

  // Filters and view
  const pressed = (n) => n?.pressed === 'true' || n?.pressed === true;
  const all = (await tab.tree()).filter((n) => n.role === 'button' && /^(All|Grid view)$/.test(n.name));
  check(lane, all.length === 2 && all.every(pressed), 'the filter and the view that are on say so');
  const sizes = await tab.run(() => [...document.querySelectorAll('button[title$=" view"]')].filter((x) => x.getClientRects().length).map((x) => Math.round(x.getBoundingClientRect().height)));
  check(lane, sizes.every((px) => px >= 24), `the Grid and List buttons are ${sizes.join(' and ')} px (24 or more)${screen.mobile ? '' : ', as before'}`);

  // An album's boost window
  const boost = /^button Boost E2E Keys$/;
  const has = await tab.tabTo(boost);
  if (has) await tab.key('Enter');
  else await tab.run(() => [...document.querySelectorAll('button[aria-label^="Boost"]')].find((x) => x.closest('a[href="/album/e2e-keys"]')).click());
  await sleep(400);
  await checkDialog(lane, tab, 'Boost E2E Keys', 'boost window');
  await checkEscape(lane, tab, 'Boost E2E Keys', boost, 'boost window');

  // The video list
  await tab.run(() => [...document.querySelectorAll('button')].filter((x) => x.getClientRects().length && x.textContent.trim() === 'Video')[0].click());
  await sleep(500);
  const film = await tab.tabTo(/^button Play video Filmed Song$/, 60);
  check(lane, !!film, 'video list: Tab reaches a button "Play video Filmed Song"');
  if (film) await tab.key('Enter');
  check(lane, !!film && await tab.until(() => document.querySelectorAll('video').length === 1, [], 4000), 'video list: Enter opens the video');
}

async function pageLane(lane, tab, screen) {
  await tab.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const shape = () => tab.run(() => ({
    main: document.querySelectorAll('main').length,
    h1: [...document.querySelectorAll('h1')].filter((x) => x.getClientRects().length).length,
    endless: document.getAnimations().filter((a) => a.effect?.getTiming().iterations === Infinity).length,
    zoom: !/maximum-scale|user-scalable/.test(document.querySelector('meta[name=viewport]').content),
  }));
  for (const [path, ready] of [['/', () => !!document.querySelector('a[href^="/album/e2e-"]')], ['/album/e2e-keys', () => /Second Song/.test(document.body.innerText)], ['/publisher/e2e-doerfel', () => /E2E Keys/.test(document.body.innerText)], ['/about', () => !!document.querySelector('h1')], ['/boosts', () => !!document.querySelector('h1')]]) {
    await tab.go(path, ready);
    const s = await shape();
    check(lane, s.zoom, `${path}: the page lets people zoom`);
    check(lane, s.main === 1 && s.h1 === 1, `${path}: one main part and one title (${s.main} and ${s.h1})`);
    if (path === '/boosts') check(lane, s.endless === 0, `${path}: nothing moves without end when the person asked for less motion (${s.endless})`);
  }
  const motion = await tab.run(() => {
    const e = document.body.appendChild(document.createElement('i'));
    e.className = 'animate-pulse';
    const name = getComputedStyle(e).animationName;
    e.remove();
    return name;
  });
  check(lane, motion === 'none', `a pulsing dot stands still then (${motion})`);
  await tab.go('/', () => !!document.querySelector('a[href^="/album/e2e-"]'));
  await sleep(1500); // the picture behind the page
  for (const text of [/^Artists$/, /^Video$/, /^Shuffle All$/]) {
    const ratio = await tab.contrast(text);
    check(lane, ratio >= 4.5, `"${text.source.slice(1, -1)}" has a contrast of ${ratio}:1 (4.5 or more)`);
  }
  await tab.go('/album/e2e-keys', () => /Second Song/.test(document.body.innerText));
  // The worst picture behind it: a white one
  await tab.run(() => { const b = document.querySelector('.fixed.inset-0.z-0'); b.style.background = 'white'; [...b.children].forEach((c) => { c.style.display = 'none'; }); });
  const heading = await tab.contrast(/^Support This Artist$/);
  check(lane, heading >= 4.5, `"Support This Artist" on a white picture has a contrast of ${heading}:1 (4.5 or more)`);
  await tab.go('/about', () => !!document.querySelector('h1'));
  for (const text of [/^View Wishlist$/, /^Visit PodcastIndex$/]) {
    const ratio = await tab.contrast(text);
    check(lane, ratio >= 4.5, `/about: "${text.source.slice(1, -1)}" has a contrast of ${ratio}:1 (4.5 or more)`);
  }
}

/** The controls of the dialog on top that a finger or a mouse cannot reach, after a scroll to each one. */
const outOfReach = () => {
  const d = [...document.querySelectorAll('[role=dialog]')].pop();
  if (!d) return ['no dialog'];
  const view = window.visualViewport;
  return [...d.querySelectorAll('a[href],button,input,textarea')].filter((e) => e.getClientRects().length).filter((e) => {
    e.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const b = e.getBoundingClientRect();
    return [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]].some(([x, y]) => {
      const at = [b.left + b.width * x, b.top + b.height * y];
      return at[1] < view.offsetTop || at[1] > view.offsetTop + view.height || !e.contains(document.elementFromPoint(...at));
    });
  }).map((e) => e.getAttribute('aria-label') || e.title || e.id || e.textContent.trim().slice(0, 40));
};
const TOASTS = '[data-behind-dialog=keep] button[aria-label=Close]';
const say = (n) => { for (let i = 0; i < n; i++) window.dispatchEvent(new CustomEvent('toast', { detail: { id: `t${i}`, type: i % 2 ? 'info' : 'warning', message: 'No auto boost for "A Song With a Name": it was skipped to its end', duration: 0 } })); };
const closeToasts = (selector) => document.querySelectorAll(selector).forEach((b) => b.click());
/** The controls that lie below a toast: those of the dialog on top, else those that stay in place on the page. */
const belowToasts = (selector) => {
  const toasts = [...document.querySelectorAll(selector)].map((b) => b.parentElement.getBoundingClientRect());
  const d = [...document.querySelectorAll('[role=dialog]')].pop();
  const all = (d ? [d] : [...document.querySelectorAll('.fixed.bottom-0,header')]).flatMap((x) => [...x.querySelectorAll('a[href],button,input,textarea')]);
  const hit = all.filter((e) => e.getClientRects().length && (!d || !e.closest('[data-behind-dialog]'))).filter((e) => {
    const b = e.getBoundingClientRect();
    return toasts.some((t) => t.left < b.right && b.left < t.right && t.top < b.bottom && b.top < t.bottom);
  }).map((e) => e.getAttribute('aria-label') || e.title || e.id || e.textContent.trim().slice(0, 40));
  const inView = toasts.every((t) => t.left >= 0 && t.top >= 0 && t.right <= innerWidth && t.bottom <= innerHeight);
  return { toasts: toasts.length, inView, hit };
};

async function windowLane(lane, tab, screen) {
  const click = (fn, ...args) => tab.run(fn, ...args);
  const sizes = screen.mobile ? [[390, 844, 336], [375, 667, 260], [844, 390, 200]] : [[1280, 800, 0], [1024, 768, 0]];
  const size = async ([width, height]) => { await tab.cdp('Emulation.setDeviceMetricsOverride', { ...screen, width, height }); await sleep(250); };
  const toastAt = async (where, count = 1) => {
    await click(say, count);
    await sleep(100);
    const t = await tab.run(belowToasts, TOASTS);
    check(lane, t.toasts === count && t.inView && t.hit.length === 0, `${where}: ${count} toast${count > 1 ? 's' : ''} in view, and no control below (${t.toasts} toasts, in view: ${t.inView}, below: ${t.hit.join(', ') || 'none'})`);
    await click(closeToasts, TOASTS);
    await sleep(50);
  };
  const look = async (what) => {
    for (const s of sizes) {
      await size(s);
      const at = `${what} at ${s[0]} x ${s[1]}`;
      const covered = await tab.run(outOfReach);
      check(lane, covered.length === 0, `${at}: each control can be reached (${covered.join(', ') || 'all'})`);
      // The last control is in view now
      await sleep(100);
      const row = await tab.run(() => {
        const panel = [...document.querySelectorAll('[role=dialog]')].pop().querySelector('div');
        const { left, top } = panel.getBoundingClientRect();
        return { scrolled: panel.scrollTop, solid: panel.firstElementChild.contains(document.elementFromPoint(left + 40, top + 30)) };
      });
      if (row.scrolled > 64) check(lane, row.solid, `${at}, scrolled ${Math.round(row.scrolled)} px: a solid row holds the close button, and no field goes under it`);
      const wide = await tab.run(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(lane, wide <= 0, `${at}: nothing is wider than the screen (${wide})`);
      if (s[2]) {
        await click((px) => window.__keyboard(px), s[2]);
        await sleep(100);
        const under = await tab.run(outOfReach);
        check(lane, under.length === 0, `${at}, keyboard open (${s[1] - s[2]} px left): each control can be reached (${under.join(', ') || 'all'})`);
        const kept = await tab.run(() => { const e = [...document.querySelectorAll('[role=dialog] textarea')].pop(); e.focus(); window.__keyboard(0); return e.id; });
        await click((px) => window.__keyboard(px), s[2]);
        await sleep(100);
        check(lane, await tab.run((id) => { const b = document.getElementById(id).getBoundingClientRect(); return b.top >= 0 && b.bottom <= window.visualViewport.height; }, kept), `${at}: the field in focus stays in view when the keyboard opens`);
        await click(() => { window.__keyboard(0); document.activeElement.blur(); });
        await sleep(100);
      }
      await click(() => [...document.querySelectorAll('[role=dialog]')].pop()?.querySelectorAll('*').forEach((e) => { e.scrollTop = 0; }));
      await toastAt(at);
    }
    await size(sizes[0]);
  };
  const shut = async () => { await tab.key('Escape'); await sleep(200); };
  const bar = () => tab.until(() => window.__media?.currentTime > 0.1 && !!document.querySelector('.fixed.bottom-0 input[type=range]'));

  await tab.go('/album/e2e-keys', () => /Second Song/.test(document.body.innerText));
  const region = await tab.run(() => { window.__live = [...document.querySelectorAll('[data-behind-dialog=keep] [aria-live]')]; return window.__live.map((e) => `${e.ariaLive} ${e.childElementCount}`).sort().join(', '); });
  check(lane, region === 'assertive 0, polite 0', `the live regions of the toasts are on the page before the first toast, and empty (${region || 'not there'})`);
  await click(say, 2);
  await sleep(100);
  const heard = await tab.run(() => window.__live.map((e) => `${e.ariaLive}: ${e.isConnected && /No auto boost/.test(e.textContent)}`).sort().join(', '));
  check(lane, heard === 'assertive: true, polite: true', `a warning comes in one, a message in the other (${heard || 'none'})`);
  const nested = await tab.run(() => window.__live.some((e) => e.querySelector('[role=alert],[role=status],[aria-live]')));
  check(lane, region !== '' && !nested, 'no live region inside another one: a toast is said once');
  await click(closeToasts, TOASTS);

  await click(() => [...document.querySelectorAll('h3')].find((x) => x.textContent === 'Second Song').click());
  await bar();
  for (const s of sizes) { await size(s); await toastAt(`a page with the player bar at ${s[0]} x ${s[1]}`, 2); }
  await size(sizes[0]);
  const boost = (i) => click((n) => [...document.querySelectorAll('button')].filter((x) => x.textContent.trim() === 'Boost')[n].click(), i);
  await boost(0); await sleep(300);
  await look('window of an album'); await shut();
  await boost(2); await sleep(300);
  await look('window of a song');
  await click(() => [...document.querySelectorAll('[role=dialog] button')].find((b) => /Show Payment Splits/.test(b.textContent)).click());
  await look('window of a song with its payees'); await shut();
  await click(() => [...document.querySelectorAll('button')].find((b) => /^Open full player/.test(b.textContent) && b.getClientRects().length).click());
  await sleep(300);
  for (const s of sizes) { await size(s); await toastAt(`the full player at ${s[0]} x ${s[1]}`); }
  await size(sizes[0]);
  await click(() => document.querySelector('[data-boost-button]').click()); await sleep(300);
  await look('window of the full player');

  await tab.go('/', () => !!document.querySelector('a[href^="/album/e2e-"]'));
  await click(() => document.querySelector('button[aria-label="Play E2E Keys"]').click());
  await bar();
  if (await tab.dialog()) await shut(); // the full player opens by itself here
  await click(() => document.querySelector('button[aria-label="Boost E2E Keys"]').click()); await sleep(400);
  await look('window of an album on the home page'); await shut();
  await click(() => [...document.querySelectorAll('button')].filter((x) => x.getClientRects().length && x.textContent.trim() === 'Video')[0].click());
  await sleep(500);
  await click(() => [...document.querySelectorAll('main button')].find((x) => x.getClientRects().length && /^Boost/.test(x.getAttribute('aria-label') || x.title || x.textContent.trim())).click()); await sleep(400);
  await look('window of a video');
}

const LANES = { album: albumLane, held: heldKeyLane, mouse: mouseLane, home: homeLane, page: pageLane, window: windowLane };
const only = process.env.E2E_LANES?.split(',');
const jobs = Object.entries(LANES).flatMap(([name, lane]) => Object.entries(SCREENS).map(([width, screen]) => [`${name}-${width}`, lane, screen]))
  .filter(([name]) => !only || only.some((o) => name === o || name.startsWith(`${o}-`)));
// Four pages at a time: with eight, a page did not always start in 30 s
const next = async () => {
  for (let job; (job = jobs.shift());) {
    const [name, lane, screen] = job;
    const tab = await openTab(screen);
    try { await lane(name, tab, screen); } catch (e) { check(name, false, `the lane stopped: ${e.message}`); }
    await tab.close();
  }
};
try {
  await Promise.all([next(), next(), next(), next()]);
} finally {
  send('Browser.close').catch(() => {});
  await Promise.race([exited, sleep(5000)]);
  if (chrome.exitCode === null) { chrome.kill('SIGKILL'); await exited; }
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures.length ? `\n${failures.length} of ${checks} checks failed:\n${failures.map((f) => `  ${f}`).join('\n')}` : `\nAll ${checks} checks passed.`);
process.exit(failures.length ? 1 : 0);
