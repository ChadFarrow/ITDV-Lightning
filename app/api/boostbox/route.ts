/**
 * POST /api/boostbox — stores a boost's metadata on BoostBox (tardbox.com) after the
 * payment, and returns tardbox's {id, url, desc}. lib/boostbox-service.ts calls it,
 * fire-and-forget, for a manual boost (BitcoinConnect) and an auto boost (AudioContext).
 *
 * The key is the server-only variable BOOSTBOX_API_KEY, this app's own key on tardbox
 * (BB_APP_KEYS id `itdv-lightning`, scope store). It must never get a NEXT_PUBLIC_
 * prefix: Next.js copies NEXT_PUBLIC_ values into the browser bundle, which is how the
 * shared key was public until 2026-12-05.
 *
 * Guard: same-origin check, rate limit per IP and per instance, body size cap, and the
 * record built field by field on the server (lib/boostbox-guard.ts). Without the key
 * the route answers 503 and nothing is stored; the payment has already gone out.
 *
 * Only the live site stores on tardbox (lib/outbound-guard.ts). Anywhere else the record
 * goes to a BoostBox of the same machine that BOOSTBOX_URL names, or nowhere.
 */
import { NextRequest, NextResponse } from 'next/server';
import {
  buildBoostBoxRecord,
  createSlidingWindowLimiter,
  isSameOrigin,
  readBoostBoxAnswer,
  BOOSTBOX_LIMITS,
} from '@/lib/boostbox-guard';
import { readCappedText } from '@/lib/capped-body';
import { boostBoxBaseOf } from '@/lib/outbound-guard';
import { USER_AGENT } from '@/lib/user-agent';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// An auto boost stores one record per track, so these limits sit well above the
// publish route's 10 a minute.
const perIpLimiter = createSlidingWindowLimiter({ limit: 60, windowMs: 60_000 });
const instanceLimiter = createSlidingWindowLimiter({ limit: 600, windowMs: 60_000 });

const TIMEOUT_MS = 8000;

const json = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

export async function POST(request: NextRequest) {
  const base = boostBoxBaseOf(process.env);
  if (!base) {
    return json(200, {
      skipped: true,
      reason: 'No record was stored: this is not the live site, and BOOSTBOX_URL names no BoostBox on this machine',
    });
  }
  const apiKey = process.env.BOOSTBOX_API_KEY?.trim();
  if (!apiKey) return json(503, { error: 'BoostBox is not configured' });

  if (!isSameOrigin(request.headers.get('origin'), request.headers.get('host'))) {
    return json(403, { error: 'Cross-origin request refused' });
  }

  const ip =
    request.headers.get('x-real-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  if (!perIpLimiter.hit(ip) || !instanceLimiter.hit('all')) {
    return json(429, { error: 'Too many boosts, try again later' }, { 'Retry-After': '60' });
  }

  // Counted while it streams: a body with no Content-Length is not read past the cap.
  let text: string;
  try {
    text = await readCappedText(request, BOOSTBOX_LIMITS.maxBodyBytes);
  } catch {
    return json(413, { error: 'Body too large' });
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: 'Body must be JSON' });
  }

  const checked = buildBoostBoxRecord(body);
  if (!checked.ok) return json(checked.status, { error: checked.error });

  let res: Response;
  try {
    res = await fetch(`${base}/boost`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey,
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify(checked.record),
      cache: 'no-store',
      // fetch keeps a custom header such as X-Api-Key on a redirect to another host.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    console.error('boostbox: tardbox did not answer', error instanceof Error ? error.name : 'error');
    return json(502, { error: 'BoostBox did not answer' });
  }

  if (res.status !== 201) {
    // 401 here means tardbox no longer accepts this app's key (BB_APP_KEYS).
    console.error(`boostbox: tardbox answered ${res.status}`);
    return json(502, { error: `BoostBox answered ${res.status}` });
  }
  const answer = readBoostBoxAnswer(await res.json().catch(() => null));
  if (!answer) return json(502, { error: 'BoostBox answer was not a record' });
  return json(201, answer);
}
