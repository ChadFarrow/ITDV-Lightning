// Assertions for what a boost sends and posts — the repo's stand-in for unit tests.
//
//   npx tsx scripts/check-boost-messages.ts
//
// It covers who a boost pays (lib/payment-recipients.ts), the keysend records
// (lib/boostagram.ts, the auto boost in utils/payment-utils.ts), the LNURL comment, invoice amount and time limit
// (lib/lnurl-service.ts, lib/lnurl-invoice.ts), an NWC payment with no answer
// (lib/nwc-service.ts), the Nostr note text (lib/boost-to-nostr-service.ts), what the
// listener reads about a row with no confirmed payment (lib/boost-problems.ts), the
// memory of a boost that has no result yet (lib/boost-runs.ts),
// /api/nostr/publish end to end, the BoostBox store:
// lib/boostbox-service.ts, the /api/boostbox route and lib/boostbox-guard.ts, and that
// only the live site sends either of them out (lib/outbound-guard.ts). Nothing
// leaves this process: the route's relay sockets, the LNURL payees, the auto boost's
// wallet and tardbox are fakes.

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bech32 } from 'bech32';
import { generateSecretKey, getPublicKey, nip19, verifyEvent, type Event } from 'nostr-tools';
import {
  APP_NAME,
  buildBoostagram,
  buildBoostRecords,
  buildLnurlComment,
  customRecordOf,
  feedTitleOf,
  toHexTlvRecords,
  TLV_BOOSTAGRAM,
  TLV_SPHINX,
  TLV_TIP_NOTE,
  type BoostMetadata,
} from '../lib/boostagram';
import { BoostToNostrService, noteTitle, type TrackMetadata } from '../lib/boost-to-nostr-service';
import { boostSentence, parseBoostNote } from '../lib/boost-note';
import { boostProblemOf, boostProblemText, boostTextFor, fromWebln } from '../lib/boost-problems';
import { boostTargetOf, createBoostRuns } from '../lib/boost-runs';
import { albumRecipientsFor, recipientsFor, whyNobodyIsPaid, type PaymentRecipient } from '../lib/payment-recipients';
import { SITE_FEE, siteFeeNote } from '../lib/site-fee';
import { PROMO_TRACK } from '../lib/promo-track';
import { boostBoxBaseOf, isLiveSite, testNoteOf, testRelaysOf } from '../lib/outbound-guard';

let checks = 0;
function fail(message: string): never {
  process.stderr.write(`❌ ${message}\n`); // not console.error: a check can mute that one
  process.exit(1);
}
function check(condition: unknown, message: string) {
  checks++;
  if (!condition) fail(message);
}
function equal(actual: unknown, expected: unknown, message: string) {
  checks++;
  if (actual !== expected) fail(`${message}\n   expected: ${JSON.stringify(expected)}\n   actual:   ${JSON.stringify(actual)}`);
}
const hexToText = (hex: string) => Buffer.from(hex, 'hex').toString('utf8');
// What the Alby SDK's WebLN keysend does to each customRecords value before it sends it.
const walletEncode = (text: string) => Buffer.from(text, 'utf8').toString('hex');

// A track boost as the album page builds it (app/album/[id]/AlbumDetailClient.tsx).
const trackBoost: BoostMetadata = {
  title: 'Sing For You',
  artist: 'The Doerfels',
  album: 'Disco Swag - The Album',
  episode: 'Sing For You',
  url: 'https://doerfelverse.com/album/disco-swag-the-album',
  appName: 'ITDV App',
  senderName: 'rev.hodl',
  message: 'great track',
  itemGuid: '12711f57-item',
  podcastFeedGuid: 'b2a87a4c-86f0-5194-9eb3-dcba42ce0695',
  feedUrl: 'https://www.doerfelverse.com/feeds/disco-swag-album.xml',
};

// --- What the listener reads about a row with no confirmed payment (lib/boost-problems.ts) ---
{
  const maybePaid = 'The wallet did not answer, so this may be paid. Look in the wallet before you send it again';
  equal(
    boostProblemText(2, [{ name: 'Wavlake', reason: 'The payee did not answer in time, so it was not paid' }]),
    'Boost sent, but 1 of 3 payments had a problem. Wavlake: The payee did not answer in time, so it was not paid.',
    'one row of three: its name and its reason',
  );
  equal(
    boostProblemText(0, [{ name: 'A', reason: 'User rejected' }, { name: 'B', reason: 'User rejected.' }, { name: 'A', reason: 'User rejected' }]),
    'No payment of this boost was confirmed. A, B: User rejected.',
    'rows with one reason share a sentence, and a name shows once',
  );
  equal(
    boostProblemText(1, [{ name: 'A', reason: 'no route' }, { name: 'B', reason: '' }]),
    'Boost sent, but 2 of 3 payments had a problem. A: no route. B: Unknown error.',
    'each reason has its own sentence, and an empty one still says something',
  );
  for (const paid of [0, 1]) {
    const text = boostProblemText(paid, [{ name: 'constructor', reason: maybePaid }]);
    check(text.endsWith(`constructor: ${maybePaid}.`), 'the reason of a row that may be paid stays whole');
    check(!/not paid|failed/i.test(text), 'a row that may be paid is never called failed or not paid');
  }
  check(boostProblemText(0, [{ name: 'A', reason: 'constructor' }]).endsWith('A: constructor.'), 'a reason that is an Object key');

  const row = { name: 'Wavlake', address: 'wavlake@wavlake.com' };
  for (const [error, reason] of [
    [new Error('no route'), 'no route'],
    ['no route', 'no route'],
    [{ message: 'no route' }, 'no route'], // a wallet can reject with a plain object
    [{ code: 1 }, ''],
    [undefined, ''],
    [null, ''],
  ] as Array<[unknown, string]>) {
    equal(boostProblemOf(row, error).reason, reason, `the reason of ${JSON.stringify(error)}`);
  }
  equal(boostProblemOf(row, 'x').name, 'Wavlake', 'the row has the name of the recipient');
  equal(boostProblemOf({ address: row.address }, 'x').name, row.address, 'a recipient with no name has its address');
  equal(boostProblemOf(row, maybePaid).reason, maybePaid, 'the reason of a row that may be paid is not cut');
  // Both come from a feed, a payee or a wallet, and the toast stays on the page.
  const long = boostProblemOf({ name: 'n'.repeat(5000), address: 'a' }, 'r'.repeat(5000));
  equal(`${long.name.length} ${long.reason.length}`, '60 200', 'a long name and a long reason are cut');
}

// --- TLV 7629169 -----------------------------------------------------------------
{
  const record = buildBoostagram(trackBoost, { action: 'boost', amountSats: 90, totalSats: 121, recipientName: 'The Doerfels' });
  equal(record.podcast, 'Disco Swag - The Album', 'podcast is the feed title (the album), not the artist');
  equal(record.episode, 'Sing For You', 'episode is the track');
  equal(record.guid, trackBoost.podcastFeedGuid, 'bLIP-10 guid carries the feed GUID');
  equal(record.episode_guid, trackBoost.itemGuid, 'episode_guid carries the item GUID');
  equal(record.remote_feed_guid, trackBoost.podcastFeedGuid, 'remote_feed_guid stays: Helipad and the BoostBot read it');
  equal(record.remote_item_guid, trackBoost.itemGuid, 'remote_item_guid stays: Helipad and the BoostBot read it');
  check(!('feedId' in record) && !('feedID' in record), 'no hard-coded Podcast Index id');
  equal(record.value_msat, 90_000, 'value_msat is this split, not an equal share');
  equal(record.value_msat_total, 121_000, 'value_msat_total is the whole boost');
  equal(record.action, 'boost', 'a manual boost is "boost"');
  equal(record.sender_name, 'rev.hodl', 'sender_name');
  equal(record.name, 'The Doerfels', 'name is the split recipient');
  equal(record.album, 'Disco Swag - The Album', 'album');
  equal(record.feed, trackBoost.feedUrl, 'feed is the feed URL');
  equal(record.url, trackBoost.feedUrl, 'url is the feed URL');
  const noFeed = buildBoostagram({ ...trackBoost, feedUrl: undefined }, { action: 'auto', amountSats: 1, totalSats: 1 });
  check(!('feed' in noFeed) && !('url' in noFeed), 'no feed URL is sent when it is not known (no default feed)');
  equal(noFeed.guid, trackBoost.podcastFeedGuid, 'the feed GUID still identifies the feed');
}
{
  // Now Playing in shuffle, or with nothing loaded: no real album, so the old value.
  for (const album of ['Shuffle All', 'shuffle all', 'Unknown Album', '', undefined]) {
    const meta = { ...trackBoost, album };
    equal(feedTitleOf(meta), 'The Doerfels', `album ${JSON.stringify(album)} is not a feed title`);
    check(!('album' in buildBoostagram(meta, { action: 'boost', amountSats: 1, totalSats: 1 })), `album ${JSON.stringify(album)} is not sent`);
  }
  equal(feedTitleOf({}), 'Unknown Artist', 'last fallback');
}
{
  const records = buildBoostRecords(trackBoost, { action: 'boost', amountSats: 90, totalSats: 121, recipientName: 'The Doerfels' });
  equal(Object.keys(records).sort().join(','), [TLV_BOOSTAGRAM, TLV_TIP_NOTE, TLV_SPHINX].map(String).sort().join(','), 'three records with a message');
  equal(JSON.parse(records[TLV_BOOSTAGRAM]).podcast, 'Disco Swag - The Album', '7629169 is plain JSON text');
  equal(records[TLV_TIP_NOTE], 'great track', '7629171 is the message as text');
  const sphinx = JSON.parse(records[TLV_SPHINX]);
  equal(sphinx.podcast, 'Disco Swag - The Album', 'Sphinx podcast matches 7629169');
  equal(sphinx.amount, 121, 'Sphinx amount is the whole boost in sats');
  check(!(TLV_TIP_NOTE in buildBoostRecords({ ...trackBoost, message: undefined }, { action: 'boost', amountSats: 1, totalSats: 1 })), 'no 7629171 without a message');

  const hex = toHexTlvRecords(records);
  equal(hex.length, 3, 'NWC gets every record');
  for (const { type, value } of hex) {
    check(/^[0-9a-f]+$/.test(value), `NWC record ${type} is hex`);
    equal(hexToText(value), records[type], `NWC record ${type} decodes to the same text`);
  }
  const emoji = toHexTlvRecords({ [TLV_TIP_NOTE]: 'ünïcode ⚡' })[0].value;
  equal(hexToText(emoji), 'ünïcode ⚡', 'hex encoding is UTF-8');
}

