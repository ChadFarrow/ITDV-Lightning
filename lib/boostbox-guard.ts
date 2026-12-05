/**
 * Input checks for POST /api/boostbox, the server route that stores boost metadata on
 * BoostBox (tardbox.com) with the server-only BOOSTBOX_API_KEY.
 *
 * Until 2026-12-05 the browser sent the record to tardbox itself, with the key in
 * NEXT_PUBLIC_BOOSTBOX_API_KEY, so every visitor could read the key from the bundle and
 * store any record under it. Now the browser sends the fields to this site, and the
 * server builds the record field by field: only the fields below, with `app_name`
 * (APP_NAME, as /api/nostr/publish does) and `timestamp` set here.
 *
 * The checks are no stricter than tardbox's own schema (BoostMetadata in
 * ChadFarrow/boostbox): a refused record is silent, because postToBoostBox() answers
 * null after the payment went out. So the amounts and the split have tardbox's bounds
 * only, an over-long name or title from a feed is cut, and an id that is too long or a
 * value that is not a string is left out rather than refused.
 *
 * What these checks cannot do: prove that a payment happened (the wallets pay from the
 * browser), or that a GUID is in the catalog. The rate limits of the route, and
 * tardbox's own log of each record under this app's key id (`itdv-lightning`), are the
 * backstop. scripts/check-boost-messages.ts pins the rules.
 */
import { APP_NAME } from '@/lib/boostagram';

export const BOOSTBOX_LIMITS = {
  maxMessage: 1000, // the UI allows short messages; auto boosts add titles
  maxText: 300, // titles: longer ones are cut
  maxName: 200, // the sender name: longer ones are cut
  maxId: 256, // GUIDs: a longer one is left out, since a cut GUID is a wrong GUID
  maxBodyBytes: 32_768,
} as const;

/** The bLIP-10 actions this app stores. An auto boost is "auto", as in its keysend TLV. */
const ACTIONS = ['boost', 'auto'];

export type BoostBoxRecordCheck =
  | { ok: true; record: Record<string, string | number> }
  | { ok: false; status: 400; error: string };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

// Control characters other than a newline. A listener's message may hold a line break;
// nothing else here should hold any.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_ANY = /[\u0000-\u001f\u007f-\u009f]/g;

/** A clean string, or undefined to leave the field out. Over `max`: cut, or left out. */
function text(v: unknown, max: number, overLong: 'cut' | 'drop', keepNewlines = false): string | undefined {
  if (typeof v !== 'string') return undefined;
  const clean = v.replace(keepNewlines ? CONTROL : CONTROL_ANY, '').trim();
  if (clean.length > max) return overLong === 'cut' ? clean.slice(0, max).trim() : undefined;
  return clean || undefined;
}

/** tardbox's own bound: a whole number of msat, at least 1. */
function msat(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : null;
}

const TEXT_FIELDS: Array<[string, number, 'cut' | 'drop', boolean?]> = [
  ['message', BOOSTBOX_LIMITS.maxMessage, 'cut', true],
  ['sender_name', BOOSTBOX_LIMITS.maxName, 'cut'],
  ['feed_guid', BOOSTBOX_LIMITS.maxId, 'drop'],
  ['item_guid', BOOSTBOX_LIMITS.maxId, 'drop'],
  ['publisher_guid', BOOSTBOX_LIMITS.maxId, 'drop'],
  ['feed_title', BOOSTBOX_LIMITS.maxText, 'cut'],
  ['item_title', BOOSTBOX_LIMITS.maxText, 'cut'],
];

/**
 * The record to POST to tardbox, built from the browser's body field by field.
 * Any field not named here is dropped.
 */
export function buildBoostBoxRecord(body: unknown, now: Date = new Date()): BoostBoxRecordCheck {
  const bad = (error: string): BoostBoxRecordCheck => ({ ok: false, status: 400, error });
  if (!isObject(body)) return bad('Body must be a JSON object');

  const action = body.action;
  if (typeof action !== 'string' || ACTIONS.indexOf(action) < 0) return bad('Bad action');

  const valueMsat = msat(body.value_msat);
  const totalMsat = msat(body.value_msat_total);
  if (valueMsat === null) return bad('Bad value_msat');
  if (totalMsat === null) return bad('Bad value_msat_total');

  const split = body.split;
  if (typeof split !== 'number' || !Number.isFinite(split) || split < 0) return bad('Bad split');

  const record: Record<string, string | number> = {
    action,
    split,
    value_msat: valueMsat,
    value_msat_total: totalMsat,
    timestamp: now.toISOString(),
    app_name: APP_NAME,
  };
  for (const [key, max, overLong, keepNewlines] of TEXT_FIELDS) {
    const v = text(body[key], max, overLong, keepNewlines);
    if (v !== undefined) record[key] = v;
  }
  return { ok: true, record };
}

/** tardbox's answer to a stored record, or null when it is not one. */
export function readBoostBoxAnswer(body: unknown): { id: string; url: string; desc: string } | null {
  if (!isObject(body)) return null;
  const { id, url, desc } = body;
  if (typeof id !== 'string' || typeof url !== 'string' || typeof desc !== 'string') return null;
  if (id.length > 64 || url.length > 2048 || desc.length > 4096 || !/^https?:\/\//.test(url)) return null;
  return { id, url, desc };
}

/**
 * A browser on another site must not use a visitor's browser to call the route.
 * No Origin header (curl, a server) passes: this is not authentication.
 */
export function isSameOrigin(origin: string | null, host: string | null): boolean {
  if (!origin) return true;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** In-memory sliding-window limiter. On Vercel each instance has its own memory. */
export function createSlidingWindowLimiter(opts: { limit: number; windowMs: number; now?: () => number }) {
  const now = opts.now ?? Date.now;
  const hits = new Map<string, number[]>();
  return {
    hit(key: string): boolean {
      const t = now();
      const recent = (hits.get(key) ?? []).filter((x) => t - x < opts.windowMs);
      if (recent.length >= opts.limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(t);
      hits.set(key, recent);
      if (hits.size > 10_000) {
        // Drop keys whose window has passed, so the map cannot grow without end
        hits.forEach((v, k) => {
          if (!v.some((x) => t - x < opts.windowMs)) hits.delete(k);
        });
      }
      return true;
    },
  };
}
