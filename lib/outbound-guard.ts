/**
 * What may leave this app, and from where: a boost note goes to the public relays, and a
 * boost record to tardbox.com, only from the live site. On 2026-12-18 boosts of a local
 * test put 28 fake notes on public relays, which read like real ones.
 *
 * Everywhere else (next dev, next start, a preview) a test names its own targets, and
 * with none named nothing is sent. No imports: the sister sites copy this file.
 *
 * Server only. The browser cannot know VERCEL_ENV, so it never sends a note itself: it
 * asks /api/nostr/publish and /api/boostbox.
 * Assertions: `npx tsx scripts/check-boost-messages.ts`
 */
export interface OutboundEnv {
  [name: string]: string | undefined;
}

/** Vercel sets VERCEL_ENV on its deployments only. NODE_ENV also says "production" for a local build. */
export function isLiveSite(env: OutboundEnv): boolean {
  return env.VERCEL_ENV === 'production';
}

/**
 * The relays that a test runs on this machine, with a comma between them:
 * NOSTR_TEST_RELAYS=ws://localhost:7777. Any other address is ignored, so that a wrong
 * value sends no test note to a public relay.
 */
export function testRelaysOf(env: OutboundEnv): string[] {
  return (env.NOSTR_TEST_RELAYS || '')
    .split(',')
    .map((relay) => relay.trim())
    .filter((relay) => /^ws:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/i.test(relay));
}

/**
 * The BoostBox that gets the records, or null for none. A record cannot say that it is a
 * test, so a test stores only on a BoostBox of its own machine (BOOSTBOX_URL).
 */
export function boostBoxBaseOf(env: OutboundEnv): string | null {
  const named = (env.BOOSTBOX_URL || '').trim().replace(/\/+$/, '');
  if (isLiveSite(env)) return named || 'https://tardbox.com';
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(named) ? named : null;
}

/**
 * The note that a test sends in place of the boost note. Nothing of the boost is in it: no
 * amount, no podcast or song tag, and no link, because indexers count each note that links
 * to the live site. The l and L tags are a NIP-32 label of the note itself, which a relay
 * indexes, so a reader can filter test notes out.
 */
export function testNoteOf(appName: string): { content: string; tags: string[][] } {
  return {
    content: `TEST NOTE, not a real boost\n\nSent by a test of ${appName}.`,
    tags: [['L', 'com.podtards'], ['l', 'test', 'com.podtards'], ['t', 'test']],
  };
}