// --- The recipient's own record (customKey and customValue in the feed) ---------------
// One shared node serves many artists, and only this record says which one gets the sats.
{
  const wavlake = { customKey: '16180339', customValue: '6bece1b8-5385-4a33-9224-09e7f3ee6965' };
  equal(JSON.stringify(customRecordOf(wavlake)), `{"16180339":"${wavlake.customValue}"}`, 'a Wavlake pair is one record');
  const records = { ...buildBoostRecords(trackBoost, { action: 'boost', amountSats: 90, totalSats: 121 }), ...customRecordOf(wavlake) };
  equal(Object.keys(records).sort().join(), [TLV_BOOSTAGRAM, TLV_TIP_NOTE, TLV_SPHINX, 16180339].map(String).sort().join(), 'WebLN: it comes beside the three records of the app');
  const nwc = toHexTlvRecords(records).filter((r) => r.type === 16180339);
  equal(nwc.map((r) => hexToText(r.value)).join(), wavlake.customValue, 'NWC: one record with a number as its type and the text as hex');

  const value = 'artist';
  for (const key of ['65536', ' 696969 ', 906608, '9007199254740991']) {
    equal(JSON.stringify(customRecordOf({ customKey: key, customValue: value })), `{"${String(key).trim()}":"artist"}`, `customKey ${JSON.stringify(key)} is sent`);
  }
  const bad: Array<[unknown, string]> = [
    [undefined, 'no key'], ['', 'an empty key'], ['abc', 'text'], ['16180339x', 'a number with text'], ['-16180339', 'a negative number'],
    ['16180339.5', 'a fraction'], [16180339.5, 'a fraction, as a number'], ['1e6', 'an exponent'], ['0x10000', 'hex digits'], ['016180339', 'a leading zero'],
    ['0', 'zero'], ['65535', 'below the range of custom records'], ['9007199254740992', 'a number that JavaScript cannot hold'],
    [String(TLV_BOOSTAGRAM), 'the boostagram'], [String(TLV_TIP_NOTE), 'the message'], [String(TLV_SPHINX), 'the Sphinx record'],
    ['5482373484', 'the preimage of the keysend itself'], [{}, 'an object'], [null, 'null'],
  ];
  for (const [key, what] of bad) equal(JSON.stringify(customRecordOf({ customKey: key, customValue: value })), '{}', `customKey ${JSON.stringify(key)}: ${what}, so no record`);
  for (const none of [undefined, null, '', '   ', 5, {}]) equal(JSON.stringify(customRecordOf({ customKey: '16180339', customValue: none })), '{}', `customValue ${JSON.stringify(none)}: no record`);
  equal(Object.keys(customRecordOf({ customKey: '16180339', customValue: 'ü'.repeat(64) })).length, 1, 'a customValue of 128 bytes fits');
  equal(JSON.stringify(customRecordOf({ customKey: '16180339', customValue: 'ü'.repeat(64) + 'x' })), '{}', 'a longer one could make the whole payment fail, so no record');
  for (const none of [{}, undefined]) equal(JSON.stringify(customRecordOf(none)), '{}', 'a recipient without a pair: no record');
}

// --- Who a boost pays (lib/payment-recipients.ts) --------------------------------------
{
  const A = '02' + 'a'.repeat(64);
  const B = '03' + 'b'.repeat(64);
  const block = (...recipients: unknown[]) => ({ value: { type: 'lightning', method: 'keysend', recipients } }) as any;
  const node = (address: string, split: number, more = {}) => ({ type: 'node', address, split, ...more });
  const to = (address: string, split: number, more = {}) => ({ type: 'lnaddress', address, split, ...more });
  const show = (rows?: PaymentRecipient[]) => rows && rows.map((r) => `${r.type}:${r.address.slice(0, 4)}:${r.split}${r.customKey ? `:${r.customKey}=${r.customValue}` : ''}`).join(' ');
  const pays = (track: any, album: any, want: string | undefined, message: string) => equal(show(recipientsFor(track, album)), want, message);

  const album = { title: 'Album', ...block(to('artist@x.example', 90), to('wavlake@x.example', 10, { fee: true })) };
  pays({ title: 'One', ...block(node(A, 100, { customKey: '16180339', customValue: 'one' })) }, album, 'node:02aa:100:16180339=one', 'the song has a block: the song\'s');
  pays({ title: 'One' }, album, 'lnaddress:arti:90 lnaddress:wavl:10', 'the song has none: the album\'s, with its types');
  pays({ title: 'One', ...block() }, album, 'lnaddress:arti:90 lnaddress:wavl:10', 'a block with no rows is none');
  pays({ title: 'One', ...block(node(A, 0), node('', 5), { type: 'wallet', address: 'x', split: 5 }, node(B, NaN)) }, album, 'lnaddress:arti:90 lnaddress:wavl:10', 'a block with no row that can be paid is none');
  pays({ title: 'One', ...block(to('b@x.example', 40), node(A, 60), node(B, 0)) }, album, 'lnaddress:b@x.:40 node:02aa:60', 'both types: in the order of the feed, without the row of 0');
  pays({ title: 'One', paymentRecipients: [node(B, 7)] }, undefined, 'node:03bb:7', 'a list with no block (an older cache) still counts');
  pays({ title: 'One' }, { title: 'Album' }, undefined, 'nobody named: no list, never an empty one');
  pays(undefined, undefined, undefined, 'nothing playing: no list');
  equal(recipientsFor({ title: 'One', ...block(node(A, 1, { name: 'Ann', fee: true })) }, album)![0].name, 'Ann', 'the name stays');

  // A video with no sound file of its own pays what the song with its title pays, not its album-wide block
  const videos = { title: 'Live', ...block(node(B, 1)), tracks: [
    { title: 'Set', videoUrl: 'v', ...block(...Array.from({ length: 60 }, () => node(B, 1))) },
    { title: 'Set - One', url: 'a', ...block(node(A, 95)) },
    { title: 'Song', url: 'a', videoUrl: 'v', ...block(node(A, 5)) },
    { title: 'Song - Other', url: 'a', ...block(node(B, 9)) },
  ] };
  pays(videos.tracks[0], videos, 'node:02aa:95', 'a video pays the split of its song');
  pays(videos.tracks[2], videos, 'node:02aa:5', 'a song that also has a video pays its own split');

  equal(show(albumRecipientsFor({ title: 'Album', ...album, tracks: [{ title: 'One', ...block(node(A, 95)) }, { title: 'Two', ...block(node(B, 3)) }] })), 'node:02aa:95', 'an album boost pays the split of its first song');
  equal(show(albumRecipientsFor({ ...album, tracks: [{ title: 'One' }] })), 'lnaddress:arti:90 lnaddress:wavl:10', 'a first song with no block: the album\'s');
  equal(show(albumRecipientsFor({ ...album, tracks: [] })), 'lnaddress:arti:90 lnaddress:wavl:10', 'no songs: the album\'s');
  equal(albumRecipientsFor({ title: 'Album', tracks: [{ title: 'One' }] }), undefined, 'nobody named: no list');

  // The boost window offers no Send for these, and shows the line
  const share = (split: number) => ({ address: 'a@b.example', split, type: 'lnaddress' });
  equal(whyNobodyIsPaid(50, undefined), 'its feed names nobody to pay', 'no list: nobody to pay');
  equal(whyNobodyIsPaid(50, []), 'its feed names nobody to pay', 'an empty list: nobody to pay');
  equal(whyNobodyIsPaid(50, [share(0)]), 'its feed names nobody to pay', 'only a share of 0: nobody to pay');
  equal(whyNobodyIsPaid(1, [share(1), share(1)]), '1 sat is less than 1 sat for each of its 2 payees', 'every share is below 1 sat');
  equal(whyNobodyIsPaid(1, [share(1)]), undefined, '1 sat for one payee: it is paid');
  equal(whyNobodyIsPaid(50, [share(99), share(1)]), undefined, 'one payee gets less than 1 sat, the other one is paid');

  // One constant for the site fee, and no payee in the code for a song that names nobody
  const code = execFileSync('git', ['grep', '-l', '-e', SITE_FEE.address, '-e', '03740ea02585', '--', 'app', 'components', 'contexts', 'hooks', 'lib', 'utils'], { encoding: 'utf8' }).trim();
  equal(code, 'lib/site-fee.ts', 'the address of the site fee is in one file');
  equal(siteFeeNote(25), '+ 2 sats site fee (27 sats in all)', 'the words for the listener hold the fee and the sum');
  const id = (customValue: string) => ({ customKey: '16180339', customValue });
  equal(show(albumRecipientsFor({ title: 'Album', ...block(node(A, 100, id('album'))), tracks: [{ title: 'One', ...block(node(A, 100, id('one'))) }] })),
    'node:02aa:100:16180339=album', 'the same split under both: the album boost is for the album, not for its first song');
  equal(show(albumRecipientsFor({ title: 'Album', ...block(node(A, 90, id('album'))), tracks: [{ title: 'One', ...block(node(A, 95, id('one'))) }] })),
    'node:02aa:95:16180339=one', 'another split: the one of the first song, as before');
}

// The real albums: a song pays the rows of its own block, each with its pair. This also holds the two
// splits that are typed in lib/payment-recipients.ts to what the songs of those feeds say.
{
  const { albums } = JSON.parse(readFileSync(join(__dirname, '../public/static-albums.json'), 'utf8'));
  const show = (rows: any[]) => rows.map((r) => `${r.type} ${r.address} ${r.split} ${r.name} ${JSON.stringify(customRecordOf(r))}`).join('\n');
  let pairs = 0;
  for (const album of albums) for (const track of album.tracks) {
    const own = (track.value?.recipients || []).filter((r: any) => /^(node|lnaddress)$/.test(r.type) && r.split > 0);
    if (own.length === 0 || !track.url) continue;
    equal(show(recipientsFor(track, album) || []), show(own), `${album.title} / ${track.title}: the rows of its own block`);
    for (const r of own) if (r.customKey) { pairs++; check(show([r]).includes(r.customValue), `${album.title} / ${track.title}: the pair of ${r.name} is sent`); }
  }
  check(pairs > 0, 'the cached feeds hold pairs');

  // The promo of "Shuffle All" is in no feed. Its node must be one that the feeds give to the Doerfels
  const rows = albums.flatMap((a: any) => [a, ...a.tracks]).flatMap((x: any) => x.value?.recipients || []);
  const promo = recipientsFor(PROMO_TRACK) || [];
  equal(promo.map((r) => `${r.type} ${r.split} ${r.name}`).join(), 'node 100 The Doerfels', 'the promo pays one payee');
  const names = rows.filter((r: any) => r.address === promo[0].address).map((r: any) => r.name);
  check(names.includes('The Doerfels') && !names.some((n: string) => /steven|sovereign/i.test(n)), 'the node of the promo is The Doerfels\' node in the feeds');
}

// --- LNURL comment ------------------------------------------------------------------
{
  const comment = buildLnurlComment('Boost for "Sing For You" by The Doerfels', trackBoost);
  equal(comment, 'Boost for "Sing For You" by The Doerfels from rev.hodl: great track', 'LNURL comment');
  check(comment.indexOf('Boost for', 1) === -1, 'the comment says "Boost for" once');
  equal(buildLnurlComment('Boost for X by Y'), 'Boost for X by Y', 'comment without metadata');
}

// A BOLT11 invoice with this prefix and a real checksum. The data part is filler: the app
// reads only the prefix, and the (fake) wallet reads nothing.
const bolt11 = (prefix: string, seed = 7) => bech32.encode(prefix, Array.from({ length: 300 }, (_, i) => (i * seed) % 32), 2000);
const invoiceFor = (msats: number, seed?: number) => bolt11(`lnbc${msats * 10}p`, seed);

