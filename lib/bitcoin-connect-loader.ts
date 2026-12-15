// The one way to load Bitcoin Connect. Read docs/wallet-storage.md before you change it.
//
// Bitcoin Connect keeps its connector config (with the NWC URL, a spending credential) in plain
// localStorage `bc:config`, and its boot code reads that key and connects AT MODULE LOAD, before
// init() runs. So the order here is fixed:
//   1. migrate a plain `bc:config` (and the app's old `nwc_connection_string`) into the encrypted
//      store (lib/wallet-secret-store.ts) and delete the plain copies;
//   2. import the module, whose boot then finds nothing to connect;
//   3. init({ persistConnection: false }), so the library never writes `bc:config` again;
//   4. connect with the decrypted config.
// It saves the config on every connect (also the `#nwc=` auto-connect) and deletes it only on a
// disconnect. A restore that fails (offline, relay down) keeps it, so a bad network moment does not
// forget the wallet.
//
// Never `import('@getalby/bitcoin-connect')` anywhere else: an import without this init writes the
// plain key again, and a plain copy left at import time connects twice. This module itself imports
// the library only dynamically, so the context can use it on every page without loading it.

import { walletSecrets, migratePlainSecret } from '@/lib/wallet-secret-store';
import { safeLocalStorage } from '@/lib/safe-storage';

type BitcoinConnect = typeof import('@getalby/bitcoin-connect');
export type ConnectorConfig = Parameters<BitcoinConnect['connect']>[0];

export const BC_PLAIN_KEY = 'bc:config';
export const NWC_PLAIN_KEY = 'nwc_connection_string';

export function parseConnectorConfig(raw: string | null | undefined): ConnectorConfig | null {
  if (!raw) return null;
  try {
    const config = JSON.parse(raw);
    return config && typeof config === 'object' && typeof config.connectorType === 'string' ? config : null;
  } catch {
    return null;
  }
}

// What the UI may read synchronously. `current` is the saved or live config; `connectorType` is the
// non-secret part the context checks.
let current: ConnectorConfig | null = null;
let lastSaved: string | null = null;
let nwcServiceConnected = false;
const disconnectListeners = new Set<() => void>();

/** The connector type of the saved or connected wallet ('nwc.generic', 'extension.generic', ...). */
export const currentConnectorType = (): string | null => current?.connectorType ?? null;
/** The saved or connected connector config: Bitcoin Connect's own copy may still be restoring. */
export const currentConnectorConfig = (): ConnectorConfig | null => current;

/** lib/nwc-service.ts reports its state here, so the context need not load nostr-tools. */
export const setNwcServiceConnected = (connected: boolean) => { nwcServiceConnected = connected; };
export const isNwcServiceConnected = () => nwcServiceConnected;

/** Called when the user disconnects the wallet: lib/nwc-service.ts drops its live connection. */
export function onWalletDisconnected(listener: () => void): () => void {
  disconnectListeners.add(listener);
  return () => disconnectListeners.delete(listener);
}

let saved: Promise<ConnectorConfig | null> | null = null;

/**
 * Migrate the plain copies (once per page load), then return the saved connector config. A value
 * that cannot be stored encrypted (no IndexedDB) stays where it was, so the user stays connected.
 */
export function readSavedWallet(): Promise<ConnectorConfig | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (!saved) {
    saved = (async () => {
      await migratePlainSecret(walletSecrets, safeLocalStorage, BC_PLAIN_KEY, 'bc-config', (v) => parseConnectorConfig(v) !== null);
      await migratePlainSecret(walletSecrets, safeLocalStorage, NWC_PLAIN_KEY, 'nwc');
      const raw = await walletSecrets.get('bc-config');
      // Bitcoin Connect loads only after this resolves (boot), so no connect or disconnect ran yet.
      lastSaved = raw;
      current = parseConnectorConfig(raw);
      return current;
    })();
  }
  return saved;
}

let loading: Promise<BitcoinConnect> | null = null;

/** Load, configure and restore Bitcoin Connect once per page load. */
export function loadBitcoinConnect(): Promise<BitcoinConnect> {
  if (!loading) {
    loading = boot();
    loading.catch(() => { loading = null; });
  }
  return loading;
}

async function boot(): Promise<BitcoinConnect> {
  const config = await readSavedWallet();
  // A plain copy that could not be moved: the library's boot connects with it, so this must not.
  const plainLeft = safeLocalStorage.getItem(BC_PLAIN_KEY) !== null;
  const bc = await import('@getalby/bitcoin-connect');
  bc.init({
    appName: 'ITDV Lightning',
    showBalance: false,
    persistConnection: false,
    // init() connects from a `#?nwc=` link unless a connect already runs. The library's own boot
    // restore used to start first and so blocked it; this loader restores after init(). Without
    // this, a link from anyone could replace a returning user's saved wallet: the faster connect
    // wins and onConnected saves it. A link works only when no wallet is saved (disconnect first).
    autoConnect: config === null,
  });
  let modalOpen = false;
  bc.onModalOpened(() => { modalOpen = true; });
  bc.onModalClosed(() => { modalOpen = false; });
  bc.onConnected(() => {
    const live = bc.getConnectorConfig();
    if (!live) return;
    current = live;
    // The public connect() always sends the dialog to its "Connected!" page, which closes itself
    // after 3 s; the library's own boot restore used "/start". So a connect while the dialog is
    // closed (the restore, the #nwc= link) resets it: closeModal() with no dialog open only clears
    // the route. Without it the first click after a page load shows "Connected!", not Disconnect.
    if (!modalOpen) bc.closeModal();
    const raw = JSON.stringify(live);
    if (raw !== lastSaved) {
      lastSaved = raw;
      void walletSecrets.put('bc-config', raw);
    }
    window.dispatchEvent(new Event('bc:connected'));
  });
  bc.onDisconnected(() => {
    current = null;
    lastSaved = null;
    void walletSecrets.clear('bc-config');
    // The app's NWC copy of the same URL: the user disconnected, so it goes too.
    void walletSecrets.clear('nwc');
    // A plain copy that the store could not take in (no IndexedDB or WebCrypto) goes too. The
    // library removes its own bc:config.
    safeLocalStorage.removeItem(NWC_PLAIN_KEY);
    safeLocalStorage.removeItem(BC_PLAIN_KEY);
    disconnectListeners.forEach((listener) => listener());
    window.dispatchEvent(new Event('bc:disconnected'));
  });
  if (config && !plainLeft && !bc.getConnectorConfig()) bc.connect(config);
  return bc;
}
