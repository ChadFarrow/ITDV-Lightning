/**
 * Which cached albums get new payees from their feeds, for scripts/refresh-payees.ts. Read "The nightly
 * payee refresh" in docs/album-data.md before you change a rule here.
 *
 * A wrong or empty answer of a feed must never replace good payees. When the feed is not the one of the
 * album any more, the whole album stays as it is. When one list is wrong, that list stays, and the others
 * are taken over. A list that did not change is not checked, because nothing is written.
 *
 * The problems are public (the log of GitHub Actions): they name the list, and never the row that is wrong.
 */
import { recipientsOfValue, type PaymentRecipient } from './payment-recipients';

interface Payable {
  title?: string;
  value?: any;
  paymentRecipients?: any;
}

interface Track extends Payable {
  guid?: string;
  startTime?: number;
  videoUrl?: string;
}

/** Is there a host with this name in DNS? */
export type HostExists = (host: string) => Promise<boolean>;

export interface CachedAlbum extends Payable {
  feedId: string;
  feedGuid?: string;
  feedUrl: string;
  tracks: Track[];
}

const rowsOf = (item: Payable): PaymentRecipient[] => item.value?.recipients || [];

const listOf = (item: Payable) =>
  rowsOf(item).map((r) => [r.type, r.address, r.split, r.name, !!r.fee, r.customKey, r.customValue].join(' | ')).join('\n');

/** One song: its guid. The chapters of a video share the guid, so the start time too. A song can have a new title. */
const keyOf = (track: Track) =>
  [track.guid || track.title, track.startTime, track.videoUrl ? 'video' : 'audio'].join(' | ');

const isAddress = (text?: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text || '');

const payeeOf = (r: PaymentRecipient) => [r.type, r.address, r.name].join(' | ');

async function isPayee({ type, address, name: label = '' }: PaymentRecipient, hostExists: HostExists): Promise<boolean> {
  if (type === 'node') return /^0[23][0-9a-f]{64}$/i.test(address);
  if (type !== 'lnaddress' || !isAddress(address)) return false;
  // A name that is another address: one of the two is a typing mistake
  const name = label.trim();
  if (isAddress(name) && name.toLowerCase() !== address.toLowerCase()) return false;
  return hostExists(address.split('@')[1]);
}

/** The old album with the payees of the feed. The same object when no list was taken over. */
async function refreshPayees(old: CachedAlbum, fresh: CachedAlbum | null, hostExists: HostExists, problem: (text: string) => void): Promise<CachedAlbum> {
  if (!fresh) throw new Error('the feed holds no album');
  if (fresh.feedGuid !== old.feedGuid) throw new Error('the feed has another guid');
  const songs = new Map<string, Track[]>();
  fresh.tracks.forEach((track) => songs.set(keyOf(track), [...(songs.get(keyOf(track)) || []), track]));
  const lost = old.tracks.filter((track) => !songs.has(keyOf(track)));
  if (lost.length > 0) throw new Error(`not in the feed any more: ${lost.map((track) => track.title).join(', ')}`);

  async function takeOver<T extends Payable>(cached: T, item: Payable, what: string): Promise<T> {
    if (listOf(cached) === listOf(item) && !item.value?.unreadable) return cached;
    // A row that the old list has too is no reason to keep the old list
    const had = rowsOf(cached).map(payeeOf);
    const good = (await Promise.all(rowsOf(item).map(async (r) => r.split >= 0 && (had.includes(payeeOf(r)) || isPayee(r, hostExists))))).every(Boolean);
    if (good && !item.value?.unreadable && recipientsOfValue(item.value)) return { ...cached, value: item.value, paymentRecipients: item.paymentRecipients };
    problem(`${what}: the list in the feed needs a correction`);
    return cached;
  }
  const tracks = await Promise.all(old.tracks.map(async (track) => {
    const what = `the song "${track.title}"`;
    const [song, ...others] = songs.get(keyOf(track))!;
    // Somebody copied a song for a new one and left its guid: which list is the one of this song?
    if (others.some((other) => listOf(other) !== listOf(song) || other.value?.unreadable !== song.value?.unreadable)) {
      problem(`${what}: another song in the feed has the same guid`);
      return track;
    }
    return takeOver(track, song, what);
  }));
  const album = await takeOver(old, fresh, 'the album');
  return album === old && tracks.every((track, i) => track === old.tracks[i]) ? old : { ...album, tracks };
}

/** More changed albums in one run are no normal night: then nothing changes. */
export const MAX_ALBUMS = 10;

/** Reads the feed of each album, five at a time. `changed` holds the albums to write, `problems` a line for each album or list that kept its old payees. */
export async function refreshAlbums(
  cached: CachedAlbum[],
  readFeed: (album: CachedAlbum) => Promise<CachedAlbum | null>,
  hostExists: HostExists,
): Promise<{ changed: CachedAlbum[]; problems: string[] }> {
  const changed: CachedAlbum[] = [];
  const problems: string[] = [];
  const todo = [...cached];
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let old = todo.shift(); old; old = todo.shift()) {
      try {
        const { title } = old;
        const album = await refreshPayees(old, await readFeed(old), hostExists, (text) => problems.push(`${title}: ${text}`));
        if (album !== old) changed.push(album);
      } catch (error) {
        problems.push(`${old.title}: ${error instanceof Error ? error.message : error}`.replace(/\s+/g, ' '));
      }
    }
  }));
  if (changed.length <= MAX_ALBUMS) return { changed, problems };
  const titles = changed.map((album) => album.title).sort().join(', '); // the same text each night
  return { changed: [], problems: [...problems, `${changed.length} albums have new payees, more than ${MAX_ALBUMS}: ${titles}`] };
}

/** The problems that fail the run: a new one each night, one that the last run had too on Mondays only. */
export const problemsToReport = (problems: string[], lastRun: string[], now: Date): string[] =>
  now.getUTCDay() === 1 ? problems : problems.filter((problem) => !lastRun.includes(problem));
