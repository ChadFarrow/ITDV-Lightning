// The wallet secrets at rest: the Bitcoin Connect connector config (its `nwcUrl` is a spending
// credential; an LNbits config holds an admin key) and the app's own NWC connection string.
//
// Until 2026-12-15 both sat as plain text in localStorage (`bc:config`, `nwc_connection_string`),
// so any script or extension that could read storage could copy them (security review IT-1, after
// Fountain's NWC leak). Now each one is AES-GCM encrypted under a non-extractable CryptoKey that
// lives in IndexedDB, the pattern of boostmebitch's lib/nostr/local-key-store.ts.
//
// What this buys, precisely:
// - No spending credential sits in localStorage for a storage scrape (an extension, a dumped
//   localStorage, a script that only reads storage) to pick up.
// - Script on this origin cannot export the key (`extractable: false`).
// What it does NOT buy:
// - Script that runs on this origin can still open the database and call decrypt with the key
//   handle. That is what the Content-Security-Policy is for.
// - A copied browser profile: structured clone writes the raw key bytes into the IndexedDB record
//   (extractability is only a flag beside them), so the profile holds key and ciphertext together.
//
// The backend is injectable, so scripts/check-wallet-store.ts runs the same code in Node with an
// in-memory backend. The real IndexedDB path is covered by the browser test (docs/wallet-storage.md).

export type SecretSlot = 'bc-config' | 'nwc';

export interface SecretBackend {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

interface Sealed {
  iv: Uint8Array;
  ct: ArrayBuffer;
}

const WRAP_KEY_ID = 'wrap';
const DB_NAME = 'itdv-wallet';
const DB_VERSION = 1;
const STORE = 'secrets';

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Secret storage timed out')), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

/** The browser backend. Each call opens and closes the database, so no connection blocks a
 *  later upgrade or a delete from another tab. */
export function indexedDbBackend(): SecretBackend {
  const open = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    });
  const run = async <T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      return await request(op(db.transaction(STORE, mode).objectStore(STORE)));
    } finally {
      db.close();
    }
  };
  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    put: async (key, value) => { await run('readwrite', (s) => s.put(value, key)); },
    delete: async (key) => { await run('readwrite', (s) => s.delete(key)); },
  };
}

export interface SecretStore {
  /** Encrypt and persist the value, then read it back. True only when the stored copy decrypts to
   *  the same value: a caller may delete a plain copy only then. On false the value is kept in
   *  memory for this page load (see isEphemeral). */
  put(slot: SecretSlot, value: string): Promise<boolean>;
  /** The decrypted value, or null when none is stored or it does not decrypt. */
  get(slot: SecretSlot): Promise<string | null>;
  /** Delete the stored copy and the in-memory one. */
  clear(slot: SecretSlot): Promise<void>;
  /** True when the slot's value is only in memory: the next page load will not have it. */
  isEphemeral(slot: SecretSlot): boolean;
}

