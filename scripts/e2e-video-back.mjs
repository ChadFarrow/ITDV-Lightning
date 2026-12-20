// Browser test: the ways out of a page with an open video, at 390 and 1280 px, with real taps and clicks.
//
//   node scripts/e2e-video-back.mjs <base-url>
//   E2E_LANES=link,song node scripts/e2e-video-back.mjs <base-url>   # some lanes only
//
// Until 2026-12-19 an open video made the page render without end (lib/hooks/useDeviceDetection.ts). Next
// follows a link in a transition, which then never got its turn: no link worked. Browser Back did, because
// React renders the transition of a popstate at once, and the video stopped. Each lane leaves the page in
// one way, and reads what the listener hears before and after it. The test also counts the DOM changes of a
// page with a paused video: the loop made more than 80,000 a second.
//
// Browser Back goes through Chrome's own history. The edge swipe of a phone does the same to the page
// (a popstate); headless Chrome has no such swipe. The media is real, so this needs the internet, and a
// running app or a deployment. Chrome runs muted on a throwaway profile, which it deletes.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';

const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HLS = { path: '/album/autumn-rust', start: 338 }; // one chapter of a Cloudflare video, and songs
const MP4 = { path: '/album/them', start: 0 };
const SCREENS = {
  390: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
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

// ---------- CDP ----------
const profile = mkdtempSync(join(tmpdir(), `chrome-${process.env.CLAUDE_CODE_SESSION_ID || 'e2e'}-back-`));
const chrome = spawn(CHROME, [
  '--headless=new', '--mute-audio', '--disable-features=MacAppCodeSignClone', '--no-first-run',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const exited = new Promise((r) => chrome.once('exit', r));
const endpoint = await new Promise((resolve, reject) => {
  let text = '';
  chrome.stderr.on('data', (d) => { text += d; const m = text.match(/listening on (ws:\S+)/); if (m) resolve(m[1]); });
  chrome.once('error', reject);
  setTimeout(() => reject(new Error('Chrome did not start')), 30000).unref();
});
const ws = new WebSocket(endpoint);
await new Promise((r) => ws.once('open', r));
let nextId = 1;
const waiting = new Map();
ws.on('message', (data) => {
  const m = JSON.parse(data);
  if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); }
});
/** A page that renders without end can answer late, or not at all: no call waits longer than 10 s. */
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = nextId++;
  const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`${method}: no answer in 10 s`)); }, 10000);
  waiting.set(id, (m) => { clearTimeout(timer); if (m.error) reject(new Error(`${method}: ${m.error.message}`)); else resolve(m.result); });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});

/** Runs in the page before its own code: keeps each <audio> and <video> that was ever played. */
function inPage() {
  window.__media = new Set();
  const { play } = HTMLMediaElement.prototype;
  HTMLMediaElement.prototype.play = function () { window.__media.add(this); return play.call(this); };
  const now = () => [...window.__media].map((m) => ({ kind: m.tagName.toLowerCase(), time: m.currentTime, paused: m.paused }));
  /** What the listener hears: the media whose time moves on in 1.2 s, for example "video@341". */
  window.__heard = async () => {
    const before = now();
    await new Promise((r) => setTimeout(r, 1200));
    return now().filter((m, i) => !m.paused && m.time > (before[i]?.time ?? 0) + 0.3).map((m) => ({ kind: m.kind, time: m.time }));
  };
}

