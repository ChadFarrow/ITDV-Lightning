// Assertions for the nightly payee refresh (lib/payee-refresh.ts): new payees of a feed are taken over, and
// a wrong or empty answer of a feed never replaces good payees. No network: the feeds are in here.
//
//   npx tsx scripts/check-payee-refresh.ts

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_ALBUMS, problemsToReport, refreshAlbums, type CachedAlbum } from '../lib/payee-refresh';
import { RSSCache } from '../lib/rss-cache';
import { RSSParser } from '../lib/rss-parser';

let passed = 0;
const failures: string[] = [];
function equal(got: unknown, want: unknown, what: string) {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)];
  if (a === b) { passed++; return; }
  failures.push(what);
  console.log(`FAIL   ${what}\n   want ${b}\n   got  ${a}`);
}

const NODE = `02${'a'.repeat(64)}`;
const OTHER = `03${'b'.repeat(64)}`;
const row = (address: string, split = 100, more = {}) =>
  ({ type: address.includes('@') ? 'lnaddress' : 'node', address, split, name: 'Payee', fee: false, ...more });
const pays = (...recipients: any[]) => ({ value: { type: 'lightning', method: 'keysend', recipients }, paymentRecipients: recipients });
const album = (n: number | string, more: any = {}): CachedAlbum => ({
  title: `Album ${n}`, feedId: `feed-${n}`, feedGuid: `guid-${n}`, feedUrl: `https://feeds.example/${n}.xml`, ...pays(row(NODE)),
  tracks: [{ title: 'One', guid: 'one', ...pays(row(NODE)) }, { title: 'Two', guid: 'two', ...pays(row(NODE)) }], ...more,
});
const hostExists = async (host: string) => host !== 'gone.example';
const song = (title: string, guid: string | undefined, ...rows: any[]) => ({ title, guid, ...(rows.length > 0 ? pays(...rows) : {}) });

