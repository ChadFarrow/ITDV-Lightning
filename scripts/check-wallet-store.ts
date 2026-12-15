// Assertions for the wallet secrets at rest — the repo's stand-in for unit tests.
//
//   npx tsx scripts/check-wallet-store.ts
//
// It covers lib/wallet-secret-store.ts (the encrypted store and the plain-to-encrypted migration)
// with an in-memory backend in place of IndexedDB, parseConnectorConfig of
// lib/bitcoin-connect-loader.ts, and lib/http-url.ts. It also pins the source: no code writes a
// wallet secret to localStorage, nothing but the loader imports Bitcoin Connect, and no window
// global hands out the NWC service. The real IndexedDB path is the browser test in
// docs/wallet-storage.md. Nothing leaves this process.

import { execFileSync } from 'node:child_process';
import {
  createSecretStore,
  migratePlainSecret,
  type PlainStorage,
  type SecretBackend,
} from '../lib/wallet-secret-store';
import { parseConnectorConfig } from '../lib/bitcoin-connect-loader';
import { httpUrlOrUndefined } from '../lib/http-url';

let checks = 0;
function fail(message: string): never {
  console.error(`❌ ${message}`);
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

/** IndexedDB stand-in: a Map. CryptoKey objects are kept as they are, as structured clone does. */
function memoryBackend() {
  const map = new Map<string, unknown>();
  const backend: SecretBackend = {
    get: async (k) => map.get(k),
    put: async (k, v) => { map.set(k, v); },
    delete: async (k) => { map.delete(k); },
  };
  return { map, backend };
}

function plainStorage(initial: Record<string, string>) {
  const data = { ...initial };
  const storage: PlainStorage = {
    getItem: (k) => (k in data ? data[k] : null),
    removeItem: (k) => { delete data[k]; },
  };
  return { data, storage };
}

const NWC = 'nostr+walletconnect://' + 'a'.repeat(64) + '?relay=wss%3A%2F%2Frelay.example.com&secret=' + 'b'.repeat(64);
const BC_CONFIG = JSON.stringify({ connectorName: 'NWC', connectorType: 'nwc.generic', nwcUrl: NWC });

async function main() {
  // Round trip: what is stored is ciphertext under a key that cannot be exported.
  {
    const { map, backend } = memoryBackend();
    const store = createSecretStore(() => backend);
    equal(await store.put('bc-config', BC_CONFIG), true, 'roundTrip: put reports a verified write');
    equal(await store.get('bc-config'), BC_CONFIG, 'roundTrip: get returns the value');
    equal(store.isEphemeral('bc-config'), false, 'roundTrip: a persisted value is not memory-only');
    const sealed = map.get('bc-config') as { iv: Uint8Array; ct: ArrayBuffer };
    check(sealed && sealed.iv instanceof Uint8Array && sealed.iv.length === 12, 'roundTrip: a 12-byte IV is stored');
    const stored = Buffer.from(new Uint8Array(sealed.ct)).toString('latin1');
    check(!stored.includes('walletconnect') && !stored.includes('b'.repeat(16)), 'roundTrip: the stored bytes are not the plain value');
    const key = map.get('wrap') as CryptoKey;
    check(key && key.extractable === false, 'roundTrip: the wrap key is non-extractable');
    let exported = false;
    try { await crypto.subtle.exportKey('raw', key); exported = true; } catch { /* expected */ }
    equal(exported, false, 'roundTrip: exportKey on the wrap key fails');
    check(key.algorithm.name === 'AES-GCM' && (key.algorithm as AesKeyAlgorithm).length === 256, 'roundTrip: AES-GCM 256');

    // A second page load (a new store over the same backend) decrypts with the stored key.
    const reload = createSecretStore(() => backend);
    equal(await reload.get('bc-config'), BC_CONFIG, 'reload: a new store reads the saved value');

    // Two slots share one key; clearing one leaves the other readable.
    await reload.put('nwc', NWC);
    await reload.clear('bc-config');
    equal(await reload.get('bc-config'), null, 'clear: the cleared slot is gone');
    equal(map.has('bc-config'), false, 'clear: the cleared slot is deleted from the backend');
    equal(await createSecretStore(() => backend).get('nwc'), NWC, 'clear: the other slot still decrypts');
    equal(await reload.get('nwc'), NWC, 'clear: and in the same store');
  }

  // No backend (IndexedDB missing, private mode): the value lives in memory only, and put says so.
  {
    const store = createSecretStore(() => null);
    equal(await store.put('nwc', NWC), false, 'noBackend: put reports no persisted write');
    equal(store.isEphemeral('nwc'), true, 'noBackend: the value is memory-only');
    equal(await store.get('nwc'), NWC, 'noBackend: this page load still has it');
    await store.clear('nwc');
    equal(await store.get('nwc'), null, 'noBackend: clear drops the memory copy');
  }

  // A write that does not read back equal is not a success (a plain copy must then stay).
  {
    const { backend } = memoryBackend();
    const corrupting: SecretBackend = {
      ...backend,
      put: async (k, v) => {
        if (k === 'nwc') {
          const sealed = v as { iv: Uint8Array; ct: ArrayBuffer };
          const ct = new Uint8Array(sealed.ct.slice(0));
          ct[0] ^= 0xff;
          return backend.put(k, { iv: sealed.iv, ct: ct.buffer });
        }
        return backend.put(k, v);
      },
    };
    const store = createSecretStore(() => corrupting);
    equal(await store.put('nwc', NWC), false, 'verify: a corrupted write is reported as failed');
  }

  // A backend that throws on every call.
  {
    const broken: SecretBackend = {
      get: async () => { throw new Error('blocked'); },
      put: async () => { throw new Error('blocked'); },
      delete: async () => { throw new Error('blocked'); },
    };
    const store = createSecretStore(() => broken);
    equal(await store.put('nwc', NWC), false, 'throwing: put fails softly');
    await store.clear('nwc');
    equal(await store.get('nwc'), null, 'throwing: get fails softly to null');
  }

  // A backend that never answers: every call gives up after the time limit, like no storage.
  {
    const hanging: SecretBackend = {
      get: () => new Promise(() => {}),
      put: () => new Promise(() => {}),
      delete: () => new Promise(() => {}),
    };
    const store = createSecretStore(() => hanging, undefined, 50);
    const t0 = Date.now();
    equal(await store.get('bc-config'), null, 'hanging: get gives up and returns null');
    equal(await store.put('nwc', NWC), false, 'hanging: put gives up softly');
    equal(store.isEphemeral('nwc'), true, 'hanging: the value is kept in memory for this page load');
    equal(await store.get('nwc'), NWC, 'hanging: get returns the memory copy');
    await store.clear('nwc');
    equal(await store.get('nwc'), null, 'hanging: clear drops the memory copy');
    check(Date.now() - t0 < 2000, 'hanging: each call stops at the time limit');
  }

  // A clear right after a put (a disconnect right after a connect) wins, even while the put awaits.
  {
    const { map, backend } = memoryBackend();
    const slow: SecretBackend = {
      ...backend,
      put: async (k, v) => { await new Promise((r) => setTimeout(r, 30)); await backend.put(k, v); },
    };
    const store = createSecretStore(() => slow);
    const put = store.put('bc-config', BC_CONFIG); // not awaited, as onConnected does
    const clear = store.clear('bc-config');
    equal(await put, true, 'order: the put completes');
    await clear;
    equal(map.has('bc-config'), false, 'order: the later clear removed the stored config');
    equal(await store.get('bc-config'), null, 'order: nothing comes back at the next read');
    equal(await createSecretStore(() => backend).get('bc-config'), null, 'order: nor at the next page load');
  }

  // Migration: verify, then delete the plain copy.
  {
    const { backend } = memoryBackend();
    const store = createSecretStore(() => backend);
    const { data, storage } = plainStorage({ 'bc:config': BC_CONFIG, other: 'x' });
    const valid = (v: string) => parseConnectorConfig(v) !== null;
    equal(await migratePlainSecret(store, storage, 'bc:config', 'bc-config', valid), 'migrated', 'migrate: a plain config is moved');
    equal('bc:config' in data, false, 'migrate: the plain copy is deleted');
    equal(data.other, 'x', 'migrate: other keys are untouched');
    equal(await store.get('bc-config'), BC_CONFIG, 'migrate: the encrypted copy reads back');
    equal(await migratePlainSecret(store, storage, 'bc:config', 'bc-config', valid), 'none', 'migrate: nothing to do on the next load');

    // An old tab wrote a plain value again: the plain one is newer, so it wins.
    const newer = JSON.stringify({ connectorName: 'NWC', connectorType: 'nwc.generic', nwcUrl: NWC.replace('a', 'c') });
    data['bc:config'] = newer;
    equal(await migratePlainSecret(store, storage, 'bc:config', 'bc-config', valid), 'migrated', 'newerPlain: moved again');
    equal(await store.get('bc-config'), newer, 'newerPlain: the newer plain value replaced the encrypted one');

    // Garbage in the plain key is deleted, not stored (the library's boot would throw on it).
    data['bc:config'] = '{not json';
    equal(await migratePlainSecret(store, storage, 'bc:config', 'bc-config', valid), 'dropped-invalid', 'invalid: unparsable config is dropped');
    equal('bc:config' in data, false, 'invalid: and removed from localStorage');
    equal(await store.get('bc-config'), newer, 'invalid: the stored config is kept');
  }
  {
    // The store cannot persist: the plain copy stays, so the user stays connected.
    const store = createSecretStore(() => null);
    const { data, storage } = plainStorage({ nwc_connection_string: NWC });
    equal(await migratePlainSecret(store, storage, 'nwc_connection_string', 'nwc'), 'kept-plain', 'keptPlain: no store, no move');
    equal(data.nwc_connection_string, NWC, 'keptPlain: the plain copy is kept');
  }

  // parseConnectorConfig
  equal(parseConnectorConfig(BC_CONFIG)?.nwcUrl, NWC, 'parseConfig: a Bitcoin Connect config parses');
  equal(parseConnectorConfig('{"nwcUrl":"x"}'), null, 'parseConfig: no connectorType is not a config');
  equal(parseConnectorConfig('[]'), null, 'parseConfig: an array is not a config');
  equal(parseConnectorConfig('null'), null, 'parseConfig: null is not a config');
  equal(parseConnectorConfig(null), null, 'parseConfig: nothing is not a config');

  // httpUrlOrUndefined (IT-2)
  equal(httpUrlOrUndefined('https://example.com/a?b=c'), 'https://example.com/a?b=c', 'httpUrl: https passes unchanged');
  equal(httpUrlOrUndefined(' http://example.com '), 'http://example.com', 'httpUrl: http passes, trimmed');
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' \tjavascript:alert(1)', 'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>', 'vbscript:x', 'file:///etc/passwd', '//evil.example.com', '/relative', '', null, undefined]) {
    equal(httpUrlOrUndefined(bad), undefined, `httpUrl: ${JSON.stringify(bad)} is refused`);
  }

  // Source pins (git grep over tracked files).
  const grep = (pattern: string, ...paths: string[]) => {
    try {
      return execFileSync('git', ['grep', '--untracked', '-n', '-E', pattern, '--', ...paths], { encoding: 'utf8' }).trim();
    } catch {
      return ''; // git grep exits 1 when nothing matches
    }
  };
  const SRC = ['app', 'components', 'contexts', 'hooks', 'lib', 'utils'];
  // Hits in comments do not count ("path:line:  // ...").
  const code = (hits: string) => hits.split('\n').filter((l) => l && !/^[^:]+:\d+:\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  equal(code(grep(`setItem\\(\\s*(['"](bc:config|nwc_connection_string)['"]|BC_PLAIN_KEY|NWC_PLAIN_KEY)`, ...SRC)), '',
    'pin: no code writes a wallet secret to localStorage (by name or by its constant)');
  check(/httpUrlOrUndefined\(funding\.url\)/.test(grep(`httpUrlOrUndefined`, 'app/album/[[]id]/AlbumDetailClient.tsx')),
    'pin: the album page renders funding links through httpUrlOrUndefined (a cache from before the parser check)');
  check(/autoConnect:\s*config === null/.test(grep(`autoConnect`, 'lib/bitcoin-connect-loader.ts')),
    'pin: a #?nwc= link cannot replace a saved wallet (autoConnect only with no saved config)');
  equal(code(grep(`__nwcService`, ...SRC)), '', 'pin: no window global for the NWC service');
  const imports = code(grep(`['"]@getalby/bitcoin-connect['"]`, ...SRC)).split('\n').filter(Boolean)
    .filter((line) => !/^lib\/bitcoin-connect-loader\.ts:/.test(line));
  equal(imports.join('\n'), '', 'pin: only lib/bitcoin-connect-loader.ts imports Bitcoin Connect (its boot reads bc:config)');
  check(/persistConnection:\s*false/.test(grep(`persistConnection`, 'lib/bitcoin-connect-loader.ts')),
    'pin: the loader sets persistConnection: false');

  console.log(`✅ ${checks} checks passed`);
}

main().catch((e) => fail(String(e?.stack || e)));
