/**
 * Which cached albums get new payees from their feeds, for scripts/refresh-payees.ts. Read "The nightly
 * payee refresh" in docs/album-data.md before you change a rule here.
 *
 * A wrong or empty answer of a feed must never replace good payees: then the whole album stays as it is. A
 * list that did not change is not checked, because nothing is written.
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

const isPayee = (r: PaymentRecipient) =>
  r.split >= 0 && (r.type === 'node' ? /^0[23][0-9a-f]{64}$/i : /^[^\s@]+@[^\s@]+\.[^\s@]+$/).test(r.address);

function takeOver<T extends Payable>(old: T, fresh: Payable): T {
  if (listOf(old) === listOf(fresh)) return old;
  if (!recipientsOfValue(fresh.value)) throw new Error(`"${old.title}": the feed names nobody to pay`);
  const bad = rowsOf(fresh).filter((r) => !isPayee(r))[0];
  if (bad) throw new Error(`"${old.title}": not a payee: ${bad.type} "${bad.address}" with the share ${bad.split}`);
  return { ...old, value: fresh.value, paymentRecipients: fresh.paymentRecipients };
}

/** The old album with the payees of the feed. The same object when no payee changed. */
function refreshPayees(old: CachedAlbum, fresh: CachedAlbum | null): CachedAlbum {
  if (!fresh) throw new Error('the feed holds no album');
  if (fresh.feedGuid !== old.feedGuid) throw new Error(`the feed has another guid: ${fresh.feedGuid}`);
  const songs = new Map(fresh.tracks.map((track): [string, Track] => [keyOf(track), track]));
  const tracks = old.tracks.map((track) => {
    const song = songs.get(keyOf(track));
    if (!song) throw new Error(`"${track.title}" is not in the feed any more`);
    return takeOver(track, song);
  });
  const album = takeOver(old, fresh);
  return album === old && tracks.every((track, i) => track === old.tracks[i]) ? old : { ...album, tracks };
}

/** More changed albums in one run are no normal night: then nothing changes. */
export const MAX_ALBUMS = 10;

/** Reads the feed of each album, five at a time. `changed` holds the albums to write, `problems` a line for each album that kept its old payees. */
export async function refreshAlbums(
  cached: CachedAlbum[],
  readFeed: (album: CachedAlbum) => Promise<CachedAlbum | null>,
): Promise<{ changed: CachedAlbum[]; problems: string[] }> {
  const changed: CachedAlbum[] = [];
  const problems: string[] = [];
  const todo = [...cached];
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let old = todo.shift(); old; old = todo.shift()) {
      try {
        const album = refreshPayees(old, await readFeed(old));
        if (album !== old) changed.push(album);
      } catch (error) {
        problems.push(`${old.title}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }));
  if (changed.length <= MAX_ALBUMS) return { changed, problems };
  const titles = changed.map((album) => album.title).join(', ');
  return { changed: [], problems: [...problems, `${changed.length} albums have new payees, more than ${MAX_ALBUMS}: ${titles}`] };
}
