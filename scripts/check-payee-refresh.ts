// Assertions for the nightly payee refresh and the reparse of the admin page (lib/payee-refresh.ts): new payees of
// a feed are taken over, and a wrong or empty answer of a feed never replaces good payees. No network: the feeds
// are in here. The reparse runs through its route, on copies of the album files in a temp folder.
//
//   npx tsx scripts/check-payee-refresh.ts

import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { MAX_ALBUMS, problemsToReport, refreshAlbums, withGoodPayees, type CachedAlbum } from '../lib/payee-refresh';
import { recipientsFor } from '../lib/payment-recipients';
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

const payeesOf = (item: any) => item.value?.recipients.map((r: any) => r.address).join() || 'nobody';

async function checkReparse() {
  const WRONG = 'the list in the feed needs a correction';
  const reparse = async (old: CachedAlbum | undefined, fresh: CachedAlbum) => {
    const before = JSON.stringify([old, fresh]);
    const { album: got, notes } = await withGoodPayees(old, fresh, hostExists);
    equal(JSON.stringify([old, fresh]), before, 'reparse: the albums that went in are not changed');
    return { got, payees: [got, ...got.tracks].map(payeesOf), notes };
  };
  const two = (first: any, more: any = {}) => album(1, { title: 'New title', description: 'new', tracks: [first, song('Three', 'three', row(OTHER))], ...more });

  const good = two(song('One', 'one', row(OTHER)), pays(row('a@example.com')));
  const taken = await reparse(album(1), good);
  equal([taken.got, taken.notes], [good, []], 'reparse: a good feed is taken over whole: title, songs and payees, also when a song is gone');

  for (const [list, what] of [
    [row('a@gone.example'), 'a host that is not in DNS'],
    [row('a@example.com', 100, { name: 'a@exmaple.com' }), 'a name that is another address'],
    [row('02abc'), 'a node key that is none'],
    [row(OTHER, -1), 'a share that is none'],
  ] as Array<[any, string]>) {
    const song1 = await reparse(album(1), two(song('One', 'one', list), pays(row(OTHER))));
    equal([song1.payees, song1.got.tracks[0].paymentRecipients, song1.notes], [[OTHER, NODE, OTHER], [row(NODE)], [`New title: the song "One" keeps its old payees: ${WRONG}`]],
      `reparse: ${what}: this song keeps its old payees, the other lists are taken over`);
    equal([song1.got.title, song1.got.tracks.length], ['New title', 2], 'and so is the rest of the album');
    const whole = await reparse(album(1), two(song('One', 'one', row(OTHER)), pays(list)));
    equal([whole.payees, whole.notes], [[NODE, OTHER, OTHER], [`New title: the album keeps its old payees: ${WRONG}`]], `reparse: ${what}: so does the album`);
    const added = await reparse(album(1), two(song('New', 'new', list), pays(row(NODE))));
    equal([added.payees, added.notes], [[NODE, list.address, OTHER], [`New title: the song "New" has no old payees to keep, so look who gets paid: ${WRONG}`]], `reparse: ${what} in a new song: told, because there is nothing to keep`);
  }
  equal((await reparse(album(1), two(song('One', 'one')))).payees[1], NODE, 'reparse: a song whose list is gone keeps its old payees');
  equal((await reparse(album(1), two(song('New', 'new')))).notes, [], 'reparse: a new song with no list of its own is no problem: it pays the payees of the album');
  const typo = row('a@gone.example');
  const inCache = album(1, { tracks: [song('One', 'one', typo)] });
  equal((await reparse(inCache, album(1, { tracks: [song('One', 'one', typo, row(OTHER))] }))).notes, [], 'reparse: a row that the old list has too is no reason to keep the old list');

  // The same rows in a block that the site cannot pay
  const bitcoin = { value: { type: 'bitcoin', method: 'keysend', recipients: [row(NODE)] } };
  const untyped = await reparse(album(1), album(1, { tracks: [{ title: 'One', guid: 'one', ...bitcoin }, song('Two', 'two', row(NODE))] }));
  equal([untyped.got.tracks[0].value?.type, untyped.notes.length], ['lightning', 1], 'reparse: a block that is not for Lightning any more: the song keeps its old payees');
  // What the parser gives for a block with no row that it can read
  const empty = { value: { type: 'lightning', method: 'keysend', recipients: [], unreadable: 1 } };
  equal((await reparse(album(1), album(1, { tracks: [{ title: 'New', guid: 'new', ...empty }] }))).notes, [`Album 1: the song "New" has no old payees to keep, so look who gets paid: ${WRONG}`], 'reparse: a new song whose list has no row that can be read: told');

  // A copied song that kept the guid of the first one
  const copied = await reparse(album(1), two(song('One', 'one', row(OTHER)), { tracks: [song('Copy', 'one', row('b@example.com')), song('One', 'one', row(OTHER))] }));
  equal([copied.payees, copied.notes.length], [[NODE, 'b@example.com', NODE], 2], 'reparse: two songs with one guid: the old song keeps its payees, the copy has the list of the feed, and both are told');

  const other = await reparse(album(1), album(1, { feedGuid: 'other', ...pays(row(OTHER)) }));
  equal([other.payees[0], other.notes], [OTHER, ['Album 1: the feed has another guid than before, so look who gets paid']], 'reparse: another feed guid is taken over, and told');
  const fresh = await reparse(undefined, album(1));
  equal([fresh.payees, fresh.notes], [[NODE, NODE, NODE], []], 'a feed that is not in the cache: its own lists');
}