export function createSecretStore(
  getBackend: () => SecretBackend | null,
  subtle: SubtleCrypto | undefined = globalThis.crypto?.subtle,
  timeoutMs = 5000,
): SecretStore {
  // Session-only fallback when IndexedDB or WebCrypto is not usable (some private modes). Never a
  // plain persistent copy: that would undo the point of this module.
  const memory = new Map<SecretSlot, string>();
  let keyPromise: Promise<CryptoKey> | null = null;

  // Each backend call has a time limit. A storage that hangs (rather than fails) must not hold
  // the wallet restore, and the context's "Connecting" state, for ever: it fails like no storage.
  const backend = (): SecretBackend => {
    const b = getBackend();
    if (!b || !subtle) throw new Error('No secret backend');
    return {
      get: (key) => withTimeout(b.get(key), timeoutMs),
      put: (key, value) => withTimeout(b.put(key, value), timeoutMs),
      delete: (key) => withTimeout(b.delete(key), timeoutMs),
    };
  };

  // put, get and clear of one slot run in call order. A disconnect right after a connect calls
  // clear while the put still awaits IndexedDB; out of order, the put would land last and bring
  // the disconnected wallet back at the next load.
  const queues = new Map<SecretSlot, Promise<unknown>>();
  const inOrder = <T>(slot: SecretSlot, op: () => Promise<T>): Promise<T> => {
    const next = (queues.get(slot) ?? Promise.resolve()).then(op, op);
    queues.set(slot, next.catch(() => undefined));
    return next;
  };

  // The wrap key, made once per origin. `extractable: false` is the point: never relax it.
  // It is shared by both slots and never deleted, so clearing one slot cannot strand the other.
  const wrapKey = (b: SecretBackend): Promise<CryptoKey> => {
    if (!keyPromise) {
      keyPromise = (async () => {
        const existing = (await b.get(WRAP_KEY_ID)) as CryptoKey | undefined;
        if (existing) return existing;
        const key = await subtle!.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        await b.put(WRAP_KEY_ID, key);
        // Another tab may have stored its own key between the get and the put: read back the
        // winner, so this tab encrypts under the key that is on disk.
        return ((await b.get(WRAP_KEY_ID)) as CryptoKey | undefined) ?? key;
      })();
      keyPromise.catch(() => { keyPromise = null; });
    }
    return keyPromise;
  };

  const decrypt = async (b: SecretBackend, slot: SecretSlot, keyOnDisk = false): Promise<string | null> => {
    const sealed = (await b.get(slot)) as Sealed | undefined;
    if (!sealed || !sealed.iv || !sealed.ct) return null;
    const key = keyOnDisk ? ((await b.get(WRAP_KEY_ID)) as CryptoKey | undefined) : await wrapKey(b);
    if (!key) return null;
    const plain = await subtle!.decrypt({ name: 'AES-GCM', iv: sealed.iv as BufferSource }, key, sealed.ct);
    return new TextDecoder().decode(plain);
  };

  return {
    put: (slot, value) => inOrder(slot, async () => {
      memory.set(slot, value);
      try {
        const b = backend();
        const key = await wrapKey(b);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = await subtle!.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(value));
        await b.put(slot, { iv, ct } satisfies Sealed);
        // Read back with the key that is on disk, not the cached one: the next page load uses that.
        if ((await decrypt(b, slot, true)) !== value) {
          keyPromise = null;
          return false;
        }
        memory.delete(slot);
        return true;
      } catch {
        keyPromise = null;
        return false;
      }
    }),
    get: (slot) => inOrder(slot, async () => {
      const inMemory = memory.get(slot);
      if (inMemory !== undefined) return inMemory;
      try {
        // The key on disk, not a cached one: another tab may have made the first key at the same
        // moment, and the value on disk is under the key on disk.
        return await decrypt(backend(), slot, true);
      } catch {
        return null;
      }
    }),
    clear: (slot) => inOrder(slot, async () => {
      memory.delete(slot);
      try {
        await backend().delete(slot);
      } catch {
        /* nothing stored, or storage is gone: nothing to clear */
      }
    }),
    isEphemeral: (slot) => memory.has(slot),
  };
}

let browserBackend: SecretBackend | null = null;

/** The app's store: IndexedDB in the browser, nothing on the server. */
export const walletSecrets: SecretStore = createSecretStore(() => {
  if (typeof window === 'undefined') return null;
  if (!browserBackend) browserBackend = indexedDbBackend();
  return browserBackend;
});

export interface PlainStorage {
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

export type MigrationResult = 'none' | 'migrated' | 'dropped-invalid' | 'kept-plain';

/**
 * Move one plain localStorage value into an encrypted slot, then delete the plain copy. The plain
 * copy goes only after the encrypted one reads back equal, so a failure leaves the user connected
 * (the value stays where it was). It runs on every page load: an old tab or a cached old chunk can
 * write a plain value again, and a plain value found at load is the newer one, so it wins.
 * `valid` rejects a value that cannot be used (it is deleted, not stored).
 */
export async function migratePlainSecret(
  store: SecretStore,
  plain: PlainStorage,
  plainKey: string,
  slot: SecretSlot,
  valid: (value: string) => boolean = () => true,
): Promise<MigrationResult> {
  const value = plain.getItem(plainKey);
  if (value === null || value === '') return 'none';
  if (!valid(value)) {
    plain.removeItem(plainKey);
    return 'dropped-invalid';
  }
  if (!(await store.put(slot, value))) return 'kept-plain';
  plain.removeItem(plainKey);
  return 'migrated';
}