// --- LNURL comment against commentAllowed (LUD-12, lib/lnurl-service.ts) -------------
// wavlake@wavlake.com, the 10% row of the Wavlake feeds, sends no commentAllowed. Each
// fake payee here refuses a comment it does not take, as a strict server may.
async function checkLnurlComment() {
  const { LNURLService, fitLnurlComment } = await import('../lib/lnurl-service');
  const text = buildLnurlComment('Boost for "Sing For You" by The Doerfels', trackBoost);
  const link = 'https://example.com/a/long/path';

  for (const none of [undefined, null, 0, -1, 0.5, NaN, '255', true]) {
    equal(fitLnurlComment(text, none), undefined, `commentAllowed ${JSON.stringify(none)}: no comment`);
  }
  equal(fitLnurlComment(undefined, 255), undefined, 'no text: no comment');
  equal(fitLnurlComment('', 255), undefined, 'empty text: no comment');
  equal(fitLnurlComment(text, 255), text, 'large enough: the whole comment');
  equal(fitLnurlComment(text, text.length), text, 'exactly the length: the whole comment');
  equal(fitLnurlComment(text, 9), 'Boost for', 'smaller than the text: cut at the limit');
  equal(fitLnurlComment(`look ${link} now`, 5 + link.length), `look ${link}`, 'a link that ends at the limit stays');
  equal(fitLnurlComment(`look ${link} now`, 4 + link.length), 'look', 'a link one character too long is left out');
  equal(fitLnurlComment(`look ${link} now`, 8), 'look', 'a cut inside "https://" leaves the link out');
  equal(fitLnurlComment(`a ${link} b ${link}`, 10 + link.length), `a ${link} b`, 'only the link at the limit is left out');
  equal(fitLnurlComment(link, 10), undefined, 'only a link, and it does not fit: no comment');

  const realFetch = globalThis.fetch;
  const asked: URL[] = [];
  const payees: Record<string, unknown> = { artist: 255, wavlake: undefined, zero: 0, short: 20 };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const name = url.pathname.split('/').pop() as string;
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (url.pathname.startsWith('/.well-known/lnurlp/')) {
      return json({
        tag: 'payRequest', callback: `https://pay.example/cb/${name}`, minSendable: 1000, maxSendable: 1e9,
        metadata: '[]', allowsNostr: true, commentAllowed: payees[name],
      });
    }
    asked.push(url);
    const comment = url.searchParams.get('comment');
    if (comment !== null && comment.length > (Number(payees[name]) || 0)) {
      return json({ status: 'ERROR', reason: 'LNURL-pay destination does not support comments' });
    }
    return json({ pr: invoiceFor(Number(url.searchParams.get('amount')), name.length) });
  }) as typeof fetch;

  const want: Record<string, string | null> = { artist: text, wavlake: null, zero: null, short: 'Boost for "Sing For' };
  const names = Object.keys(want);
  const zapRequest = { kind: 9734, content: text };
  try {
    // Both callers, all rows of a split at once: no row stops or changes another one.
    for (const path of ['payment', 'zap'] as const) {
      asked.length = 0;
      const invoices = await Promise.all(names.map((name, i) => {
        const msats = (i + 1) * 10_000;
        return path === 'payment'
          ? LNURLService.getPaymentInvoice(`${name}@pay.example`, msats, text)
          : LNURLService.getZapInvoice(`${name}@pay.example`, msats, zapRequest, text);
      }));
      equal(asked.length, names.length, `${path}: one invoice request per row`);
      names.forEach((name, i) => {
        const url = asked.filter((u) => u.pathname === `/cb/${name}`)[0];
        equal(invoices[i], invoiceFor((i + 1) * 10_000, name.length), `${path} ${name}: an invoice for the full amount`);
        equal(url.searchParams.get('comment'), want[name], `${path} ${name}: the comment it takes`);
        equal(url.searchParams.get('nostr'), path === 'zap' ? JSON.stringify(zapRequest) : null, `${path} ${name}: the zap request does not change`);
      });
    }
  } finally {
    globalThis.fetch = realFetch;
  }
}