/** The route itself, for every album of the site: the feeds have ids of three kinds, and one has no address in the cache. */
async function checkReparseRoute() {
  const repo = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), 'reparse-'));
  const FILES = ['public/static-albums.json', 'public/albums-static-cached.json', 'public/album-index.json', 'data/feeds.json'];
  FILES.forEach((path) => cpSync(join(repo, path), join(dir, path)));
  const load = () => FILES.map((path) => JSON.parse(readFileSync(join(dir, path), 'utf8')));
  // Not on Vercel: the route writes to the disk, and never to GitHub
  delete process.env.VERCEL;
  delete process.env.VERCEL_URL;
  process.env.ADMIN_PASSWORD = 'only for this check';
  process.chdir(dir);
  const { log, warn, error } = console;
  const parse = RSSParser.parseAlbumFeed;
  const realFetch = globalThis.fetch;
  try {
    const { POST, PUT } = await import('../app/api/admin/manage-feeds/route');
    const { generateToken } = await import('../lib/admin-auth');
    const call = async (method: 'PUT' | 'POST', urls: string[]) => {
      const request = new NextRequest('http://localhost/api/admin/manage-feeds', { method, body: JSON.stringify({ urls }), headers: { cookie: `admin-token=${await generateToken()}` } });
      console.log = console.warn = console.error = () => {}; // the route logs each feed
      try { return await (await (method === 'PUT' ? PUT : POST)(request)).json(); } finally { Object.assign(console, { log, warn, error }); }
    };
    const PRIVATE: Record<string, string> = { 'www-doerfelverse-com-feeds-them-xml': 'https://www.doerfelverse.com/feeds/them.xml' };
    const [before, , indexBefore, feedsBefore] = load();
    const urlOf = (a: any) => PRIVATE[a.feedId] || a.feedUrl;
    const filters: Record<string, string> = {};
    let change = (a: any): any => a;
    RSSParser.parseAlbumFeed = async (url, trackFilter) => {
      const cached = before.albums.find((a: any) => urlOf(a) === url);
      if (trackFilter) filters[cached.title] = trackFilter;
      const { feedId, feedUrl, lastUpdated, ...fromFeed } = JSON.parse(JSON.stringify(cached));
      return change({ ...fromFeed, title: `${cached.title}, again` });
    };

    const all = await call('PUT', before.albums.map(urlOf));
    const [album1, album2, index, feedsAfter] = load();
    equal([all.reparsed.length, all.errors, all.notes], [before.albums.length, undefined, []], 'reparse of every album in one press: all done, no list to look at');
    const names = (albums: any[], more = '') => albums.map((a) => `${a.feedId} ${a.title}${more}`);
    equal(names(album1.albums), names(before.albums, ', again'), 'each album is replaced, in its place, under its id, and none is there twice');
    // On main this file holds only the album that was added last
    equal(names(album2.albums).sort(), names(before.albums, ', again').sort(), 'the second file has each album once too');
    equal(index.totalAlbums, indexBefore.totalAlbums, 'the index has as many albums as before');
    equal(feedsAfter.feeds.map((f: any) => f.id), feedsBefore.feeds.map((f: any) => f.id), 'data/feeds.json gets no second entry');
    equal(Object.values(filters).sort(), feedsBefore.feeds.filter((f: any) => f.trackFilter).map((f: any) => f.trackFilter).sort(), 'the concert feeds keep their song filter');

    // One wrong list
    change = (a) => ({ ...a, ...pays(row('02abc')), tracks: a.tracks.map((t: any) => ({ ...t, ...pays(row(OTHER)) })) });
    const target = before.albums.find((a: any) => a.value?.recipients.length > 1 && a.tracks.every((t: any) => t.guid));
    const wrong = await call('PUT', [urlOf(target)]);
    equal(wrong.notes.length, 1, 'a wrong list: the page gets one line');
    for (const file of load().slice(0, 2)) {
      const now = file.albums.find((a: any) => a.feedId === target.feedId);
      equal([payeesOf(now), now.tracks.every((t: any) => payeesOf(t) === OTHER)], [payeesOf(target), true], 'both files keep the old payees of the album, and have the new ones of its songs');
    }

    const add = await call('POST', [urlOf(target)]);
    equal([add.added, add.errors.length, /already/.test(add.errors[0].error)], [[], 1, true], 'Add Feeds with a feed that is here: refused, with the way to go');
    equal(load()[3].feeds.length, feedsBefore.feeds.length, 'and no second entry');
    RSSParser.parseAlbumFeed = async () => album('new') as any;
    globalThis.fetch = (async () => new Response('{}')) as typeof fetch; // the route asks the Podcast Index for a new feed
    const twice = await call('POST', ['https://93.184.215.14/new.xml', 'https://93.184.215.14/new.xml']);
    equal([twice.added.length, twice.errors.length, load()[3].feeds.length], [1, 1, feedsBefore.feeds.length + 1], 'Add Feeds with a new feed twice in one press: one entry');
  } finally {
    RSSParser.parseAlbumFeed = parse;
    globalThis.fetch = realFetch;
    process.chdir(repo);
    rmSync(dir, { recursive: true, force: true });
  }
}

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
  const noRow = await read(goodRows, readable(OTHER, 'half').replace(/address="[^"]*"/, ''));
  equal([noRow.tracks[0].value?.recipients, noRow.tracks[0].value?.unreadable, noRow.tracks[0].paymentRecipients], [[], 1, undefined], 'XML with a list and no row that can be read: the block stays, and it pays nobody');
  equal(recipientsFor(noRow.tracks[0] as any, noRow as any)?.map((r) => r.address), [NODE, OTHER], 'so the song pays the payees of the album, as a song with no list does');
  equal((await read(goodRows, '')).tracks[0].value, undefined, 'XML with a list and no row at all: no block');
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

  await checkReparse();
  await checkReparseRoute();

  if (failures.length > 0) { console.log(`${failures.length} FAILED, ${passed} passed`); process.exit(1); }
  console.log(`all ${passed} passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
