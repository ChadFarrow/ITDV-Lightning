import { 
  SimplePool, 
  finalizeEvent, 
  generateSecretKey, 
  getPublicKey,
  nip04,
  type Event,
  type EventTemplate
} from 'nostr-tools';
import { onWalletDisconnected, setNwcServiceConnected } from '@/lib/bitcoin-connect-loader';
import { gaveUp } from '@/lib/boost-problems';

export interface NWCConnection {
  relay: string;
  walletPubkey: string;
  secret: Uint8Array;
  publicKey: string;
  allRelays?: string[];
}

export interface PaymentRequest {
  invoice: string;
  amount?: number;
  description?: string;
}

export interface PaymentResponse {
  preimage?: string;
  error?: string;
  /** With `error`: the wallet never said if it paid, so the sats may be gone. */
  unknown?: boolean;
}

/** What sendNWCRequest throws when the wallet gives no answer in time. */
const NO_RESPONSE = 'No response from wallet';

/** The wallet's own error for a payment. A wallet that gave up ("timeout") did not say if it paid. */
function paymentError(error: { message?: unknown } | string): Error {
  const message = typeof error === 'string' ? error : error.message;
  if (typeof message !== 'string' || !message) return new Error('Unknown error');
  return new Error(gaveUp(message) ? NO_RESPONSE : message);
}

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** NIP-47 wants one of the two. */
type LookupKey = { invoice: string } | { payment_hash: string };

export interface BalanceResponse {
  balance?: number;
  error?: string;
}

export class NWCService {
  private pool: SimplePool;
  private connection: NWCConnection | null = null;
  private relays: string[] = [];
  private isConnecting: boolean = false;
  private lastConnectionAttempt: number = 0;
  private isCashuWallet: boolean = false;
  private connectionCache: Map<string, { connection: NWCConnection, timestamp: number }> = new Map();

  /** The pause between two lookups of a payment that is still on its way. Tests set it to 0. */
  static lookupPauseMs = 5000;
  private static readonly MAX_LOOKUPS = 5;
  /** A lookup only reads, so a wallet that is there answers fast. A payment gets 20 s. */
  private static readonly LOOKUP_TIMEOUT_MS = 8000;

  constructor() {
    this.pool = new SimplePool();
  }

  /**
   * Detect if wallet is Cashu-based
   */
  private detectCashuWallet(connectionString: string, relay: string): boolean {
    // Check for cashu.me patterns
    if (relay.includes('cashu') || relay.includes('cashume')) {
      return true;
    }
    
    // Check connection string for Cashu indicators
    if (connectionString.includes('cashu') || connectionString.includes('mint')) {
      return true;
    }
    
    return false;
  }

  /**
   * Parse NWC connection string (nostr+walletconnect://...)
   */
  parseConnectionString(connectionString: string): NWCConnection {
    console.log('🔍 Parsing connection string');
    
    // Check cache first (valid for 10 minutes)
    const cached = this.connectionCache.get(connectionString);
    if (cached && Date.now() - cached.timestamp < 10 * 60 * 1000) {
      console.log('🚀 Using cached connection');
      return cached.connection;
    }
    
    // Clean up connection string (remove any whitespace/newlines)
    connectionString = connectionString.trim();
    
    let url: URL;
    try {
      url = new URL(connectionString);
    } catch (error) {
      console.error('Invalid URL format:', error);
      throw new Error('Invalid NWC connection string format. Please ensure it starts with nostr+walletconnect://');
    }
    
    if (!url.protocol.startsWith('nostr+walletconnect:')) {
      throw new Error('Invalid NWC connection string protocol. Expected nostr+walletconnect://');
    }

    const walletPubkey = url.hostname || url.pathname.replace('//', '');
    const params = new URLSearchParams(url.search);
    
    // Get all relay parameters (Cashu.me provides multiple)
    const relays = params.getAll('relay');
    const relay = relays[0] || params.get('relay'); // Use first relay as primary
    const secret = params.get('secret');
    
    console.log('🔍 Parsed params:', { 
      relay, 
      allRelays: relays,
      hasSecret: !!secret, // never log any part of the secret
      walletPubkey: walletPubkey ? walletPubkey.substring(0, 10) + '...' : null 
    });
    
    if (!relay) {
      throw new Error('Missing relay parameter in NWC connection string');
    }
    if (!secret) {
      throw new Error('Missing secret parameter in NWC connection string');
    }
    if (!walletPubkey) {
      throw new Error('Missing wallet pubkey in NWC connection string');
    }

    // Validate secret is hex
    if (!/^[0-9a-fA-F]+$/.test(secret)) {
      throw new Error('Invalid secret format - must be hexadecimal');
    }
    
    // Ensure secret is 64 hex chars (32 bytes)
    if (secret.length !== 64) {
      throw new Error(`Invalid secret length - expected 64 hex characters, got ${secret.length}`);
    }

    const secretKey = Uint8Array.from(
      secret.match(/.{1,2}/g)?.map(byte => parseInt(byte, 16)) || []
    );
    
    const connection = {
      relay,
      walletPubkey,
      secret: secretKey,
      publicKey: getPublicKey(secretKey),
      allRelays: relays
    };
    
    // Cache the connection
    this.connectionCache.set(connectionString, {
      connection,
      timestamp: Date.now()
    });
    
    return connection;
  }

