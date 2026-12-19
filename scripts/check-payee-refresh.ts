// Assertions for the nightly payee refresh (lib/payee-refresh.ts): new payees of a feed are taken over, and
// a wrong or empty answer of a feed never replaces good payees. No network: the feeds are objects in here.
//
//   npx tsx scripts/check-payee-refresh.ts

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_ALBUMS, refreshAlbums, type CachedAlbum } from '../lib/payee-refresh';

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
const song = (title: string, guid: string | undefined, ...rows: any[]) => ({ title, guid, ...(rows.length > 0 ? pays(...rows) : {}) });

async function main() {
  const one = async (old: CachedAlbum, fresh: () => any) => {
    const before = JSON.stringify(old);
    const result = await refreshAlbums([old], async () => fresh());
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

  // A problem: the album keeps everything, also when one of its songs has good new payees
  const good = song('One', 'one', row(OTHER));
  const problems: Array<[string, () => any]> = [
    ['no answer', () => { throw new Error('Failed to fetch RSS feed: 503'); }],
    ['no album in the feed', () => null],
    ['another feed guid', () => album(1, { feedGuid: 'other', tracks: [good, song('Two', 'two', row(NODE))] })],
    ['no feed guid', () => album(1, { feedGuid: undefined, tracks: [good, song('Two', 'two', row(NODE))] })],
    ['a song is gone', () => album(1, { tracks: [good] })],
    ['no songs', () => album(1, { tracks: [] })],
    ['a song names nobody', () => album(1, { tracks: [good, song('Two', 'two')] })],
    ['the album names nobody', () => album(1, { value: undefined, paymentRecipients: undefined, tracks: [good, song('Two', 'two', row(NODE))] })],
    ['an empty list', () => album(1, { ...pays(), tracks: [good, song('Two', 'two', row(NODE))] })],
    ['all shares 0', () => album(1, pays(row(OTHER, 0)))],
    ['a share that is no number', () => album(1, pays(row(OTHER, 50), row(NODE, NaN)))],
    ['a negative share', () => album(1, pays(row(OTHER, 50), row(NODE, -1)))],
    ['a node key that is too short', () => album(1, pays(row(OTHER, 50), row(NODE.slice(0, 64), 50)))],
    ['a node key with a space', () => album(1, pays(row(`${OTHER} `)))],
    ['an address with no host', () => album(1, pays(row('a@b')))],
    ['a node key as an address', () => album(1, pays({ ...row(OTHER), type: 'lnaddress' }))],
    ['an unknown type', () => album(1, pays(row(OTHER, 50), { ...row(OTHER), type: 'wallet' }))],
    ['another kind of block', () => album(1, { value: { type: 'bitcoin', method: 'x', recipients: [row(OTHER)] } })],
  ];
  for (const [what, answer] of problems) {
    const result = await one(album(1), answer);
    equal([result.changed.length, result.problems.length], [0, 1], `${what}: the old payees stay, and it is reported`);
  }

  // One bad feed does not stop the others; too many changes stop all
  const many = (n: number) => Array.from({ length: n }, (_, i) => album(i));
  const changeAll = async (a: CachedAlbum) => ({ ...a, ...pays(row(OTHER)) });
  const mixed = await refreshAlbums(many(8), async (a) => { if (a.feedId === 'feed-3') throw new Error('timeout'); return changeAll(a); });
  equal([mixed.changed.length, mixed.problems], [7, ['Album 3: timeout']], 'one feed with a problem: the others are taken over');
  equal((await refreshAlbums(many(MAX_ALBUMS), changeAll)).changed.length, MAX_ALBUMS, `${MAX_ALBUMS} changed albums are written`);
  const tooMany = await refreshAlbums(many(MAX_ALBUMS + 1), changeAll);
  equal([tooMany.changed.length, tooMany.problems.length], [0, 1], `${MAX_ALBUMS + 1} changed albums: nothing is written, and it is reported`);

  // The real cache: two songs of one album must not go by the same key
  const { albums } = JSON.parse(readFileSync(join(__dirname, '../public/static-albums.json'), 'utf8'));
  const marked = albums.map((a: any) => ({ ...a, tracks: a.tracks.map((t: any, i: number) => ({ ...t, ...pays(row(NODE, i + 1)) })) }));
  for (const a of marked) {
    equal(await refreshAlbums([a], async () => JSON.parse(JSON.stringify(a))), { changed: [], problems: [] }, `${a.title}: each song finds itself`);
  }

  if (failures.length > 0) { console.log(`${failures.length} FAILED, ${passed} passed`); process.exit(1); }
  console.log(`all ${passed} passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
