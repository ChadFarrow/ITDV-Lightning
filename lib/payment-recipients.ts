/**
 * Who a boost pays: one list for every way to pay (album page, home page, Now Playing, auto boost).
 * Read docs/boost-payments.md before you change this.
 *
 * The song's value block pays, else the album's. A row says itself how it is paid, in `type`: "node"
 * is a keysend, "lnaddress" is an LNURL invoice. The block's `method` does not say it: Wavlake writes
 * "keysend" above two addresses, and other feeds write "lnaddress" above both types.
 *
 * The browser and the feed parser both use this module: no Node-only API, no post-ES5 syntax.
 */

export interface PaymentRecipient {
  address: string;
  split: number;
  name?: string;
  fee?: boolean;
  /** "node" or "lnaddress". */
  type?: string;
  /** The recipient's own keysend record: on a shared node it says who gets the sats (`customRecordOf`). */
  customKey?: string;
  customValue?: string;
}

interface ValueBlock {
  type: string;
  recipients: PaymentRecipient[];
}

/** A song or an album, as the parser, the caches and the player hold it. */
interface Payable {
  title?: string;
  value?: ValueBlock;
  /** The parser's copy of the rows of `value`. The caches of before 2026-12-19 have it without the pairs. */
  paymentRecipients?: PaymentRecipient[];
}

interface PayableTrack extends Payable {
  url?: string;
  videoUrl?: string;
}

interface PayableAlbum extends Payable {
  tracks?: PayableTrack[];
}

/** The rows that can be paid, in the order of the feed. Undefined when there are none, never an empty list. */
function rowsOf(rows: PaymentRecipient[] | undefined): PaymentRecipient[] | undefined {
  const payable = (rows || [])
    .filter((r) => r.address && r.split > 0 && (r.type === 'node' || r.type === 'lnaddress'))
    .map(({ address, split, name, fee, type, customKey, customValue }) => ({ address, split, name, fee, type, customKey, customValue }));
  return payable.length > 0 ? payable : undefined;
}

export function recipientsOfValue(value: ValueBlock | undefined): PaymentRecipient[] | undefined {
  return value && value.type === 'lightning' ? rowsOf(value.recipients) : undefined;
}

const ownRecipients = (item: Payable | null | undefined) =>
  item ? recipientsOfValue(item.value) || rowsOf(item.paymentRecipients) : undefined;

const node = (name: string, address: string, split: number, more?: Partial<PaymentRecipient>): PaymentRecipient =>
  ({ address, split, name, type: 'node', ...more });

export const DOERFELVERSE = node('DoerfelVerse_Node', '031ce2f133b570edf1c776e571e27d22a715dc6ea73956f0e79f4272d81d9dc0d5', 95);
const STEVEN = node('steven@getalby.com', '035ad2c954e264004986da2d9499e1732e5175e1dcef2453c921c6cdcc3536e9d8', 1);
const THUNDER_ROAD = node('ThunderRoad', '03589f3ddb81f3802f3fc9aaa359b684ed19840b55db88f7c9c2cc671e74ac93e2', 1);
// A shared Fountain node: without the pair, Fountain does not know whose sats these are
const BOOSTBOT = node('boostbot@fountain.fm', '03b6f613e88bd874177c28c6ad83b3baba43c4c656f56be1f8df84669556054b79', 1,
  { customKey: '906608', customValue: '01IMQkt4BFzAiSynxcQQqd' });
const ERICPP = '02c7bb6f29f09d92d40d62d64443b688891259dea324406b4678df6235794f24bf';

/**
 * Two concert feeds pay the same people for every boost, videos and the album included: their album
 * blocks name all the bands of the night. These are the rows of the Doerfels' songs in those feeds, and
 * scripts/check-boost-messages.ts holds them equal.
 */