// --- LNURL invoice amount and time limit (lib/lnurl-invoice.ts, lib/lnurl-service.ts) ----
// LUD-06: the app must check that the invoice is for the amount it asked for. A payee that
// sends another invoice, or never answers, loses its own row only.
async function checkLnurlInvoice() {
  const { LNURLService } = await import('../lib/lnurl-service');
  const { invoiceMsats } = await import('../lib/lnurl-invoice');
  const { NWCService } = await import('../lib/nwc-service');

  // A real 20u invoice, from light-bolt11-decoder's own tests.
  const real = 'lnbc20u1p3y0x3hpp5743k2g0fsqqxj7n8qzuhns5gmkk4djeejk3wkp64ppevgekvc0jsdqcve5kzar2v9nr5gpqd4hkuetesp5ez2g297jduwc20t6lmqlsg3man0vf2jfd8ar9fh8fhn2g8yttfkqxqy9gcqcqzys9qrsgqrzjqtx3k77yrrav9hye7zar2rtqlfkytl094dsp0ms5majzth6gt7ca6uhdkxl983uywgqqqqlgqqqvx5qqjqrzjqd98kxkpyw0l9tyy8r8q57k7zpy9zjmh6sez752wj6gcumqnj3yxzhdsmg6qq56utgqqqqqqqqqqqeqqjq7jd56882gtxhrjm03c93aacyfy306m4fq0tskf83c0nmet8zc2lxyyg3saz8x6vwcp26xnrlagf9semau3qm2glysp7sv95693fphvsp54l567';
  equal(invoiceMsats(real), 2_000_000, 'a real 20u invoice');
  equal(invoiceMsats(real.toUpperCase()), 2_000_000, 'upper case, as in a QR code');
  const amounts: Array<[string, number]> = [['lnbc1', 1e11], ['lnbc20m', 2e9], ['lnbc2500u', 250_000_000], ['lnbc10n', 1000], ['lnbc10p', 1]];
  for (const [prefix, msats] of amounts) equal(invoiceMsats(bolt11(prefix)), msats, `${prefix} in msats`);
  check(/^lnbc1/.test(bolt11('lnbc')), 'in an invoice with no amount, the 1 is the separator');
  equal(invoiceMsats(bolt11('lnbc')), null, 'no amount is not "1"');
  const unreadable: unknown[] = [
    undefined, null, 42, {}, '', 'hello', real.slice(0, -1) + '8', real.slice(0, 60), bolt11('lnbc25p'), bolt11('lnbc020u'),
    bolt11('lnbc20x'), bolt11('lntb20u'), bolt11('lnbcrt20u'), bolt11('lnurl'), bolt11(`lnbc${'9'.repeat(20)}`),
  ];
  for (const bad of unreadable) equal(invoiceMsats(bad), null, `unreadable: ${String(bad).slice(0, 24)}`);

  const SILENT = 'silent'; // answers never: the request ends only when the app aborts it
  const rows: Record<string, { pr?: unknown; error?: RegExp }> = {
    right: { pr: invoiceFor(50_000) },
    higher: { pr: invoiceFor(50_001), error: /different amount/ },
    double: { pr: invoiceFor(100_000), error: /different amount/ },
    lower: { pr: invoiceFor(49_999), error: /different amount/ },
    noamount: { pr: bolt11('lnbc'), error: /no amount or cannot be read/ },
    unreadable: { pr: 'lnbc500n1notaninvoice', error: /no amount or cannot be read/ },
    notext: { pr: { a: 1 }, error: /no amount or cannot be read/ },
    noinvoice: { pr: SILENT, error: /did not answer in time/ },
    nodata: { error: /did not answer in time/ },
    slowbody: { pr: invoiceFor(50_000), error: /did not answer in time/ },
    right2: { pr: invoiceFor(50_000, 5) },
  };
  const realFetch = globalThis.fetch;
  const realLimit = LNURLService.timeoutMs;
  check(realLimit >= 10_000 && realLimit <= 30_000, 'the real time limit gives a slow payee a fair time');
  const never = (signal?: AbortSignal | null) => new Promise<never>((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason));
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const name = url.pathname.split('/').pop() as string;
    if (url.pathname.startsWith('/.well-known/lnurlp/')) {
      if (name === 'nodata') return never(init?.signal);
      return new Response(JSON.stringify({ tag: 'payRequest', callback: `https://pay2.example/cb/${name}`, minSendable: 1000, maxSendable: 1e9, metadata: '[]', allowsNostr: true }));
    }
    if (name === 'slowbody') return { ok: true, json: () => never(init?.signal) } as unknown as Response;
    return rows[name].pr === SILENT ? never(init?.signal) : new Response(JSON.stringify({ pr: rows[name].pr }));
  }) as typeof fetch;
  LNURLService.timeoutMs = 100;

  const names = Object.keys(rows);
  const realError = console.error; // each refused row logs its reason; it is expected here
  console.error = () => {};
  try {
    const paid: string[] = [];
    const nwc = new NWCService();
    nwc.payInvoice = async (invoice: string) => { paid.push(invoice); return { preimage: '00' }; };
    const routes: Record<string, (address: string) => Promise<unknown>> = {
      payment: (a) => LNURLService.getPaymentInvoice(a, 50_000, 'hi'),
      zap: (a) => LNURLService.getZapInvoice(a, 50_000, { kind: 9734 }, 'hi'),
      nwc: async (a) => {
        const result = await nwc.payLightningAddress(a, 50, 'hi');
        if (result.error) throw new Error(result.error);
        return rows[a.split('@')[0]].pr;
      },
    };
    for (const route of Object.keys(routes)) {
      const results = await Promise.race([
        Promise.allSettled(names.map((name) => routes[route](`${name}@pay2.example`))),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${route}: a row hangs`)), 5000)),
      ]);
      results.forEach((result, i) => {
        const { pr, error } = rows[names[i]];
        if (!error) {
          equal(result.status === 'fulfilled' && result.value, pr, `${route} ${names[i]}: the invoice goes to the wallet`);
        } else {
          check(result.status === 'rejected' && error.test(result.reason.message), `${route} ${names[i]}: refused with a plain message (${result.status === 'rejected' ? result.reason.message : 'not refused'})`);
        }
      });
    }
    equal(paid.sort().join(), [rows.right.pr, rows.right2.pr].sort().join(), 'NWC pays the two right invoices, once each, and no other');

    // The listener put the boost away while the payee's server was busy: the invoice is not paid.
    const asked: string[] = [];
    const stopped = await nwc.payLightningAddress('right@pay2.example', 50, 'hi', () => { asked.push('asked'); throw new Error('stopped'); });
    check(stopped.error === 'stopped' && !stopped.unknown && asked.length === 1 && paid.length === 2, 'NWC asks again after the invoice came, and pays nothing when the boost was put away');
  } finally {
    console.error = realError;
    LNURLService.timeoutMs = realLimit;
    globalThis.fetch = realFetch;
  }
}

// --- NWC: a payment that the wallet does not answer (lib/nwc-service.ts) ---------------
// No answer does not mean "not paid". The app asks the wallet with lookup_invoice before it
// says that a row failed, or the listener taps again and pays twice.
async function checkNwcUnanswered() {
  const { createHash } = await import('node:crypto');
  const { NWCService } = await import('../lib/nwc-service');
  type Reply = { result?: unknown; error?: { code: string; message: string } };
  const NONE = null; // the wallet does not answer
  const settled: Reply = { result: { type: 'outgoing', state: 'settled', settled_at: 1, preimage: 'aa' } };
  // Alby Hub knows a keysend's preimage from the start, so a preimage alone proves nothing.
  const pending: Reply = { result: { type: 'outgoing', state: 'pending', preimage: 'aa' } };
  const failed: Reply = { result: { type: 'outgoing', state: 'failed' } };
  const notFound: Reply = { error: { code: 'NOT_FOUND', message: 'not found' } };
  type Want = 'paid' | 'failed' | 'unknown';
  const cases: Array<[string, Reply | null, Array<Reply | null>, Want, number]> = [
    ['answer: paid', { result: { preimage: 'aa' } }, [], 'paid', 0],
    ['answer: an error', { error: { code: 'INSUFFICIENT_BALANCE', message: 'no sats' } }, [], 'failed', 0],
    ['no answer, then settled', NONE, [settled], 'paid', 1],
    ['no answer, settled with no state (it is optional)', NONE, [{ result: { settled_at: 1 } }], 'paid', 1],
    ['no answer, still on its way, then settled', NONE, [pending, pending, settled], 'paid', 3],
    ['no answer, still on its way, then failed', NONE, [pending, failed], 'failed', 2],
    ['no answer, on its way for too long', NONE, Array(20).fill(pending), 'unknown', 5],
    ['no answer, then failed', NONE, [failed], 'failed', 1],
    ['no answer, not found', NONE, [notFound], 'unknown', 1],
    ['no answer, no state', NONE, [{ result: {} }], 'unknown', 1],
    ['no answer, then silent', NONE, [NONE], 'unknown', 1],
    // The wallet gave up on its own node. That proves nothing, so it is the same as no answer.
    ['answer: timeout, then settled', { error: { code: 'INTERNAL', message: 'Timeout' } }, [pending, settled], 'paid', 2],
    ['answer: timed out, not found', { error: { code: 'OTHER', message: 'payment timed out' } }, [notFound], 'unknown', 1],
    ['answer: timeout, and it failed', { error: { code: 'PAYMENT_FAILED', message: 'failed by timeout' } }, [failed], 'failed', 1],
  ];
  const realPause = NWCService.lookupPauseMs;
  const realError = console.error; // the failed rows log their reason; it is expected here
  NWCService.lookupPauseMs = 0;
  console.error = () => {};
  try {
    const invoice = invoiceFor(50_000);
    const preimages: string[] = [];
    for (const [name, answer, lookups, want, asked] of cases) {
      for (const method of ['pay_invoice', 'pay_keysend'] as const) {
        const nwc = new NWCService();
        const sent: Array<{ method: string; params: Record<string, string> }> = [];
        const queue = lookups.slice();
        (nwc as any).sendNWCRequest = async (called: string, params: Record<string, string>, timeoutMs?: number) => {
          sent.push({ method: called, params });
          check((called === 'lookup_invoice') === (timeoutMs !== undefined), `${called}: only a lookup has the short limit`);
          const reply = called === 'lookup_invoice' ? queue.shift() : answer;
          if (!reply) throw new Error('No response from wallet');
          return reply;
        };
        const result = method === 'pay_invoice' ? await nwc.payInvoice(invoice) : await nwc.payKeysend('02' + 'a'.repeat(64), 50, []);
        const got: Want = result.unknown ? 'unknown' : result.error ? 'failed' : 'paid';
        equal(got, want, `${method}, ${name}`);
        check((want === 'paid') === !result.error, `${method}, ${name}: only a paid row has no error`);
        if (want === 'unknown') check(/may be paid/.test(result.error!), `${method}, ${name}: the message does not say "failed"`);
        equal(sent.filter((r) => r.method === method).length, 1, `${method}, ${name}: the app asks for the payment once`);
        const looked = sent.filter((r) => r.method === 'lookup_invoice');
        equal(looked.length, asked, `${method}, ${name}: lookups`);
        const key = method === 'pay_invoice' ? { invoice } : { payment_hash: createHash('sha256').update(Buffer.from(String(sent[0].params.preimage), 'hex')).digest('hex') };
        for (const r of looked) equal(JSON.stringify(r.params), JSON.stringify(key), `${method}, ${name}: the lookup names this payment`);
        if (method === 'pay_keysend') preimages.push(sent[0].params.preimage);
      }
    }
    check(preimages.every((p) => /^[0-9a-f]{64}$/.test(p)), 'each keysend has a 32-byte hex preimage');
    equal(new Set(preimages).size, cases.length, 'each keysend has its own preimage');
  } finally {
    console.error = realError;
    NWCService.lookupPauseMs = realPause;
  }
}

// --- A boost that has no result yet (lib/boost-runs.ts) -------------------------------
// The boost window forgets everything when it closes, and a reload forgets the page. The store
// remembers the boost, so that the next window shows it and offers no second send.
async function checkBoostRuns() {
  const KEY = 'boosts_without_result_v1';
  const fakeStorage = () => {
    const data: Record<string, string> = {};
    return {
      data,
      getItem: (key: string) => (key in data ? data[key] : null),
      setItem: (key: string, value: string) => { data[key] = value; },
      removeItem: (key: string) => { delete data[key]; },
    };
  };
  const song = boostTargetOf(trackBoost, '');
  const otherSong = boostTargetOf({ ...trackBoost, title: 'Other', itemGuid: 'other-item' }, '');
  const album = boostTargetOf({ ...trackBoost, title: 'Disco Swag - The Album', boostsAlbum: true }, '');
  const NEVER = 1e9; // the store does not give up in these cases: its timer would keep Node alive
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((run: () => void, ms?: number) => (ms === NEVER ? 0 : realSetTimeout(run, ms))) as typeof setTimeout;

  // Close and open again: the state is not in the window.
  {
    const storage = fakeStorage();
    const runs = createBoostRuns(storage, NEVER);
    let changes = 0;
    const stop = runs.subscribe(() => { changes++; });
    const run = runs.start(song, 100)!;
    check(run && !run.unanswered && run.sats === 100, 'a new boost runs');
    equal(runs.start(song, 50), null, 'no second boost of the same song while the first one runs');
    equal(runs.find(song)?.id, run.id, 'a window that opens again finds the boost that runs');
    equal(runs.find(song)?.sats, 100, 'it shows the amount that was sent, not the amount in the window');
    equal(runs.find(otherSong), null, 'another song shows no running boost');
    equal(runs.find(album), null, 'the album of the song shows no running boost, though it carries a song GUID');
    const second = runs.start(otherSong, 21)!;
    check(second, 'another song can be boosted while one boost runs');
    equal(runs.finish(second.id, false), true, 'the boost of the other song ends');
    equal(runs.find(song)?.id, run.id, 'and the first one still runs');
    equal(runs.finish(run.id, false), true, 'a boost with a result ends');
    equal(runs.find(song), null, 'then the window offers Send again');
    equal(storage.data[KEY], undefined, 'and nothing stays in the storage');
    equal(changes, 4, 'the open windows hear about each change');
    stop();
    runs.finish(runs.start(song, 1)!.id, false);
    equal(changes, 4, 'a closed window hears nothing');
  }

  // A reload (or another tab): the page that paid is gone, so nobody knows the result.
  {
    const storage = fakeStorage();
    const before = createBoostRuns(storage, NEVER);
    const run = before.start(song, 100)!;
    before.start(album, 500);
    check(!/great track|rev\.hodl/.test(storage.data[KEY]), 'the stored record holds no message and no sender');
    const after = createBoostRuns(storage, NEVER);
    check(after.find(song)?.unanswered === true && after.find(song)?.sats === 100, 'after a reload the boost is there, with no result');
    equal(after.start(song, 100), null, 'and a tap sends no second boost');
    equal(after.find(otherSong), null, 'another song is free after a reload');
    check(before.maySend(run.id), 'the first page, still open in another tab, sends its rows');
    after.forget(run.id);
    equal(after.find(song), null, 'the listener looked in the wallet: Send is back');
    check(!before.maySend(run.id), 'and the first page sends no more rows of it');
    check(after.find(album), 'and the other boost with no result stays');
    check(createBoostRuns(storage, NEVER).find(song) === null, 'also after one more reload');
    equal(before.finish(run.id, false), true, 'the first page, still open in another tab, ends its boost');
    check(after.find(album), 'and leaves the other record alone');
  }

  // A wallet that never answers.
  {
    const storage = fakeStorage();
    const runs = createBoostRuns(storage, 20);
    const run = runs.start(song, 100)!;
    await new Promise((resolve) => setTimeout(resolve, 60));
    check(runs.find(song)?.unanswered, 'a wallet that gives no answer: the boost has no result');
    equal(runs.start(song, 100), null, 'and it is still no second send');
    check(runs.maySend(run.id), 'nobody put it away, so its last rows still go out');
    equal(runs.finish(run.id, false), true, 'a late answer still ends it');
    const late = runs.start(song, 100)!;
    runs.forget(late.id);
    const again = runs.start(song, 100)!;
    equal(runs.finish(late.id, false), false, 'a late answer to a boost that the listener put away ends no other boost');
    check(!runs.maySend(late.id) && runs.maySend(again.id), 'the boost that was put away hands no more rows to the wallet, the new one does');
    equal(runs.find(song)?.id, again.id, 'the new boost still runs');
    runs.finish(again.id, false);
  }

  // All asked, but a row may be paid: the window keeps it until the listener looked.
  {
    const storage = fakeStorage();
    const runs = createBoostRuns(storage, NEVER);
    const run = runs.start(song, 100)!;
    equal(runs.finish(run.id, true), true, 'a boost with a row that may be paid');
    check(runs.find(song)?.unanswered, 'stays in the window');
    check(createBoostRuns(storage, NEVER).find(song)?.unanswered, 'and after a reload');
  }

  // Which boosts are the same one.
  {
    const runs = createBoostRuns(fakeStorage(), NEVER);
    const run = runs.start(song, 100)!;
    equal(runs.find(boostTargetOf({ title: ' sing for you ' }, ''))?.id, run.id, 'a window that knows no GUID finds the song by its title');
    equal(runs.find(boostTargetOf({ ...trackBoost, itemGuid: 'other-item' }, '')), null, 'two songs with one title and two GUIDs are two songs');
    equal(boostTargetOf(undefined, 'Support the creator').title, 'Support the creator', 'a boost with no metadata has its description');
    runs.finish(run.id, false);
  }

  // The storage can be blocked, old or broken.
  {
    const blocked = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const runs = createBoostRuns(blocked, NEVER);
    const run = runs.start(song, 100)!;
    equal(runs.find(song)?.id, run.id, 'with no storage, the page itself remembers');
    check(runs.maySend(run.id), 'and the rows go out');
    runs.finish(run.id, true);
    check(runs.find(song)?.unanswered, 'also a boost with no result');
    for (const broken of ['{', '{}', 'null', '[null, 1, "x", {}]', `[{"id":"a","album":false,"title":"Sing For You","sats":"1","at":${Date.now()}}]`]) {
      const storage = fakeStorage();
      storage.data[KEY] = broken;
      equal(createBoostRuns(storage, NEVER).find(song), null, `a broken record is no boost: ${broken}`);
    }
    const storage = fakeStorage();
    const at = (hours: number) => JSON.stringify([{ id: 'a', album: false, title: 'Sing For You', sats: 1, at: Date.now() - hours * 3600_000 }]);
    storage.data[KEY] = at(23);
    check(createBoostRuns(storage, NEVER).find(song), 'a record of yesterday still counts');
    storage.data[KEY] = at(25);
    equal(createBoostRuns(storage, NEVER).find(song), null, 'after a day it does not');
  }

  // Which row may be paid, and what a listener with no window open reads.
  const row = { name: 'Wavlake', address: 'wavlake@wavlake.com' };
  equal(boostProblemOf(row, { message: 'x', unknown: true }).mayBePaid, true, 'a row with an unknown result may be paid');
  equal(boostProblemOf(row, new Error('no route')).mayBePaid, false, 'a row that the wallet refused is not');
  const reject = async (error: unknown) => fromWebln(Promise.reject(error)).then(() => fail('it must reject'), (e) => boostProblemOf(row, e));
  equal(await fromWebln(Promise.resolve('paid')), 'paid', 'the answer of a WebLN wallet passes');
  equal(await fromWebln('paid' as unknown as Promise<string>), 'paid', 'also one that is no promise');
  for (const message of ['reply timeout: event ab12', 'publish timeout: ab12', 'Request timed out']) {
    const problem = await reject(new Error(message));
    check(problem.mayBePaid && /may be paid/.test(problem.reason), `a WebLN wallet that gave up ("${message}") may have paid`);
  }
  for (const error of [new Error('User rejected'), { message: 'no route' }, undefined]) {
    equal((await reject(error)).mayBePaid, false, `a WebLN wallet that refused: ${JSON.stringify(error)}`);
  }
  equal(boostTextFor('Sing For You', 'Sent.'), 'Boost for “Sing For You”: Sent.', 'a result with no window open names the song');
  check(boostTextFor('n'.repeat(5000), 'x').length < 100, 'and a long title is cut');
  globalThis.setTimeout = realSetTimeout;
}

// --- Auto boost (utils/payment-utils.ts) --------------------------------------------
async function checkAutoBoost() {
  const { isSeekToEnd, makeAutoBoostPayment } = await import('../utils/payment-utils');
  // A seek to the end of a song pays no auto boost. The jump back to 0 of Repeat is no such seek
  for (const [time, duration, want] of [[0, 245, false], [230, 245, false], [234.9, 245, false], [235, 245, true], [245, 245, true], [0, 8, false], [3.9, 8, false], [4, 8, true], [5, NaN, false], [5, Infinity, false], [0, 0, false]] as const) {
    equal(isSeekToEnd(time, duration), want, `a seek to ${time} s of ${duration} s is ${want ? 'a' : 'no'} skip to the end`);
  }
  // The two places that no unit test can reach; scripts/e2e-keyboard.mjs (lane held) and e2e-boost-runs.mjs (lane late) drive them
  const read = (path: string) => readFileSync(path, 'utf8');
  check(/addEventListener\('seeking', handleSeeking\)/.test(read('contexts/AudioContext.tsx')) && /if \(!skippedToEndRef\.current\) \{\s+toldSkipRef\.current = null;\s+triggerAutoBoost\(/.test(read('contexts/AudioContext.tsx')), 'the end of a song asks for the skip before it pays');
  check(/onKeyDown=\{\(e\) => \{ if \(e\.repeat && e\.key === 'Enter'\) e\.preventDefault\(\); \}\}\s+onClick=\{run \? putAway : handlePayment\}/.test(read('components/BitcoinConnect.tsx')), 'a held Enter does not press Send');
  const { LNURLService } = await import('../lib/lnurl-service');
  type Keysend = { destination: string; amount: number; customRecords: Record<string, string> };
  let sent: Keysend[] = [];
  let invoices: string[] = []; // the invoices that the wallet pays
  let asked: Array<{ address: string; msats: number; comment?: string }> = []; // the invoices that the app asks a payee for
  let refuses: (what: string) => string | undefined = () => undefined;
  const pay = async (what: string) => {
    const reason = refuses(what);
    if (reason) throw new Error(reason);
    return { preimage: '00' };
  };
  (globalThis as any).window = {
    webln: {
      enabled: true,
      enable: async () => {},
      keysend: (args: Keysend) => { sent.push(args); return pay(args.destination); },
      sendPayment: (invoice: string) => { invoices.push(invoice); return pay(invoice); },
    },
  };
  const realInvoice = LNURLService.getPaymentInvoice;
  LNURLService.getPaymentInvoice = async (address, msats, comment) => {
    asked.push({ address, msats, comment });
    return `invoice of ${address} for ${msats}`;
  };
  const realError = console.error; // each refused row logs its reason; it is expected here
  console.error = () => {};
  const boost = async (recipients: PaymentRecipient[], amount = 25) => {
    sent = []; invoices = []; asked = [];
    const answer = await makeAutoBoostPayment({
      amount,
      description: 'Auto boost for Sing For You by The Doerfels',
      recipients,
      boostMetadata: { ...trackBoost, senderName: 'Auto Boost', message: undefined, timestamp: 214 },
    });
    await new Promise((resolve) => setTimeout(resolve, 20)); // nobody waits for the site fee
    return answer;
  };
  const artistsAsked = () => asked.filter((a) => a.address !== SITE_FEE.address).map((a) => `${a.address} ${a.msats}`).join();
  const feesPaid = () => invoices.filter((invoice) => invoice === `invoice of ${SITE_FEE.address} for ${SITE_FEE.sats * 1000}`).length;

  try {
    const result = await boost([
      { address: '02' + 'a'.repeat(64), split: 90, name: 'The Doerfels', type: 'node', customKey: '16180339', customValue: 'track-id' },
      { address: '03' + 'b'.repeat(64), split: 10, name: 'Sovereign Feeds', type: 'node' },
    ]);
    check(result.success, 'auto boost payment succeeds with the fake wallet');
    equal(sent.length, 2, 'one keysend per split');
    for (const payment of sent) {
      const text = payment.customRecords[TLV_BOOSTAGRAM];
      check(!/^[0-9a-f]+$/.test(text), 'auto boost 7629169 is text, not hex (the wallet hex-encodes it)');
      // What arrives at the receiver after the wallet encodes it:
      const received = JSON.parse(hexToText(walletEncode(text)));
      equal(received.action, 'auto', 'auto boost action is "auto", as BoostBox gets');
      equal(received.podcast, 'Disco Swag - The Album', 'auto boost podcast is the feed title');
      equal(received.guid, trackBoost.podcastFeedGuid, 'auto boost sends the feed GUID');
      equal(received.episode_guid, trackBoost.itemGuid, 'auto boost sends the item GUID');
      equal(received.feed, trackBoost.feedUrl, 'auto boost sends the feed');
      equal(received.album, 'Disco Swag - The Album', 'auto boost sends the album');
      equal(received.sender_name, 'Auto Boost', 'auto boost sender');
      equal(received.value_msat, payment.amount * 1000, 'auto boost value_msat is this split');
      equal(received.value_msat_total, 25_000, 'auto boost value_msat_total is the boost');
      equal(hexToText(walletEncode(payment.customRecords[TLV_TIP_NOTE])), 'Auto boost: Sing For You by The Doerfels', 'auto boost 7629171 is text');
    }
    equal(sent.map((p) => p.amount).join(','), '22,2', 'splits follow the split values (90/100 and 10/100 of 25)');
    equal(`${asked.length} ${invoices.length} ${feesPaid()}`, '1 1 1', 'then the site fee, once, to its address');
    equal(asked[0].comment, 'Site fee of itdv.podtards.com', 'its comment says what it is, with no name and no message of the listener');
    const own = [TLV_BOOSTAGRAM, TLV_TIP_NOTE].map(String);
    equal(Object.keys(sent[0].customRecords).sort().join(), own.concat('16180339').sort().join(), 'the recipient with a pair gets its record');
    equal(sent[0].customRecords[16180339], 'track-id', 'as text: the wallet encodes it');
    equal(Object.keys(sent[1].customRecords).sort().join(), own.sort().join(), 'the other recipient does not');

    // The new Wavlake format: addresses only.
    const artist = { address: 'artist@wavlake.example', split: 90, name: 'Artist', type: 'lnaddress' };
    const wavlake = { address: 'wavlake@wavlake.example', split: 10, name: 'Wavlake', fee: true, type: 'lnaddress' };
    const all = await boost([artist, wavlake]);
    check(all.success && all.problem === undefined, 'an auto boost pays addresses, with no problem to tell');
    equal(sent.length, 0, 'and sends no keysend');
    equal(artistsAsked(), 'artist@wavlake.example 22000,wavlake@wavlake.example 2000', 'each address gets its share of the 25 sats');
    equal(invoices.join(), `invoice of artist@wavlake.example for 22000,invoice of wavlake@wavlake.example for 2000,invoice of ${SITE_FEE.address} for 2000`, 'the wallet pays those invoices, once each, and the site fee last');
    equal(asked[0].comment, 'Auto boost for Sing For You by The Doerfels from Auto Boost', 'with the comment that the album page sends');

    // Both types, and a row whose share is less than 1 sat
    await boost([{ address: '02' + 'a'.repeat(64), split: 60, type: 'node' }, { ...artist, split: 39 }, { ...wavlake, split: 1 }]);
    equal(sent.map((p) => p.amount).join(), '15', 'both types: the node rows');
    equal(artistsAsked(), 'artist@wavlake.example 9000', 'both types: the address rows, and no payment of 0 sats');

    // Nobody to pay: the site fee does not go out alone
    const many = Array.from({ length: 60 }, () => ({ ...artist, split: 5 }));
    for (const [rows, what] of [[[], 'its feed names nobody to pay'], [[{ ...artist, split: 0 }], 'its feed names nobody to pay'], [many, '25 sats are less than 1 sat for each of its 60 payees']] as Array<[PaymentRecipient[], string]>) {
      const none = await boost(rows);
      check(!none.success && none.nobodyToPay, `${what}: the app knows it`);
      equal(none.error, what, 'and the listener reads why');
      equal(sent.length + asked.length + invoices.length, 0, `${what}: nothing is sent, not even the site fee`);
    }

    // The artist was not paid: no site fee
    refuses = () => 'no route';
    const unpaid = await boost([artist]);
    equal(`${unpaid.success} ${unpaid.error}`, 'false No payment of this boost was confirmed. Artist: no route.', 'the artist was not paid: no success');
    equal(`${sent.length + invoices.length} ${feesPaid()}`, '1 0', 'no site fee, and no second try');
    refuses = () => 'reply timeout: event e2e';
    const silent = await boost([artist]);
    check(/^No payment of this boost was confirmed\. .*may be paid/.test(silent.error!) && !/not paid|failed/i.test(silent.error!), `a wallet that gave up may have paid: ${silent.error}`);
    equal(`${sent.length + invoices.length} ${feesPaid()}`, '1 0', 'no site fee, and no second try');
    refuses = (what) => (what.includes('wavlake@') ? 'no route' : undefined);
    const part = await boost([artist, wavlake]);
    equal(`${part.success} ${part.problem}`, 'true Boost sent, but 1 of 2 payments had a problem. Wavlake: no route.', 'one payee of two was paid: a boost, and the listener hears about the other');
    equal(feesPaid(), 1, 'and the site fee goes out');

    // The site fee is no part of the boost: its failure is not told, and nobody waits for it
    const realWarn = console.warn;
    console.warn = () => {};
    try {
      for (const reason of ['no route', 'reply timeout: event e2e']) {
        refuses = (invoice) => (invoice.includes(SITE_FEE.address) ? reason : undefined);
        const boosted = await boost([artist]);
        equal(`${boosted.success} ${boosted.problem} ${boosted.error} ${feesPaid()}`, 'true undefined undefined 1', `the site fee fails (${reason}): the boost is a success, with no word of a problem`);
      }
      refuses = () => undefined;
      const answers = LNURLService.getPaymentInvoice;
      LNURLService.getPaymentInvoice = async (address, msats, comment) => (address === SITE_FEE.address ? new Promise<string>(() => {}) : answers(address, msats, comment));
      const timeUp = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2000));
      equal((await Promise.race([boost([artist]), timeUp]))?.success, true, 'the server of the site fee does not answer: the boost does not wait for it');
      LNURLService.getPaymentInvoice = async (address, msats, comment) => { if (address === SITE_FEE.address) throw new Error('not found'); return answers(address, msats, comment); };
      equal((await boost([artist])).success, true, 'or it has no such address: a success too');
    } finally {
      console.warn = realWarn;
    }
  } finally {
    console.error = realError;
    LNURLService.getPaymentInvoice = realInvoice;
    delete (globalThis as any).window;
  }
}

// --- Nostr note text ----------------------------------------------------------------
equal(noteTitle('"Nate\'s got it"'), "Nate's got it", 'a title inside quotes loses them');
equal(noteTitle('“Curly”'), 'Curly', 'curly wrapping quotes too');
equal(noteTitle('The Doerfels - "Thank You Value-Verse!"'), 'The Doerfels - “Thank You Value-Verse!”', 'inner quotes become curly');
equal(noteTitle('"A" and "B"'), '“A” and “B”', 'two quoted parts are not one wrapping pair');
equal(noteTitle('Sing For You'), 'Sing For You', 'plain title unchanged');
equal(noteTitle("That's An Iso, 'Unbelievable!'"), "That's An Iso, 'Unbelievable!'", 'single quotes unchanged');

// The shared format (pc20-boost-notes.md on PC20-Nostr main). "vector N" is that
// document's test vector N, with ITDV's names where its own are a podcast's.
equal(boostSentence({ who: 'rev.hodl', sats: 121, what: 'Sing For You', artist: 'The Doerfels', where: 'ITDV music playlist', app: 'BoostMeBitch' }),
  'rev.hodl boosted 121 sats to Sing For You by The Doerfels from ITDV music playlist via BoostMeBitch', 'the format document\'s own example');
equal(boostSentence({ who: 'ChadF', sats: 100, what: 'Disco Swag - The Album', artist: 'The Doerfels', where: 'Disco Swag - The Album', app: 'Fountain' }),
  'ChadF boosted 100 sats to Disco Swag - The Album by The Doerfels via Fountain', 'vector 16: an album boost says by, and no from');
equal(boostSentence({ sats: 100, what: 'Episode 146', where: 'Homegrown Hits', app: 'Fountain' }),
  'Boosted 100 sats to Episode 146 from Homegrown Hits via Fountain', 'vector 2: no sender name');
equal(boostSentence({ who: 'ChadF', sats: 100, what: 'Kurtis', artist: 'kurtis', where: 'Night Drive', app: 'Fountain' }),
  'ChadF boosted 100 sats to Kurtis from Night Drive via Fountain', 'vector 6: no by when the artist repeats the title');
equal(boostSentence({ who: 'ChadF', sats: 3333, what: 'T', app: 'Fountain' }), 'ChadF boosted 3333 sats to T via Fountain', 'vector 8: digits only');
equal(boostSentence({ who: 'ChadF', sats: 100, what: 'Episode\n146', where: 'Homegrown  Hits ', app: 'Fountain' }),
  'ChadF boosted 100 sats to Episode 146 from Homegrown Hits via Fountain', 'vector 10: names are one line');
equal(boostSentence({ who: 'boostmebitch.com user', sats: 100, what: 'Episode 146', where: 'Homegrown Hits', app: 'BoostMeBitch' }),
  'boostmebitch.com user boosted 100 sats to Episode 146 from Homegrown Hits via BoostMeBitch', 'vector 17: a default sender name prints as it is');
equal(boostSentence({ who: 'ChadF', sats: 100, what: 'Episode 146', where: 'Homegrown Hits' }),
  'ChadF boosted 100 sats to Episode 146 from Homegrown Hits', 'vector 18: no app, no via');
equal(boostSentence({ who: 'Anonymous', sats: 50, what: 'If I Promise(Demo)', artist: 'Unknown Artist', where: 'Shuffle All', app: 'ITDV App' }),
  'Anonymous boosted 50 sats to If I Promise(Demo) via ITDV App', 'placeholders are not names: no "by Unknown Artist", no "from Shuffle All"');
equal(boostSentence({ who: 'x'.repeat(300), sats: 1, what: 'T' }), `${'x'.repeat(120)} boosted 1 sats to T`, 'rule 8: a name is cut to 120');

const secretKey = generateSecretKey();
const service = new BoostToNostrService([], secretKey);
const signFor = (track: TrackMetadata, comment?: string, amount = 500) => service.signBoost({ amount, track, comment }).event;
const noteFor = (track: TrackMetadata, comment?: string, amount = 500) => signFor(track, comment, amount).content;

const trackNote = signFor({ title: '"Nate\'s got it"', artist: 'The Doerfels', album: 'Jam with Nate', senderName: 'rev.hodl', appName: 'ITDV App', guid: 'item-guid', feedGuid: 'feed-guid' }, 'great fiddle', 121);
equal(
  trackNote.content,
  '⚡ Boost ⚡\n\ngreat fiddle\n\nrev.hodl boosted 121 sats to "Nate\'s got it" by The Doerfels from Jam with Nate via ITDV App\n\nhttps://itdv.podtards.com/album/jam-with-nate#nates-got-it',
  'track boost note: header, message, sentence, link'
);
equal(JSON.stringify(trackNote.tags.filter((t) => t[0] === 'amount')), '[["amount","121000"]]', 'amount tag: the chosen amount in millisats');
check(trackNote.tags.some((t) => t[0] === 't' && t[1] === 'boostagram'), 't tag: boostagram');
check(!trackNote.tags.some((t) => t[0] === 'sender'), 'no sender tag: ITDV does not know the listener\'s key');
equal(trackNote.tags.filter((t) => t[0] === 'i').map((t) => t[1]).join(' '), 'podcast:item:guid:item-guid podcast:guid:feed-guid', 'one identifier in each i tag');
equal(
  noteFor({ title: 'Disco Swag - The Album', artist: 'The Doerfels', album: 'Disco Swag - The Album', senderName: 'Super Fan' }, undefined, 50),
  '⚡ Boost ⚡\n\nSuper Fan boosted 50 sats to Disco Swag - The Album by The Doerfels via ITDV App\n\nhttps://itdv.podtards.com/album/disco-swag-the-album',
  'album boost note: no message block, by, no from, "via ITDV App" by default'
);

// /boosts reads back what the note writes.
const read = parseBoostNote(trackNote.content)!;
equal(JSON.stringify(read), JSON.stringify({ sats: 121, links: ['https://itdv.podtards.com/album/jam-with-nate#nates-got-it'], who: 'rev.hodl', app: 'ITDV App', what: '"Nate\'s got it"', artist: 'The Doerfels', where: 'Jam with Nate', message: 'great fiddle' }), 'parseBoostNote reads every part back');
const porkchops = parseBoostNote(noteFor({ title: 'Porkchops Fried by HeyCitizen', artist: 'HeyCitizen', album: 'Some Album', senderName: 'ChadF' }))!;
equal(`${porkchops.what} | ${porkchops.artist} | ${porkchops.where}`, 'Porkchops Fried by HeyCitizen | HeyCitizen | Some Album', 'a title with " by " in it (a real ITDV track)');
const tricky = parseBoostNote(noteFor({ title: 'Letters from Home', artist: 'A', album: 'Music From The Doerfel-Verse', senderName: 'ChadF' }, 'line one\n\nI boosted 5 sats to my mom'))!;
equal(`${tricky.what} | ${tricky.where} | ${tricky.message}`, 'Letters from Home | Music From The Doerfel-Verse | line one\n\nI boosted 5 sats to my mom', 'a title with " from ", and a message with a blank line and a sentence-like line');
const noName = parseBoostNote(noteFor({ title: 'T' }, undefined, 7))!;
equal(`${noName.who} | ${noName.sats} | ${noName.what} | ${noName.app}`, 'undefined | 7 | T | ITDV App', 'no sender: "Boosted 7 sats"');
equal(parseBoostNote('⚡ 500 sats • "Nate\'s got it" by The Doerfels\nFrom: Jam with Nate\n\nSent by: ChadF'), null, 'an old note is left to the old reader');

// --- What leaves the app, and where from (lib/outbound-guard.ts) ------------------------
// On 2026-12-18 local test boosts put 28 fake notes on public relays: without
// NEXT_PUBLIC_SITE_NOSTR_NPUB the browser signed with a key of its own and published itself.
function checkOutboundGuard() {
  equal(isLiveSite({ VERCEL_ENV: 'production' }), true, 'the production deployment is the live site');
  for (const VERCEL_ENV of ['preview', 'development', 'Production', '', undefined]) {
    equal(isLiveSite({ VERCEL_ENV, NODE_ENV: 'production', VERCEL: '1' }), false, `VERCEL_ENV ${JSON.stringify(VERCEL_ENV)} is not the live site, also for a production build`);
  }
  equal(testRelaysOf({}).length, 0, 'a test that names no relay has none');
  equal(testRelaysOf({ NOSTR_TEST_RELAYS: ' ws://localhost:7777, wss://relay.damus.io ,,ws://127.0.0.1:7778/,ws://[::1]:7779' }).join(), 'ws://localhost:7777,ws://127.0.0.1:7778/,ws://[::1]:7779', 'the named relays: of this machine only');
  for (const relay of ['wss://relay.damus.io', 'ws://relay.example', 'ws://192.168.0.2:7777', 'ws://localhost.relay.example', 'ws://localhost:80@relay.example', 'ws://127.0.0.1@relay.example', 'ws://localhost:7777/@relay.example', 'http://localhost:7777', 'localhost:7777']) {
    equal(testRelaysOf({ NOSTR_TEST_RELAYS: relay }).length, 0, `a test note never goes to ${relay}`);
  }

  // The build log says whether the deployment posts: the only sign when VERCEL_ENV is missing on the live site
  for (const [VERCEL_ENV, line] of [['production', 'the live site'], ['preview', 'off, VERCEL_ENV is preview'], ['', 'off, VERCEL_ENV is missing']]) {
    const log = execFileSync(process.execPath, ['-e', "require('./next.config.js')"], { cwd: join(__dirname, '..'), env: { ...process.env, VERCEL_ENV }, encoding: 'utf8' });
    equal(log.split('\n').filter((l) => /^Boost notes/.test(l)).join(), `Boost notes: ${line}`, `the build log for VERCEL_ENV "${VERCEL_ENV}"`);
  }

  equal(boostBoxBaseOf({ VERCEL_ENV: 'production' }), 'https://tardbox.com', 'the live site stores on tardbox');
  equal(boostBoxBaseOf({ VERCEL_ENV: 'production', BOOSTBOX_URL: 'https://box.example/' }), 'https://box.example', 'or on the BoostBox that it names');
  for (const BOOSTBOX_URL of [undefined, '', 'https://tardbox.com', 'https://box.example', 'http://localhost.evil.example', 'http://localhost:80@evil.example', 'ftp://localhost']) {
    equal(boostBoxBaseOf({ BOOSTBOX_URL }), null, `a test stores nothing on ${BOOSTBOX_URL}`);
  }
  for (const BOOSTBOX_URL of ['http://localhost:8080', 'http://127.0.0.1:8080/', 'http://[::1]:8080']) {
    equal(boostBoxBaseOf({ BOOSTBOX_URL }), BOOSTBOX_URL.replace(/\/$/, ''), `a test can store on ${BOOSTBOX_URL}`);
  }

  // No other way out. A new file here needs the guard, or a reason why a test can send it.
  const senders: string[] = [];
  const walk = (dir: string) => {
    readdirSync(join(__dirname, '..', dir), { withFileTypes: true }).forEach((entry) => {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return walk(file);
      if (!/\.(ts|tsx|js|jsx)$/.test(entry.name)) return;
      const found = readFileSync(join(__dirname, '..', file), 'utf8').match(/\bpublishToRelays\(|\.publish\(|\[['"]EVENT['"]/g);
      if (found) senders.push(`${file}: ${Array.from(new Set(found)).sort().join(' ')}`);
    });
  };
  ['app', 'components', 'contexts', 'hooks', 'lib', 'utils'].forEach(walk);
  equal(senders.sort().join('\n'), [
    'app/api/nostr/publish/route.ts: publishToRelays(', // asks the guard
    'lib/nwc-service.ts: .publish(', // a request to the relay of the listener's own wallet
    "lib/relay-publish.ts: ['EVENT' publishToRelays(", // what the route calls
  ].join('\n'), 'only these files send an event to a relay');
}

// Every link in a note: an address in the text or in any tag.
const linksIn = (event: { content: string; tags: string[][] }) =>
  [event.content].concat(...event.tags).join('\n').match(/\w+:\/\/\S+|nostr:\S+|\b[\w-]+\.(com|net|org|io|fm|app|social)\b\S*/gi) || [];

// --- /api/nostr/publish, end to end with fake relays ---------------------------------
async function checkPublishRoute() {
  const published: Event[] = [];
  const reached: string[] = [];
  class FakeRelay {
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    readyState = 0;
    constructor(public url: string) {
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.({});
      }, 0);
    }
    send(data: string) {
      const [type, event] = JSON.parse(data);
      if (type !== 'EVENT') return;
      published.push(event);
      reached.push(this.url);
      setTimeout(() => this.onmessage?.({ data: JSON.stringify(['OK', event.id, true, '']) }), 0);
    }
    close() {
      this.readyState = 3;
    }
  }
  const realWebSocket = (globalThis as any).WebSocket;
  (globalThis as any).WebSocket = FakeRelay;
  process.env.SITE_NOSTR_NSEC = nip19.nsecEncode(secretKey);
  process.env.VERCEL_ENV = 'production';

  const { POST } = await import('../app/api/nostr/publish/route');
  const { NextRequest } = await import('next/server');
  const post = async (body: unknown, ip: string) => {
    const response = await POST(new NextRequest('http://localhost/api/nostr/publish', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify(body),
    }));
    return { status: response.status, data: await response.json() };
  };

  const ok = await post({
    amount: 500,
    comment: 'great track',
    track: { title: '"Nate\'s got it"', artist: 'The Doerfels', album: 'Jam with Nate', senderName: 'ChadF', feedGuid: 'feed-guid', guid: 'item-guid' },
  }, '192.0.2.1');
  equal(ok.status, 200, 'publish route answers 200');
  const event: Event = ok.data.event;
  check(verifyEvent(event), 'the note is validly signed');
  equal(event.pubkey, getPublicKey(secretKey), 'signed by the site key');
  equal(
    event.content,
    '⚡ Boost ⚡\n\ngreat track\n\nChadF boosted 500 sats to "Nate\'s got it" by The Doerfels from Jam with Nate via ITDV App\n\nhttps://itdv.podtards.com/album/jam-with-nate#nates-got-it',
    'the route keeps the sender'
  );
  equal(JSON.stringify(event.tags.filter((t) => t[0] === 'amount')), '[["amount","500000"]]', 'the route\'s note has the amount tag');

  const otherApp = await post({ amount: 5, track: { title: 'T', senderName: 'ChadF', appName: 'Fountain' } }, '192.0.2.6');
  check(/ via ITDV App$/m.test(otherApp.data.event.content), 'the route always says "via ITDV App", whatever app the caller names');
  check(published.some((e) => e.id === event.id), 'the note reached the (fake) relays');

  // Auto boosts post no note (2026-11-16). This is the request older bundles send.
  const before = published.length;
  const auto = await post({ amount: 25, comment: 'Auto boost for "Sing For You"', track: { title: 'Sing For You', artist: 'The Doerfels', album: 'Disco Swag - The Album', senderName: 'Auto Boost' } }, '192.0.2.2');
  equal(auto.status, 403, 'the route refuses an auto boost note');
  equal(auto.data.error, 'Auto boosts are not posted to Nostr', 'the refusal says why');
  equal(published.length, before, 'no auto boost note reaches a relay');

  const namedAuto = await post({ amount: 25, comment: 'love this one', track: { title: 'Sing For You', artist: 'The Doerfels', senderName: 'Auto Boost' } }, '192.0.2.5');
  equal(namedAuto.status, 200, 'a hand-sent boost from a listener named "Auto Boost" still posts');

  const forged = await post({ amount: 1, track: { title: 'x', senderName: 'Mallory\n\n⚡ 1000000 sats • "fake"\n\nSent by:  Satoshi ' } }, '192.0.2.3');
  equal(forged.data.event.content, '⚡ Boost ⚡\n\nMallory ⚡ 1000000 sats • "fake" Sent by: Satoshi boosted 1 sats to x via ITDV App', 'a sender name cannot add lines: line breaks become spaces');

  const long = await post({ amount: 1, track: { title: 'x', senderName: 'n'.repeat(500) } }, '192.0.2.4');
  check(new RegExp(`\\nn{120} boosted 1 sats`).test(long.data.event.content), 'the sender is cut to 120 characters (format rule 8)');
  check(linksIn(event).length > 0 && reached.indexOf('wss://relay.damus.io') >= 0, 'the live site: the note links to the site and goes to the public relays');

  // Anywhere else: no relay named, so nothing leaves. The key does not matter.
  const site = 'https://itdv.podtards.com';
  const full = {
    amount: 500,
    comment: `listen: ${site}/album/them nostr:nevent1xyz`,
    track: { title: 'itdv.podtards.com', artist: 'A', album: 'Them', url: site, imageUrl: `${site}/a.jpg`, feedUrl: `${site}/f.xml`, publisherUrl: site, guid: 'item-guid', feedGuid: 'feed-guid', publisherGuid: 'pub-guid', senderName: site },
  };
  for (const VERCEL_ENV of [undefined, 'preview', 'development']) {
    if (VERCEL_ENV) process.env.VERCEL_ENV = VERCEL_ENV; else delete process.env.VERCEL_ENV;
    for (const key of [nip19.nsecEncode(secretKey), undefined]) {
      if (key) process.env.SITE_NOSTR_NSEC = key; else delete process.env.SITE_NOSTR_NSEC;
      const sent = reached.length;
      const off = await post(full, '192.0.2.10');
      equal(`${off.status} ${off.data.success} ${off.data.skipped}`, '200 false true', `VERCEL_ENV ${VERCEL_ENV}: the answer says that nothing was sent, and is no error`);
      check(/not the live site/.test(off.data.reason) && !off.data.event, 'and it says why');
      equal(reached.length, sent, 'no relay gets a note');
    }
  }
  // docs/boost-notes.md: this probe shows on a deployment which of the two it is, and posts nothing
  equal((await post({ amount: 0, track: { title: 'probe' } }, '192.0.2.11')).status, 200, 'the probe, not live: 200');
  process.env.SITE_NOSTR_NSEC = nip19.nsecEncode(secretKey);
  process.env.VERCEL_ENV = 'production';
  equal((await post({ amount: 0, track: { title: 'probe' } }, '192.0.2.11')).status, 400, 'the probe, live: 400');
  delete process.env.VERCEL_ENV;

  // A test names its relay: that one only, and a note that nobody can take for a boost
  process.env.NOSTR_TEST_RELAYS = 'ws://localhost:7777';
  reached.length = 0;
  const test = await post(full, '192.0.2.12');
  equal(test.status, 200, 'a test note is sent');
  equal(reached.join(), 'ws://localhost:7777', 'to the named relay only');
  const note: Event = test.data.event;
  check(verifyEvent(note) && published[published.length - 1].id === note.id, 'the relay gets the signed note of the answer');
  equal(note.kind, 1, 'a test note is a kind 1');
  equal(note.content.split('\n')[0], 'TEST NOTE, not a real boost', 'its first line says what it is');
  equal(JSON.stringify(note.tags), '[["L","com.podtards"],["l","test","com.podtards"],["t","test"]]', 'its tags are the NIP-32 label and the topic: no amount, no podcast, no song, no image');
  equal(linksIn(note).join(), '', 'it links to nothing, whatever the boost carried');
  equal(note.content, testNoteOf(APP_NAME).content, 'and holds no word of the boost');
  check(!/⚡|sats/.test(note.content) && parseBoostNote(note.content) === null, 'no reader takes it for a boost');
  // The scan above finds the links that it must find
  equal(linksIn({ content: 'a https://itdv.podtards.com/x b', tags: [['i', 'podcast:guid:1', 'http://x.example'], ['r', 'itdv.podtards.com'], ['client', 'nostr:nevent1']] }).length, 4, 'the link scan sees text and tags');
  delete process.env.NOSTR_TEST_RELAYS;

  (globalThis as any).WebSocket = realWebSocket;
}

async function checkBoostBox() {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { buildBoostBoxRecord, readBoostBoxAnswer, BOOSTBOX_LIMITS } = await import('../lib/boostbox-guard');
  const { postToBoostBox } = await import('../lib/boostbox-service');
  const { POST } = await import('../app/api/boostbox/route');
  const { NextRequest } = await import('next/server');
  const { USER_AGENT } = await import('../lib/user-agent');
  const realFetch = globalThis.fetch;

  // What postToBoostBox sends for one boost (one record: split 1.0, value = total).
  const body = (over: Record<string, unknown> = {}) => ({
    action: 'boost', split: 1, value_msat: 500_000, value_msat_total: 500_000, message: 'great track',
    sender_name: 'ChadF', feed_guid: 'feed-guid', feed_title: 'Jam with Nate', item_guid: 'item-guid',
    item_title: 'Nate\'s got it', publisher_guid: 'pub-guid', ...over,
  });

  // The record builder: no stricter than tardbox's own schema.
  const now = new Date('2026-12-05T12:00:00Z');
  const r = buildBoostBoxRecord(body({ app_name: 'Fountain', timestamp: '1999-01-01T00:00:00Z', id: 'x', extra: 1 }), now);
  check(r.ok, 'a boost record passes');
  if (r.ok) {
    equal(r.record.app_name, APP_NAME, 'BoostBox app_name is always APP_NAME, whatever the caller names');
    equal(r.record.timestamp, now.toISOString(), 'BoostBox timestamp is the server\'s');
    check(!('id' in r.record) && !('extra' in r.record), 'unknown fields are dropped');
  }
  check(buildBoostBoxRecord(body({ action: 'auto' })).ok, 'an auto boost is a record');
  for (const action of ['stream', 'BOOST', '', undefined, 1]) {
    check(!buildBoostBoxRecord(body({ action })).ok, `action ${JSON.stringify(action)} is refused`);
  }
  for (const over of [{ value_msat: 0 }, { value_msat: 1000.5 }, { value_msat: '500000' }, { value_msat_total: undefined }, { split: -1 }, { split: '1' }]) {
    check(!buildBoostBoxRecord(body(over)).ok, `refused: ${JSON.stringify(over)}`);
  }
  check(buildBoostBoxRecord(body({ split: 9900, value_msat: 2_000, value_msat_total: 1_000 })).ok, 'no upper bound on the split, no value <= total rule');
  check(buildBoostBoxRecord(body({ value_msat: 2_100_000_000_000_000, value_msat_total: 2_100_000_000_000_000 })).ok, 'no amount cap');
  const long = buildBoostBoxRecord(body({ item_title: 't'.repeat(400), sender_name: 'n'.repeat(250), feed_guid: 'g'.repeat(257), feed_title: 5, message: 'a\nb\tc\u0007' }));
  check(long.ok, 'over-long fields do not refuse the record');
  if (long.ok) {
    equal(long.record.item_title, 't'.repeat(BOOSTBOX_LIMITS.maxText), 'an over-long title is cut');
    equal(long.record.sender_name, 'n'.repeat(BOOSTBOX_LIMITS.maxName), 'an over-long name is cut');
    check(!('feed_guid' in long.record), 'an over-long GUID is left out');
    check(!('feed_title' in long.record), 'a value that is not a string is left out');
    equal(long.record.message, 'a\nbc', 'control characters go, a line break stays');
  }
  equal(readBoostBoxAnswer({ id: 'x', url: 'javascript:alert(1)', desc: 'd' }), null, 'only an http(s) record url is passed on');

  // The route, with tardbox replaced by a stub.
  const sent: { url: string; init: RequestInit }[] = [];
  let tardboxStatus = 201;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), init: init ?? {} });
    const id = '01M91Y87GJE3P8DZE2XM653T98';
    const answer = tardboxStatus === 201 ? { id, url: `https://tardbox.example/boost/${id}`, desc: `rss::payment::boost https://tardbox.example/boost/${id}` } : { error: 'no' };
    return new Response(JSON.stringify(answer), { status: tardboxStatus, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  process.env.BOOSTBOX_API_KEY = 'test-key-not-real';
  process.env.BOOSTBOX_URL = 'https://tardbox.example/';
  process.env.VERCEL_ENV = 'production';
  let ipN = 0;
  const post = async (b: unknown, headers: Record<string, string> = {}) => {
    const res = await POST(new NextRequest('http://localhost:3000/api/boostbox', {
      method: 'POST',
      headers: { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-real-ip': `198.51.100.${++ipN}`, ...headers },
      body: typeof b === 'string' ? b : JSON.stringify(b),
    }));
    return { status: res.status, data: await res.json() };
  };

  const ok = await post(body({ action: 'auto' }));
  equal(ok.status, 201, 'the route stores a record');
  check(/^https:\/\/tardbox\.example\/boost\//.test(ok.data.url), 'the route passes tardbox\'s url on');
  equal(sent.length, 1, 'one call to tardbox');
  equal(sent[0].url, 'https://tardbox.example/boost', 'the route posts to BOOSTBOX_URL/boost');
  const h = new Headers(sent[0].init.headers);
  equal(h.get('x-api-key'), 'test-key-not-real', 'the route sends the server key');
  equal(h.get('user-agent'), USER_AGENT, 'the route sends the app\'s User-Agent');
  equal(sent[0].init.redirect, 'error', 'the route follows no redirect, so the key goes to BOOSTBOX_URL only');
  const stored = JSON.parse(String(sent[0].init.body));
  equal(stored.action, 'auto', 'an auto boost is stored as "auto"');
  equal(stored.app_name, APP_NAME, 'the stored app_name is APP_NAME');

  const before = sent.length;
  equal((await post(body(), { origin: 'https://evil.example' })).status, 403, 'another origin is refused');
  equal((await post('not json')).status, 400, 'bad JSON is refused');
  equal((await post(body({ action: 'zap' }))).status, 400, 'a bad action is refused');
  equal((await post(body({ message: 'x'.repeat(BOOSTBOX_LIMITS.maxBodyBytes) }))).status, 413, 'a large body is refused');
  const chunked = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"a":"' + 'x'.repeat(BOOSTBOX_LIMITS.maxBodyBytes) + '"}')); c.close(); } });
  const noLength = await POST(new NextRequest('http://localhost:3000/api/boostbox', {
    method: 'POST', headers: { host: 'localhost:3000', origin: 'http://localhost:3000', 'x-real-ip': '198.51.100.250' }, body: chunked, duplex: 'half',
  } as any));
  equal(noLength.status, 413, 'a large body with no Content-Length is refused while it streams');
  equal(sent.length, before, 'nothing refused reaches tardbox');

  tardboxStatus = 401;
  equal((await post(body())).status, 502, 'a refused key is a 502');
  tardboxStatus = 201;

  const ip = { 'x-real-ip': '203.0.113.9' };
  let limited = 0;
  for (let i = 0; i < 61; i++) if ((await post(body(), ip)).status === 429) limited++;
  equal(limited, 1, 'each address gets 60 records a minute');

  delete process.env.BOOSTBOX_API_KEY;
  const n = sent.length;
  equal((await post(body())).status, 503, 'without the server key the route answers 503');
  equal(sent.length, n, 'and calls nobody');

  // Not the live site: no record leaves, unless the test names a BoostBox on this machine
  delete process.env.VERCEL_ENV;
  process.env.BOOSTBOX_API_KEY = 'test-key-not-real';
  const skipped = await post(body());
  equal(`${skipped.status} ${skipped.data.skipped}`, '200 true', 'not the live site: the answer says that nothing was stored, and is no error');
  equal(sent.length, n, 'and nobody is called');
  process.env.BOOSTBOX_URL = 'http://localhost:8080';
  equal((await post(body())).status, 201, 'a BoostBox on this machine gets the record of a test');
  equal(sent[sent.length - 1].url, 'http://localhost:8080/boost', 'and it is the only one');
  delete process.env.BOOSTBOX_API_KEY;

  // The browser side: postToBoostBox posts to the route, with no key.
  const fromBrowser: { url: string; init: RequestInit }[] = [];
  let routeStatus = 201;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    fromBrowser.push({ url: String(input), init: init ?? {} });
    if (routeStatus === 0) throw new TypeError('network down');
    return new Response(JSON.stringify({ id: 'i', url: 'https://tardbox.example/boost/i', desc: 'd' }), { status: routeStatus });
  }) as typeof fetch;
  const meta: BoostMetadata = { title: 'Sing For You', artist: 'The Doerfels', album: 'Disco Swag - The Album', podcastFeedGuid: 'feed-guid', itemGuid: 'item-guid', message: 'love it' };
  const got = await postToBoostBox(25, meta, 'auto');
  equal(got?.url, 'https://tardbox.example/boost/i', 'postToBoostBox returns the record');
  equal(fromBrowser[0].url, '/api/boostbox', 'postToBoostBox posts to this site\'s route');
  check(!new Headers(fromBrowser[0].init.headers).has('x-api-key'), 'postToBoostBox sends no key');
  const sentBody = JSON.parse(String(fromBrowser[0].init.body));
  equal(sentBody.action, 'auto', 'postToBoostBox keeps the action');
  equal(sentBody.value_msat, 25_000, 'postToBoostBox sends msat');
  check(buildBoostBoxRecord(sentBody).ok, 'what postToBoostBox sends passes the route\'s checks');
  routeStatus = 503;
  equal(await postToBoostBox(25, meta), null, 'a 503 answers null');
  routeStatus = 200;
  equal(await postToBoostBox(25, meta), null, 'a record that was not stored answers null');
  routeStatus = 0;
  equal(await postToBoostBox(25, meta), null, 'a network error answers null, never throws');
  globalThis.fetch = realFetch;
  delete process.env.BOOSTBOX_URL;

  // No browser code reads the old public variable again.
  const root = path.resolve(__dirname, '..');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (/\.(t|j)sx?$/.test(e.name)) files.push(rel);
    }
  };
  for (const dir of ['app', 'components', 'contexts', 'hooks', 'lib', 'utils']) {
    if (fs.existsSync(path.join(root, dir))) walk(dir);
  }
  for (const f of files) {
    check(!/process\.env\.NEXT_PUBLIC_BOOSTBOX_API_KEY/.test(fs.readFileSync(path.join(root, f), 'utf8')), `${f} reads no NEXT_PUBLIC_BOOSTBOX_API_KEY`);
  }
  const client = fs.readFileSync(path.join(root, 'lib/boostbox-service.ts'), 'utf8');
  check(!/X-Api-Key/i.test(client) && !/process\.env/.test(client), 'lib/boostbox-service.ts holds no key and reads no variable');
}

(async () => {
  checkOutboundGuard();
  await checkLnurlComment();
  await checkLnurlInvoice();
  await checkNwcUnanswered();
  await checkBoostRuns();
  await checkAutoBoost();
  await checkPublishRoute();
  await checkBoostBox();
  console.log(`✅ ${checks} boost message checks passed`);
})().catch((error) => fail(error instanceof Error ? error.stack || error.message : String(error)));