  /**
   * Connect to a wallet using NWC connection string
   */
  async connect(connectionString: string): Promise<void> {
    try {
      console.log('🔌 Attempting to connect to NWC wallet...');
      this.connection = this.parseConnectionString(connectionString);
      // Use all available relays for better connectivity
      this.relays = this.connection.allRelays && this.connection.allRelays.length > 0 
        ? this.connection.allRelays 
        : [this.connection.relay];
      
      // Detect Cashu wallet and set flag
      this.isCashuWallet = this.detectCashuWallet(connectionString, this.connection.relay);
      if (this.isCashuWallet) {
        console.log('🥜 Detected Cashu wallet - keysend payments will be disabled');
      }
      
      console.log('📡 Using relays:', this.relays);
      
      // Test connection by fetching info with longer timeout for Cashu.me
      console.log('🔍 Testing connection by fetching wallet info...');
      const info = await this.getInfo();
      
      if (info.error) {
        console.error('❌ Failed to get wallet info:', info.error);
        throw new Error(`Failed to connect: ${info.error}`);
      }
      
      console.log('✅ Connected to NWC wallet:', info);
      // No copy is stored here. This used to write the string to plain localStorage
      // (`nwc_connection_string`); the caller that persists one uses the encrypted store
      // (lib/wallet-secret-store.ts, docs/wallet-storage.md).
      setNwcServiceConnected(true);
    } catch (error) {
      this.connection = null;
      this.relays = [];
      setNwcServiceConnected(false);
      console.error('❌ Connection failed:', error);
      throw error;
    }
  }

  /**
   * Disconnect from wallet
   */
  disconnect(): void {
    // Close the relays before the list is emptied (this closed an empty list before).
    this.pool.close(this.relays);
    this.connection = null;
    this.relays = [];
    this.isCashuWallet = false;
    this.connectionCache.clear();
    setNwcServiceConnected(false);
  }

  /**
   * Check if wallet is connected
   */
  isConnected(): boolean {
    return this.connection !== null;
  }

  /**
   * Check if connected wallet is Cashu-based
   */
  isCashu(): boolean {
    return this.isCashuWallet;
  }

  /**
   * Send NWC request
   */
  private async sendNWCRequest(method: string, params: any = {}, timeoutMs?: number): Promise<any> {
    if (!this.connection) {
      throw new Error('Not connected to wallet');
    }

    const request = {
      method,
      params
    };

    // Encrypt the request
    const encrypted = await nip04.encrypt(
      this.connection.secret,
      this.connection.walletPubkey,
      JSON.stringify(request)
    );

    // Create NWC event (kind 23194)
    const eventTemplate: EventTemplate = {
      kind: 23194,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['p', this.connection.walletPubkey]],
      content: encrypted
    };

    const event = finalizeEvent(eventTemplate, this.connection.secret);

    // Send event and wait for response
    const response = await this.waitForResponse(event, timeoutMs);
    
    if (!response) {
      throw new Error(NO_RESPONSE);
    }

    // Decrypt response
    const decrypted = await nip04.decrypt(
      this.connection.secret,
      this.connection.walletPubkey,
      response.content
    );