async function main() {
  const one = async (old: CachedAlbum, fresh: () => any) => {
    const before = JSON.stringify(old);
    const result = await refreshAlbums([old], async () => fresh(), hostExists);
    equal(JSON.stringify(old), before, 'the album that went in is not changed');
    return result;
  };

  equal(await one(album(1), () => album(1)), { changed: [], problems: [] }, 'the same payees: nothing to write');
  equal(await one(album(1), () => album(1, { title: 'New title', description: 'new' })), { changed: [], problems: [] }, 'only a new title: nothing to write');
  equal(await one(album(1), () => album(1, pays(row(NODE, 100, { suggested: 1 })))), { changed: [], problems: [] }, 'the same rows with a field that is no payee: nothing to write');

  // New payees
  const fresh = album(1, { title: 'New title', ...pays(row(OTHER, 90), row('a@example.com', 10)), tracks: [
    song('One, new title', 'one', row('b@example.com')), song('Two', 'two', row(NODE)), song('Three', 'three', row(OTHER)),
  ] });
  const old = album(1);
  equal((await one(old, () => fresh)).changed, [{ ...old, ...pays(row(OTHER, 90), row('a@example.com', 10)), tracks: [
    { ...old.tracks[0], ...pays(row('b@example.com')) }, old.tracks[1],
  ] }], 'the album and song 1 have new payees: only those change, no title and no new song');
  for (const [more, what] of [[{ split: 50 }, 'another share'], [{ name: 'Other' }, 'another name'], [{ customKey: '696969', customValue: 'x' }, 'a record of its own'], [{ fee: true }, 'a fee row']] as const) {
    equal((await one(album(1), () => album(1, pays(row(NODE, 100, more))))).changed.length, 1, `${what} is a change`);
  }

  // The chapters of a video share its guid
  const chapter = (startTime: number, address: string) => ({ title: 'Chapter', guid: 'video', startTime, videoUrl: 'https://feeds.example/v.mp4', ...pays(row(address)) });
  const show = album(1, { tracks: [chapter(0, NODE), chapter(60, NODE), { title: 'Song with no guid', ...pays(row(NODE)) }] });
  const newShow = album(1, { tracks: [chapter(0, NODE), chapter(60, OTHER), { title: 'Song with no guid', ...pays(row(OTHER)) }] });
  equal((await one(show, () => newShow)).changed[0]?.tracks.map((t) => t.value.recipients[0].address), [NODE, OTHER, OTHER], 'each chapter keeps its own payees; a song with no guid goes by its title');

  const good = song('One', 'one', row(OTHER));
  const same = song('Two', 'two', row(NODE));

  // Not the feed of the album any more: the album keeps everything, also when a song has good new payees
  const wrongFeeds: Array<[string, () => any]> = [
    ['no answer', () => { throw new Error('Failed to fetch RSS feed: 503'); }],
    ['no album in the feed', () => null],
    ['another feed guid', () => album(1, { feedGuid: 'other', tracks: [good, same] })],
    ['no feed guid', () => album(1, { feedGuid: undefined, tracks: [good, same] })],
    ['a song is gone', () => album(1, { tracks: [good] })],
    ['no songs', () => album(1, { tracks: [] })],
  ];
  for (const [what, answer] of wrongFeeds) {
    const result = await one(album(1), answer);
    equal([result.changed.length, result.problems.length], [0, 1], `${what}: the old payees stay, and it is reported`);
  }
  equal((await one(album(1), () => { throw new Error('bad\n::error::x'); })).problems, ['Album 1: bad ::error::x'], 'a problem is one line of the log');

  // One wrong list: it stays, as the list of a song and as that of the album. The other lists are taken over
  const wrongLists: Array<[string, any]> = [
    ['it names nobody', { value: undefined, paymentRecipients: undefined }],
    ['it is empty', pays()],
    ['all shares 0', pays(row(OTHER, 0))],
    ['a share that is no number', pays(row(OTHER, 50), row(NODE, NaN))],
    ['a negative share', pays(row(OTHER, 50), row(NODE, -1))],
    ['a node key that is too short', pays(row(OTHER, 50), row(NODE.slice(0, 64), 50))],
    ['a node key with a space', pays(row(`${OTHER} `))],
    ['an address with no host', pays(row('a@b'))],
    ['a host that does not exist', pays(row(OTHER, 95), row('a@gone.example', 5))],
    ['a name that is another address', pays(row(OTHER, 95), row('a@exmaple.com', 5, { name: 'a@example.com' }))],
    ['a name that is another address, with a space', pays(row('a@exmaple.com', 100, { name: 'a@example.com ' }))],
    ['a node key as an address', pays({ ...row(OTHER), type: 'lnaddress' })],
    ['an unknown type, with a node key', pays(row(OTHER, 50), { ...row(OTHER), type: 'wallet' })],
    ['an unknown type, with an address', pays(row(OTHER, 50), { ...row('a@example.com'), type: 'keysend' })],
    ['another kind of block', { value: { type: 'bitcoin', method: 'x', recipients: [row(OTHER)] } }],
  ];
  for (const [what, list] of wrongLists) {
    const inSong = await one(album(1), () => album(1, { tracks: [good, { ...song('Two', 'two'), ...list }] }));
    equal(inSong, { changed: [album(1, { tracks: [good, same] })], problems: ['Album 1: the song "Two": the list in the feed needs a correction'] }, `${what}, in a song: that list stays, the other song has its new payees`);
    const inAlbum = await one(album(1), () => ({ ...album(1, { tracks: [good, same] }), value: undefined, paymentRecipients: undefined, ...list }));
    equal(inAlbum, { changed: [album(1, { tracks: [good, same] })], problems: ['Album 1: the album: the list in the feed needs a correction'] }, `${what}, in the album: the same`);
  }
  // A copied song that still has the guid of the first one, before it and after it
  for (const tracks of [[good, same, song('New', 'two', row(OTHER))], [good, song('New', 'two', row(OTHER)), same]]) {
    equal(await one(album(1), () => album(1, { tracks })), { changed: [album(1, { tracks: [good, same] })], problems: ['Album 1: the song "Two": another song in the feed has the same guid'] }, 'two songs with one guid and other payees: the song keeps its old payees, and it is reported');
  }
  equal((await one(album(1), () => album(1, { tracks: [good, song('Two', 'two', row(OTHER)), song('Two again', 'two', row(OTHER))] }))).changed[0]?.tracks[1].value.recipients[0].address, OTHER, 'two songs with one guid and the same new payees: taken over');
  equal((await one(album(1), () => album(1, pays(row('A@example.com', 100, { name: 'a@Example.com' }))))).changed.length, 1, 'a name that is the same address is no problem');
  equal((await one(album(1), () => album(1, pays(row(OTHER, 100, { name: 'a@example.com' }))))).changed.length, 1, 'a node with an address as its name is no problem');
  equal((await one(album(1, pays(row('a@gone.example'))), () => album(1, pays(row('a@gone.example', 50), row(OTHER, 50))))).changed.length, 1, 'a row that the old list has too is no reason to keep the old list');

  // From the XML: the parser leaves out a row that it cannot read. The other rows must not get its sats
  const cacheDir = mkdtempSync(join(tmpdir(), 'payee-refresh-'));
  (RSSCache as unknown as { CACHE_DIR: string }).CACHE_DIR = cacheDir;
  const realFetch = globalThis.fetch;
  const log = [console.log, console.warn, console.error] as const;
  const payee = (attributes: string) => `<podcast:valueRecipient ${attributes}/>`;
  const readable = (address: string, split = '50') => payee(`name="Payee" type="node" address="${address}" split="${split}"`);
  let feeds = 0;
  const read = async (albumRows: string, songRows: string) => {
    const block = (rows: string) => `<podcast:value type="lightning" method="keysend">${rows}</podcast:value>`;
    const xml = `<?xml version="1.0"?><rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>T</title><itunes:image href="https://93.184.215.14/a.jpg"/><podcast:guid>guid-1</podcast:guid>${block(albumRows)}<item><title>One</title><guid>one</guid><enclosure url="https://93.184.215.14/1.mp3" type="audio/mpeg" length="1"/>${block(songRows)}</item></channel></rss>`;
    globalThis.fetch = (async () => new Response(xml)) as typeof fetch;
    console.log = console.warn = console.error = () => {};
    try { return await RSSParser.parseAlbumFeed(`https://93.184.215.14/${feeds++}.xml`) as unknown as CachedAlbum; } finally {
      globalThis.fetch = realFetch;
      [console.log, console.warn, console.error] = log;
    }
  };
  const xmlOld = await read(readable(NODE) + readable(OTHER), readable(NODE) + readable(OTHER));
  const inCache: CachedAlbum = { ...xmlOld, feedId: 'feed-1', feedUrl: 'https://feeds.example/1.xml' };
  const goodRows = readable(NODE, '60') + readable(OTHER, '40');
  equal((await one(inCache, () => read(goodRows, goodRows))).changed[0]?.tracks[0].value.recipients.map((r: any) => r.split), [60, 40], 'XML with new shares: taken over');
  equal(await one(inCache, async () => ({ ...await read(goodRows + readable(OTHER, '0'), goodRows + readable(OTHER, '0')) })).then((r) => r.problems), [], 'XML with a share of 0 is no problem');
  for (const [what, bad] of [
    ['an empty address', payee(`name="X" type="node" address="" split="50"`)],
    ['no address', payee(`name="X" type="node" split="50"`)],
    ['no type', payee(`name="X" address="${OTHER}" split="50"`)],
    ['no share', payee(`name="X" type="node" address="${OTHER}"`)],
    ['a share that is text', readable(OTHER, 'half')],
    ['a negative share', readable(OTHER, '-1')],
    ['a share below 1', readable(OTHER, '0.5')],
    ['a share with a percent sign', readable(OTHER, '60%')],
  ] as const) {
    const result = await one(inCache, () => read(readable(NODE) + bad, readable(NODE) + bad));
    equal([result.changed.length, result.problems.length], [0, 2], `XML with ${what}: the lists of the album and of the song stay`);
  }
  const added = readable(NODE) + readable(OTHER) + payee('name="X" type="node" address="" split="50"');
  const result = await one(inCache, () => read(added, readable(NODE) + readable(OTHER)));
  equal([result.changed.length, result.problems.length], [0, 1], 'XML with a new row that nobody can read, and the same other rows: reported');
  rmSync(cacheDir, { recursive: true, force: true });

  // One bad feed does not stop the others; too many changes stop all
  const many = (n: number) => Array.from({ length: n }, (_, i) => album(i));
  const changeAll = async (a: CachedAlbum) => ({ ...a, ...pays(row(OTHER)) });
  const mixed = await refreshAlbums(many(8), async (a) => { if (a.feedId === 'feed-3') throw new Error('timeout'); return changeAll(a); }, hostExists);
  equal([mixed.changed.length, mixed.problems], [7, ['Album 3: timeout']], 'one feed with a problem: the others are taken over');
  equal((await refreshAlbums(many(MAX_ALBUMS), changeAll, hostExists)).changed.length, MAX_ALBUMS, `${MAX_ALBUMS} changed albums are written`);
  const tooMany = await refreshAlbums(many(MAX_ALBUMS + 1), changeAll, hostExists);
  equal([tooMany.changed.length, tooMany.problems.length], [0, 1], `${MAX_ALBUMS + 1} changed albums: nothing is written, and it is reported`);

  // No mail every night for the same problem
  const [thursday, monday] = [new Date('2026-12-24T09:23:00Z'), new Date('2026-12-28T09:23:00Z')];
  equal(problemsToReport(['a', 'b'], ['a'], thursday), ['b'], 'a problem of the last run does not fail this run, a new one does');
  equal(problemsToReport(['a'], [], thursday), ['a'], 'with no record of the last run, each problem is new');
  equal(problemsToReport(['a'], ['a'], monday), ['a'], 'on Mondays a known problem fails the run too');

  // The real cache: two songs of one album must not go by the same key
  const { albums } = JSON.parse(readFileSync(join(__dirname, '../public/static-albums.json'), 'utf8'));
  const marked = albums.map((a: any) => ({ ...a, tracks: a.tracks.map((t: any, i: number) => ({ ...t, ...pays(row(NODE, i + 1)) })) }));
  for (const a of marked) {
    equal(await refreshAlbums([a], async () => JSON.parse(JSON.stringify(a)), hostExists), { changed: [], problems: [] }, `${a.title}: each song finds itself`);
  }

  if (failures.length > 0) { console.log(`${failures.length} FAILED, ${passed} passed`); process.exit(1); }
  console.log(`all ${passed} passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
