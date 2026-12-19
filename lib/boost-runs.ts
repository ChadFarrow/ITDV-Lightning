import { safeLocalStorage } from './safe-storage';
import type { BoostMetadata } from './boostagram';

/**
 * The boosts that have no result yet. Read docs/boost-payments.md before you change this.
 *
 * A boost window forgets everything when it closes, and a reload forgets the page, but the wallet
 * goes on with the payment. Without this memory the next window offered a fresh Send beside a
 * payment that still ran, and the listener paid twice (2026-12-18).
 *
 * The page that sends a boost keeps it here, outside the window, and writes it to localStorage.
 * A record that another page wrote (before a reload, or in another tab) has no known result: the
 * wallet may have paid it. So nothing here ever means "not paid".
 */

/** What a boost is for: one song, or a whole album. */
export interface BoostTarget {
  album: boolean;
  guid?: string;
  title: string;
}

export interface BoostRun extends BoostTarget {
  id: string;
  sats: number;
  /** When it was sent (ms). */
  at: number;
  /** No result so far, or none to expect: it may be paid, and only the wallet knows. */
  unanswered: boolean;
}

const KEY = 'boosts_without_result_v1';
/** A listener who comes back after a day wants a new boost, not the old one again. */
const KEEP_MS = 24 * 60 * 60 * 1000;

/** An album boost carries the item GUID of track 1, so its own GUID is the feed's. */
export function boostTargetOf(meta: BoostMetadata | undefined, fallbackTitle: string): BoostTarget {
  const album = !!meta?.boostsAlbum;
  return {
    album,
    guid: (album ? meta?.podcastFeedGuid : meta?.itemGuid) || undefined,
    title: meta?.title || fallbackTitle,
  };
}

/** By GUID. Now Playing knows no GUID for a video, and one track has none: then by title. */
export function isSameBoost(a: BoostTarget, b: BoostTarget): boolean {
  if (a.album !== b.album) return false;
  if (a.guid && b.guid) return a.guid === b.guid;
  return a.title.trim().toLowerCase() === b.title.trim().toLowerCase();
}

const isFresh = (run: BoostRun) => Date.now() - run.at < KEEP_MS;

export function createBoostRuns(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, noAnswerMs = 60_000) {
  // The boosts of this page that have no result yet
  let mine: BoostRun[] = [];
  // The ones that the storage really took: a privacy browser can block it
  let written: string[] = [];
  const listeners: Array<() => void> = [];

  const stored = (): BoostRun[] => {
    try {
      const runs: unknown = JSON.parse(storage.getItem(KEY) || '[]');
      if (!Array.isArray(runs)) return [];
      return runs
        .filter((r) => r && typeof r.id === 'string' && typeof r.title === 'string' && typeof r.sats === 'number' && typeof r.at === 'number' && isFresh(r))
        .map((r) => ({ id: r.id, album: r.album === true, guid: typeof r.guid === 'string' ? r.guid : undefined, title: r.title, sats: r.sats, at: r.at, unanswered: true }));
    } catch {
      return [];
    }
  };

  // Read again before each write: another tab writes here too
  const store = (id: string, run?: BoostRun) => {
    const runs = stored().filter((r) => r.id !== id).concat(run || []);
    if (runs.length > 0) storage.setItem(KEY, JSON.stringify(runs));
    else storage.removeItem(KEY);
  };

  const changed = () => listeners.slice().forEach((listener) => listener());
  const isMine = (id: string) => mine.some((r) => r.id === id);
  const isStored = (id: string) => stored().some((r) => r.id === id);
  const noResult = (id: string) => {
    mine = mine.map((r) => (r.id === id ? { ...r, unanswered: true } : r));
    changed();
  };

  const find = (target: BoostTarget): BoostRun | null =>
    mine.concat(stored().filter((r) => !isMine(r.id))).filter((r) => isFresh(r) && isSameBoost(r, target))[0] || null;

  const forget = (id: string) => {
    mine = mine.filter((r) => r.id !== id);
    written = written.filter((w) => w !== id);
    store(id);
    changed();
  };

  return {
    /** The boost of this song or album that has no result yet. */
    find,

    /** Remember a boost before the wallet hears of it. Null: one has no result yet, so send nothing. */
    start(target: BoostTarget, sats: number): BoostRun | null {
      if (find(target)) return null;
      const run: BoostRun = { ...target, id: `${Date.now()}-${Math.random()}`, sats, at: Date.now(), unanswered: false };
      mine = mine.concat(run);
      store(run.id, run);
      if (isStored(run.id)) written = written.concat(run.id);
      // A WebLN wallet may never answer, and then the promise of its payment never ends
      setTimeout(() => { if (isMine(run.id)) noResult(run.id); }, noAnswerMs);
      changed();
      return run;
    },

    /**
     * Ask this right before each row goes to the wallet. False: the listener put the boost away, here
     * or in another tab, and may have sent a new one. A row sent after that would be paid twice.
     */
    maySend(id: string): boolean {
      return isMine(id) && (written.indexOf(id) === -1 || isStored(id));
    },

    /**
     * The payment part of a boost is over. With `mayBePaid` (a row got no answer) the boost stays,
     * until the listener looked in the wallet. False: the listener put this boost away before.
     */
    finish(id: string, mayBePaid: boolean): boolean {
      if (!isMine(id)) return false;
      if (mayBePaid) noResult(id);
      else forget(id);
      return true;
    },

    /** The listener looked in the wallet. */
    forget,

    subscribe(listener: () => void): () => void {
      listeners.push(listener);
      return () => { listeners.splice(listeners.indexOf(listener), 1); };
    },
  };
}

export const boostRuns = createBoostRuns(safeLocalStorage);