async function openTab(screen) {
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', screen);
  if (screen.mobile) await cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${inPage})()` });
  const run = async (fn, ...args) => {
    const r = await cdp('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (fn, args = [], ms = 20000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(100)) if (await run(fn, ...args).catch(() => false)) return true;
    return false;
  };
  const tab = {
    run, until,
    close: () => send('Target.closeTarget', { targetId }).catch(() => {}),
    /** A real tap (phone) or click on the last element that `selector` and `text` name: it gives the page a user gesture. */
    tap: async (selector, text = '') => {
      const at = await run(async (s, t) => {
        const e = [...document.querySelectorAll(s)].filter((x) => !t || x.textContent.trim() === t).pop();
        if (!e) return null;
        e.scrollIntoView({ block: 'center', behavior: 'instant' });
        await new Promise((r) => setTimeout(r, 150));
        const b = e.getBoundingClientRect();
        const x = b.x + b.width / 2, y = b.y + b.height / 2;
        const hit = document.elementFromPoint(x, y);
        return { x, y, hit: e === hit || e.contains(hit) };
      }, selector, text);
      if (!at?.hit) throw new Error(`${selector} ${text} ${at ? 'is under something else' : 'is not there'}`);
      const { x, y } = at;
      // The page can take long to answer while it renders without end, so a late answer is no failure here
      if (screen.mobile) {
        await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }).catch(() => {});
        await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }).catch(() => {});
      } else {
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 }).catch(() => {});
      }
    },
    /** The Back button of the browser. */
    back: async () => {
      const { currentIndex, entries } = await cdp('Page.getNavigationHistory');
      await cdp('Page.navigateToHistoryEntry', { entryId: entries[currentIndex - 1].id });
    },
    heard: () => run(() => window.__heard()),
    atHome: (ms = 10000) => until(() => location.pathname === '/' && !!document.querySelector('a[href^="/album/"]') && !document.querySelector('a[title="Back to albums"]'), [], ms),
    /** The home page first, then the album by its card, so the album page has a page to go back to. */
    album: async ({ path } = HLS) => {
      await cdp('Page.navigate', { url: `${BASE}/` });
      if (!await until((p) => !!document.querySelector(`a[href="${p}"]`), [path], 30000)) throw new Error('no album card on the home page');
      await sleep(1500);
      await run((p) => document.querySelector(`a[href="${p}"]`).click(), path);
      if (!await until(() => !!document.querySelector('a[title="Back to albums"]') && [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Video'), [], 30000)) throw new Error('the album page did not open');
      await sleep(1000);
    },
    /** Opens the video and waits until it plays. */
    video: async ({ start } = HLS) => {
      await tab.tap('button', 'Video');
      if (!await until(() => !!document.querySelector('button[title="Play video"]'))) throw new Error('no video in the list');
      await tab.tap('button[title="Play video"]');
      if (!await until((t) => { const v = document.querySelector('video'); return v && !v.paused && v.currentTime > t + 0.5; }, [start], 40000)) throw new Error('the video did not play');
    },
    /** DOM changes in one second. */
    changes: () => run(() => new Promise((r) => {
      let n = 0;
      const o = new MutationObserver((list) => { n += list.length; });
      o.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      setTimeout(() => { o.disconnect(); r(n); }, 1000);
    })),
    path: () => run(() => `${location.pathname}${document.querySelector('a[title="Back to albums"]') ? ' (album page on the screen)' : ''}`),
  };
  return tab;
}

const say = (heard) => heard.map((m) => `${m.kind}@${Math.round(m.time)}`).join(' + ') || 'silence';

// ---------- lanes ----------
/** Leaves the album page while its video plays. */
const leave = (media, how) => async (lane, tab) => {
  await tab.album(media);
  await tab.video(media);
  const before = await tab.heard();
  check(lane, before.length === 1 && before[0].kind === 'video', `the video plays (${say(before)})`);
  await how(tab);
  const home = await tab.atHome();
  check(lane, home, `the home page is on the screen (${await tab.path()})`);
  await sleep(4000);
  const after = await tab.heard();
  check(lane, say(after) === 'silence', `the video stops, as it did with browser Back before the fix (${say(after)})`);
};
const link = (tab) => tab.tap('a[title="Back to albums"]');
const browser = (tab) => tab.back();
const lanes = {
  link: leave(HLS, link),
  browserBack: leave(HLS, browser),
  linkMp4: leave(MP4, link),
  browserBackMp4: leave(MP4, browser),
  /** Close the video, then go back. */
  close: async (lane, tab) => {
    await tab.album();
    await tab.video();
    await tab.tap('button[title="Close video player"]');
    check(lane, await tab.until(() => !document.querySelector('video'), [], 5000), 'the close button takes the video away');
    check(lane, say(await tab.heard()) === 'silence', 'and it is silent');
    await link(tab);
    check(lane, await tab.atHome(), `"Back to albums" goes to the home page (${await tab.path()})`);
    check(lane, say(await tab.heard()) === 'silence', 'and it is silent there');
  },
  /** A song goes on when the listener goes back, by the link and by the browser. */
  song: async (lane, tab) => {
    for (const [way, go] of [['the link', link], ['browser Back', browser]]) {
      await tab.album();
      await tab.run(() => { [...document.querySelectorAll('button')].find((b) => /^Play/.test(b.textContent.trim())).id = 'e2e-play'; });
      await tab.tap('#e2e-play');
      if (!await tab.until(() => [...window.__media].some((m) => m.tagName === 'AUDIO' && !m.paused && m.currentTime > 1), [], 30000)) throw new Error('the song did not play');
      const before = await tab.heard();
      await go(tab);
      check(lane, await tab.atHome(), `${way}: the home page is on the screen (${await tab.path()})`);
      const after = await tab.heard();
      check(lane, before[0]?.kind === 'audio' && after[0]?.kind === 'audio' && after[0].time > before[0].time, `${way}: the song goes on (${say(before)}, then ${say(after)})`);
    }
  },
  /** The home page has the same player: a link there works too, and a paused video is quiet on both pages. */
  homePlayer: async (lane, tab) => {
    await tab.album();
    await tab.video();
    await tab.run(() => document.querySelector('video').pause());
    await sleep(800);
    const onAlbum = await tab.changes();
    check(lane, onAlbum < 200, `a paused video on the album page: ${onAlbum} DOM changes in a second`);
    await browser(tab);
    check(lane, await tab.atHome() && await tab.until(() => !!document.querySelector('video')), 'browser Back: the home page shows the video');
    await sleep(1500);
    const onHome = await tab.changes();
    check(lane, onHome < 200, `a paused video on the home page: ${onHome} DOM changes in a second`);
    await tab.run(() => { document.querySelector('a[href="/album/them"]').click(); });
    check(lane, await tab.until(() => location.pathname === '/album/them' && !!document.querySelector('a[title="Back to albums"]'), [], 10000), `an album link of the home page works (${await tab.path()})`);
  },
};

const wanted = (process.env.E2E_LANES || Object.keys(lanes).join()).split(',');
try {
  // One tab at a time: each one plays real media, and a page that loops takes a whole CPU
  for (const name of wanted) {
    for (const [width, screen] of Object.entries(SCREENS)) {
      const lane = `${name} ${width}`;
      const tab = await openTab(screen);
      await lanes[name](lane, tab).catch((e) => check(lane, false, `stopped: ${e.message}`));
      await tab.close();
    }
  }
} finally {
  send('Browser.close').catch(() => {});
  await Promise.race([exited, sleep(5000)]);
  if (chrome.exitCode === null) { chrome.kill('SIGKILL'); await exited; }
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures.length ? `\n${failures.length} FAILED, ${checks - failures.length} passed\n${failures.join('\n')}` : `\nall ${checks} passed`);
process.exit(failures.length ? 1 : 0);