    return JSON.parse(decrypted);
  }

  /**
   * Wait for NWC response
   */
  private async waitForResponse(requestEvent: Event, timeoutMs?: number): Promise<Event | null> {
    if (!this.connection) return null;

    return new Promise((resolve) => {
      let responseReceived = false;
      let relayErrors = 0;
      const maxRelayErrors = this.relays.length * 2; // Allow some relay failures
      
      const sub = this.pool.subscribeMany(
        this.relays,
        {
          kinds: [23195], // NWC response kind
          authors: [this.connection!.walletPubkey],
          '#e': [requestEvent.id],
          since: requestEvent.created_at - 60 // Look back 60 seconds in case of timing issues
        },
        {
          onevent: (event) => {
            if (!responseReceived) {
              responseReceived = true;
              console.log('📥 Received NWC response from wallet');
              sub.close();
              resolve(event);
            }
          },
          oneose: () => {
            // Relay subscription established - only log for Cashu wallets if there are issues
          },
          onclose: (reason) => {
            relayErrors++;
            // Only log relay errors if we're having significant issues
            if (relayErrors > maxRelayErrors && !responseReceived) {
              console.warn('⚠️ Multiple relay connection issues, but continuing...');
            }
          }
        }
      );

      // Publish request with reduced logging for Cashu wallets
      if (this.isCashuWallet) {
        console.log('📤 Publishing NWC request to Cashu relays...');
      } else {
        console.log('📤 Publishing NWC request to relays:', this.relays);
      }
      
      const publishPromises = this.pool.publish(this.relays, requestEvent);
      
      // Handle publish failures gracefully
      publishPromises.forEach((promise, index) => {
        promise.catch((error) => {
          // Only log if we're not getting responses from any relay
          if (!responseReceived && relayErrors < maxRelayErrors) {
            console.warn(`📡 Relay ${this.relays[index]} publish failed:`, error.message);
          }
        });
      });

      // Aggressive timeout optimization for bridge operations
      const timeout = timeoutMs ?? (this.isCashuWallet ? 15000 : 20000); // Further reduced for faster bridge processing
      setTimeout(() => {
        if (!responseReceived) {
          sub.close();
          console.log(`⏱️ NWC request timed out after ${timeout/1000} seconds`);
          resolve(null);
        }
      }, timeout);
    });
  }

  /**
   * Get wallet info
   */
  async getInfo(): Promise<any> {
    try {
      return await this.sendNWCRequest('get_info');
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  /**
   * Get wallet balance
   */
  async getBalance(): Promise<BalanceResponse> {
    try {
      const response = await this.sendNWCRequest('get_balance');
      console.log('🔍 Full NWC balance response:', response);
      console.log('🔍 Balance value:', response.result?.balance, 'Type:', typeof response.result?.balance);
      return {
        balance: response.result?.balance
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  /**
   * The result of a payment request that threw. With no answer from the wallet, the payment
   * may still have gone out, or be on its way: ask the wallet before the row counts as
   * failed, because a listener who taps again would pay twice.
   */
  private async afterPaymentError(error: unknown, payment: () => Promise<LookupKey>): Promise<PaymentResponse> {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (message !== NO_RESPONSE) return { error: message };

    try {
      const key = await payment();
      for (let tries = 1; tries <= NWCService.MAX_LOOKUPS; tries++) {
        const { state, preimage } = await this.lookupInvoice(key);
        if (state === 'settled') return { preimage };
        if (state === 'failed') return { error: 'The wallet could not send this payment' };
        if (state !== 'pending' || tries === NWCService.MAX_LOOKUPS) break;
        await new Promise((resolve) => setTimeout(resolve, NWCService.lookupPauseMs));
      }
    } catch (lookupError) {
      console.warn('NWC lookup failed:', lookupError);
    }
    return { unknown: true, error: 'The wallet did not answer, so this may be paid. Look in the wallet before you send it again' };
  }

  /**
   * Pay a Lightning invoice
   */
  async payInvoice(invoice: string): Promise<PaymentResponse> {
    try {
      const response = await this.sendNWCRequest('pay_invoice', { invoice });
      
      if (response.error) throw paymentError(response.error);
      
      return {
        preimage: response.result?.preimage
      };
    } catch (error) {
      return this.afterPaymentError(error, async () => ({ invoice }));
    }
  }

  /**
   * Create a Lightning invoice
   */
  async makeInvoice(amount: number, description?: string): Promise<{ invoice?: string; payment_hash?: string; error?: string }> {
    try {
      const response = await this.sendNWCRequest('make_invoice', {
        amount,
        description
      });
      
      if (response.error) {
        return { error: response.error.message || response.error };
      }
      
      return {
        invoice: response.result?.invoice,
        payment_hash: response.result?.payment_hash
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  /**
   * Pay Lightning address by resolving to invoice first. The payee's server can take 30 s, so
   * `beforePay` runs after that: it throws when this row must not be paid any more.
   */
  async payLightningAddress(lnAddress: string, amount: number, comment?: string, beforePay?: () => void): Promise<PaymentResponse> {
    try {
      console.log(`🔗 NWC resolving Lightning address to invoice: ${lnAddress}`);
      
      const { LNURLService } = await import('./lnurl-service');
      const amountMillisats = amount * 1000; // Convert sats to millisats
      
      const invoice = await LNURLService.getPaymentInvoice(
        lnAddress,
        amountMillisats,
        comment
      );
      
      console.log(`💳 NWC got invoice for ${lnAddress}, paying via NWC`);
      beforePay?.();
      
      return await this.payInvoice(invoice);
    } catch (error) {
      console.error('❌ Lightning address payment failed:', error);
      return { error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  /**
   * Pay keysend (direct payment without invoice)
   */
  async payKeysend(pubkey: string, amount: number, tlvRecords?: any): Promise<PaymentResponse> {
    // Skip keysend for Cashu wallets as they don't support it
    if (this.isCashuWallet) {
      console.log('🥜 Skipping keysend payment - Cashu wallets do not support keysend');
      return { error: 'Keysend payments are not supported by Cashu wallets. Please use Lightning addresses or invoices instead.' };
    }

    // Our own preimage (the wallet makes one otherwise), so that its hash can look this payment up
    const preimage = crypto.getRandomValues(new Uint8Array(32));

    try {
      // Convert sats to msats for NWC (if not already in msats)
      const amountMsats = amount < 1000000 ? amount * 1000 : amount;
      
      // Only include TLV records if they are provided and not empty
      const paymentParams: any = {
        pubkey,
        amount: amountMsats,
        preimage: toHex(preimage)
      };
      
      if (tlvRecords && tlvRecords.length > 0) {
        paymentParams.tlv_records = tlvRecords;
        
        // Enhanced TLV debugging for Helipad compatibility
        console.log('🔍 NWC SERVICE - TLV Records Debug:');
        console.log('📊 TLV Record Count:', tlvRecords.length);
        
        tlvRecords.forEach((record: any, index: number) => {
          console.log(`📋 TLV Record ${index + 1}:`);
          console.log(`   Type: ${record.type}`);
          console.log(`   Value Length: ${record.value ? record.value.length : 0} chars`);
          
          // Decode and log the actual content for debugging
          if (record.value) {
            try {
              const decoded = Buffer.from(record.value, 'hex').toString('utf8');
              console.log(`   Decoded Content:`, decoded);
              
              // If it's JSON, parse and pretty print
              if (decoded.startsWith('{') || decoded.startsWith('[')) {
                try {
                  const parsed = JSON.parse(decoded);
                  console.log(`   Parsed JSON:`, JSON.stringify(parsed, null, 2));
                } catch (e) {
                  console.log(`   Raw Text:`, decoded);
                }
              } else {
                console.log(`   Raw Text:`, decoded);
              }
            } catch (e) {
              console.log(`   Raw Hex:`, record.value.substring(0, 100) + '...');
            }
          }
          console.log('   ─────────────────────');
        });
      }
      
      console.log('⚡ Sending keysend payment:', paymentParams);
      
      const response = await this.sendNWCRequest('pay_keysend', paymentParams);
      
      console.log('⚡ Keysend payment response:', response);
      
      if (response.error) {
        console.error('❌ Keysend payment error:', response.error);
        throw paymentError(response.error);
      }
      
      return {
        preimage: response.result?.preimage
      };
    } catch (error) {
      console.error('💥 Keysend payment exception:', error);
      return this.afterPaymentError(error, async () => ({
        payment_hash: toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', preimage)))
      }));
    }
  }

  /**
   * Look up an invoice or a payment (NIP-47 lookup_invoice). `state` is optional there, so
   * `settled_at` counts too. A preimage does not: a wallet knows that of a keysend from the start.
   */
  async lookupInvoice(key: LookupKey): Promise<{ state?: string; preimage?: string; error?: string }> {
    try {
      const response = await this.sendNWCRequest('lookup_invoice', key, NWCService.LOOKUP_TIMEOUT_MS);
      
      if (response.error) {
        return { error: response.error.message || response.error };
      }
      
      return {
        state: response.result?.settled_at ? 'settled' : response.result?.state,
        preimage: response.result?.preimage
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  /**
   * List transactions
   */
  async listTransactions(params?: { from?: number; until?: number; limit?: number }): Promise<any> {
    try {
      return await this.sendNWCRequest('list_transactions', params);
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }
}

// Singleton instance
let nwcService: NWCService | null = null;

export function getNWCService(): NWCService {
  if (!nwcService) {
    const service = new NWCService();
    nwcService = service;
    // No window global: one (`window.__nwcService`) handed the live connection, secret included,
    // to every script on the page. The context reads isNwcServiceConnected() instead, and a
    // wallet disconnect in Bitcoin Connect drops this connection too.
    onWalletDisconnected(() => service.disconnect());
  }
  return nwcService;
}