const FIXED_SPLITS: Array<{ title: string; recipients: PaymentRecipient[] }> = [
  {
    title: 'autumn rust',
    recipients: [
      BOOSTBOT,
      THUNDER_ROAD,
      node('ericpp@getalby.com', ERICPP, 1),
      node('BoostBot', '03d55f4d4c870577e98ac56605a54c5ed20c8897e41197a068fd61bdb580efaa67', 1),
      STEVEN,
      DOERFELVERSE,
    ],
  },
  {
    title: 'satellite spotlight',
    recipients: [
      DOERFELVERSE,
      node('Ericpp', ERICPP, 1),
      STEVEN,
      THUNDER_ROAD,
      BOOSTBOT,
      node('Podcastindex.org', '03ae9f91a0cb8ff43840e3c322c4c61f019d8c1c3cea15a25cfc425ac605e61a4a', 1),
    ],
  },
];

const titleOf = (item: Payable | null | undefined) => ((item && item.title) || '').trim().toLowerCase();

const fixedSplitOf = (album: PayableAlbum | null | undefined) =>
  FIXED_SPLITS.filter((f) => titleOf(album).indexOf(f.title) !== -1).map((f) => f.recipients)[0];

/**
 * A video with no sound file of its own pays what its song pays. The feed can give it the block of the
 * whole show. "CityBeach" also finds "CityBeach - Tomorrow"; of those, the first one with a split
 * of its own, which is short.
 */
function songOfVideo(track: PayableTrack, album: PayableAlbum | null | undefined): PayableTrack | undefined {
  if (!track.videoUrl || track.url) return undefined;
  const title = titleOf(track);
  const songs = ((album && album.tracks) || []).filter((t) => !t.videoUrl);
  const named = songs.filter((t) => titleOf(t).indexOf(`${title} `) === 0 || titleOf(t).indexOf(`${title}-`) === 0);
  return songs.filter((t) => titleOf(t) === title)[0]
    || named.filter((t) => { const rows = ownRecipients(t); return rows && rows.length < 50; })[0]
    || named[0];
}

/** Who a boost of this song pays. Undefined: the feed names nobody. */
export function recipientsFor(track: PayableTrack | null | undefined, album?: PayableAlbum | null): PaymentRecipient[] | undefined {
  return fixedSplitOf(album)
    || (track && ownRecipients(songOfVideo(track, album)))
    || ownRecipients(track)
    || ownRecipients(album);
}

const splitOf = (rows: PaymentRecipient[] | undefined) => (rows || []).map((r) => `${r.type} ${r.address} ${r.split}`).join();

/**
 * Who a boost of the whole album pays: what its first song pays. An album block can name everybody of
 * the album, and the song's block is the split that the artists chose. When both are the same split,
 * the album's rows go, because their `customValue` is the album and not the first song (Wavlake).
 */
export function albumRecipientsFor(album: PayableAlbum): PaymentRecipient[] | undefined {
  const tracks = album.tracks || [];
  const cityBeach = tracks.filter((t) => titleOf(t).indexOf('citybeach') !== -1 && !t.videoUrl)[0];
  // Disco Swag: the songs have 95/5 and the album 90/10
  const withSplit = titleOf(album).indexOf('disco swag') !== -1 ? tracks.filter((t) => ownRecipients(t))[0] : undefined;
  const songs = recipientsFor(withSplit || cityBeach || tracks[0], album);
  const own = ownRecipients(album);
  return splitOf(own) === splitOf(songs) ? own : songs;
}

/** Why a boost of these sats pays nobody. Undefined when it pays somebody. Then send nothing, and show this. */
export function whyNobodyIsPaid(sats: number, recipients: PaymentRecipient[] | undefined): string | undefined {
  const rows = (recipients || []).filter((r) => r.split > 0);
  if (rows.length === 0) return 'its feed names nobody to pay';
  const totalSplit = rows.reduce((sum, r) => sum + r.split, 0);
  if (rows.some((r) => Math.floor((sats * r.split) / totalSplit) > 0)) return undefined;
  return `${sats} ${sats === 1 ? 'sat is' : 'sats are'} less than 1 sat for each of its ${rows.length} payees`;
}
