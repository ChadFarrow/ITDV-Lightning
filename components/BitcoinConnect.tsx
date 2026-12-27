'use client';

import { useEffect, useId, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Zap, Wallet, Loader2 } from 'lucide-react';
import { useBitcoinConnect } from '@/contexts/BitcoinConnectContext';
import { useBoostToNostr } from '@/hooks/useBoostToNostr';
import { useLightning } from '@/contexts/LightningContext';
import { currentConnectorConfig, loadBitcoinConnect } from '@/lib/bitcoin-connect-loader';
import { walletSecrets } from '@/lib/wallet-secret-store';
import { postToBoostBox } from '@/lib/boostbox-service';
import { boostProblemOf, boostProblemText, boostTextFor, fromWebln, NOT_SENT, type BoostProblem } from '@/lib/boost-problems';
import { boostRuns, boostTargetOf, isSameBoost, type BoostRun, type BoostTarget } from '@/lib/boost-runs';
import { toast } from '@/components/Toast';
import {
  appNameOf,
  buildBoostRecords,
  buildLnurlComment,
  customRecordOf,
  senderNameOf,
  toHexTlvRecords,
  TLV_BOOSTAGRAM,
  TLV_TIP_NOTE,
  type BoostMetadata,
} from '@/lib/boostagram';
import { whyNobodyIsPaid, type PaymentRecipient } from '@/lib/payment-recipients';
import { payAddressWithWebln, paySiteFee, siteFeeNote, type PayAddress } from '@/lib/site-fee';

declare global {
  namespace JSX {
    interface IntrinsicElements {
      'bc-button': any;
      'bc-balance': any;
    }
  }
}

export function BitcoinConnectWallet() {
  const [mounted, setMounted] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const { isLightningEnabled } = useLightning();

  useEffect(() => {
    // Only initialize Bitcoin Connect if Lightning is enabled
    if (!isLightningEnabled) {
      return;
    }
    let disposed = false;
    let cleanup: (() => void) | undefined;
    // Import Bitcoin Connect dynamically to avoid SSR issues
    const setUp = async () => {
      try {
        // The loader configures Bitcoin Connect (all connectors, no balance, no plain
        // localStorage copy) and restores the saved wallet: lib/bitcoin-connect-loader.ts.
        const bc = await loadBitcoinConnect();
        if (disposed) return;
        // The home page renders this twice (phone and desktop header, one hidden), and the hint
        // goes to document.body, so only the visible one shows it.
        const offModalOpened = bc.onModalOpened(() => setModalOpen(rootRef.current?.offsetParent != null));
        const offModalClosed = bc.onModalClosed(() => setModalOpen(false));
        
        setMounted(true);
        
        // Listen for connection events
        const handleConnected = () => {
          console.log('🔗 Bitcoin Connect wallet connected');
          setIsConnected(true);
        };
        
        const handleDisconnected = () => {
          console.log('🔗 Bitcoin Connect wallet disconnected');
          setIsConnected(false);
        };

        window.addEventListener('bc:connected', handleConnected);
        window.addEventListener('bc:disconnected', handleDisconnected);

        // Check initial connection state
        if ((window as any).webln?.enabled) {
          setIsConnected(true);
        }

        // Hide only balance elements, preserve connection status
        const hideBalanceElements = () => {
          setTimeout(() => {
            // Get all bc-button elements
            const bcButtons = document.querySelectorAll('bc-button');
            
            bcButtons.forEach(bcButton => {
              // Try to access shadow root if available
              const shadowRoot = (bcButton as any).shadowRoot;
              if (shadowRoot) {
                // Hide only balance elements in shadow DOM
                const shadowElements = shadowRoot.querySelectorAll('*');
                shadowElements.forEach((el: any) => {
                  const text = el.textContent || '';
                  // Only hide if it contains balance numbers, not general connection text
                  if (text.match(/\d+[,\d]*\s*(sats?|sat)/i)) {
                    el.style.display = 'none';
                    el.style.visibility = 'hidden';
                  }
                });
              }
              
              // Check regular DOM elements - preserve connection status
              const allElements = (bcButton as unknown as HTMLElement).querySelectorAll('*');
              allElements.forEach(el => {
                const text = el.textContent || '';
                // Only hide balance numbers, preserve "Connected", "Disconnected" etc
                if (text.match(/^\d+[,\d]*\s*(sats?|sat)$/i)) {
                  (el as HTMLElement).style.display = 'none';
                  (el as HTMLElement).style.visibility = 'hidden';
                }
              });
            });
            
            // Only hide specific bc-balance elements
            const balanceElements = document.querySelectorAll('bc-balance');
            balanceElements.forEach(el => {
              (el as unknown as HTMLElement).style.display = 'none';
              (el as unknown as HTMLElement).style.visibility = 'hidden';
            });
          }, 500);
        };

        // Run balance hiding less frequently to avoid interfering with connection status
        const hideInterval = setInterval(hideBalanceElements, 3000);
        hideBalanceElements(); // Run once initially

        cleanup = () => {
          offModalOpened();
          offModalClosed();
          window.removeEventListener('bc:connected', handleConnected);
          window.removeEventListener('bc:disconnected', handleDisconnected);
          clearInterval(hideInterval);
        };
      } catch (error) {
        console.error('Failed to load Bitcoin Connect:', error);
      }
    };

    setUp();
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [isLightningEnabled]);

  // Don't render anything if Lightning is disabled
  if (!isLightningEnabled) {
    return null;
  }

  if (!mounted) {
    return (
      <div className="flex items-center gap-2 px-3 py-2 bg-gray-800 rounded-lg animate-pulse">
        <Zap className="w-4 h-4 text-yellow-500" />
        <span className="text-sm text-gray-400">Loading...</span>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="flex items-center gap-2">
      {/* Standard Bitcoin Connect button */}
      <bc-button 
        disable-balance="true"
        hide-balance="true"
        show-balance="false"
        style={{
          '--bc-color-brand': '#eab308',
          '--bc-color-brand-dark': '#ca8a04',
          '--bc-show-balance': 'none',
          '--bc-balance-display': 'none',
        }}
      />
      {/* Security review 2026-12-15, item 7: the connect dialog had no word on limits. Shown above
          the Bitcoin Connect dialog (its z-index is 21000) while it is open. */}
      {modalOpen && typeof document !== 'undefined' && createPortal(
        <p
          role="note"
          className="fixed top-[max(1rem,env(safe-area-inset-top))] inset-x-4 z-[21001] mx-auto max-w-md rounded-lg bg-gray-900/95 border border-yellow-500/40 px-4 py-2 text-center text-sm text-gray-100 shadow-lg pointer-events-none"
        >
          Tip: give this site a small budget in your wallet&apos;s connection settings. You can revoke the connection there at any time.
        </p>,
        document.body
      )}
    </div>
  );
}

const sentAt = (run: BoostRun) => new Date(run.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });

type PaymentSuccess = (response: any, problem?: string) => void;

// The boost windows on the page, each with what it shows now. A result goes to the windows of its
// own boost: the page's onSuccess closes whatever window is open, so the window that started the
// payment must not get it when it is closed, or when it shows the next song (Now Playing).
const openWindows: Array<{ current: { target: BoostTarget; onSuccess?: PaymentSuccess } }> = [];

export function BitcoinConnectPayment({ 
  amount = 1000, 
  description = 'Support the creator',
  onSuccess,
  onError,
  className = '',
  recipients,
  enableBoosts = false,
  boostMetadata
}: {
  amount?: number;
  description?: string;
  /** `problem`: some rows have no confirmed payment. This component already shows the text. */
  onSuccess?: PaymentSuccess;
  /** This component already shows the error. */
  onError?: (error: string) => void;
  className?: string;
  /** Who the boost pays. Nobody: there is no Send, and a line says why. */
  recipients?: PaymentRecipient[];
  enableBoosts?: boolean;
  boostMetadata?: BoostMetadata;
}) {
  const [mounted, setMounted] = useState(false);
  const { isConnected, isInitializing } = useBitcoinConnect();
  const { isLightningEnabled } = useLightning();

  // The boost of this song or album that has no result yet, also one that another window, another
  // tab or the page before a reload sent (lib/boost-runs.ts). While there is one, no Send.
  const target = boostTargetOf(boostMetadata, description);
  const { album, guid, title } = target;
  const [run, setRun] = useState<BoostRun | null>(null);
  useEffect(() => {
    const read = () => setRun(boostRuns.find({ album, guid, title }));
    read();
    return boostRuns.subscribe(read);
  }, [album, guid, title]);
  const loading = !!run && !run.unanswered;
  const nobody = whyNobodyIsPaid(amount, recipients);
  const sendNoteId = useId();

  const windowRef = useRef({ target, onSuccess });
  windowRef.current = { target, onSuccess };
  useEffect(() => {
    openWindows.push(windowRef);
    return () => { openWindows.splice(openWindows.indexOf(windowRef), 1); };
  }, []);

  // Send and "I looked in my wallet" take each other's place under the finger, by a tap or by a result
  // that comes in. A tap that was meant for the old button must not send, and must not put away a
  // boost that the listener did not read about
  const button = !run ? 'send' : run.unanswered ? 'looked' : 'running';
  const shownRef = useRef({ button, since: 0 });
  if (shownRef.current.button !== button) shownRef.current = { button, since: Date.now() };
  const justSwapped = () => Date.now() - shownRef.current.since < 1000;
  const putAway = () => {
    if (run && !justSwapped()) boostRuns.forget(run.id);
  };

  // Debug: Log when isConnected state changes
  useEffect(() => {
    console.log('🔗 BitcoinConnectPayment - isConnected state changed:', isConnected);
  }, [isConnected]);

  // Force re-render when connection state changes to eliminate React rendering delays
  const [renderKey, setRenderKey] = useState(0);
  useEffect(() => {
    setRenderKey(prev => prev + 1);
  }, [isConnected]);
  
  // Initialize Nostr boost system if boosts are enabled
  const { postBoost, generateKeys, publicKey } = useBoostToNostr({ 
    autoGenerateKeys: enableBoosts && typeof window !== 'undefined'
  });


  // The records for one keysend to one split recipient, as UTF-8 text keyed by TLV type:
  // the shape WebLN keysend takes. NWC wants hex, so those paths wrap this in
  // toHexTlvRecords. lib/boostagram.ts builds them for the manual and the auto boost.
  const createBoostRecords = (recipientData: PaymentRecipient, recipientAmount: number): Record<number, string> => {
    const recipientName = recipientData.name || 'Recipient';
    const ownRecord = customRecordOf(recipientData);
    if (boostMetadata) {
      const records = buildBoostRecords(boostMetadata, {
        action: 'boost',
        amountSats: recipientAmount,
        totalSats: amount,
        recipientName,
      });
      console.log('🔍 HELIPAD DEBUG - Exact TLV 7629169 data being sent:');
      console.log(records[TLV_BOOSTAGRAM]);
      return { ...records, ...ownRecord };
    }

    // Fallback for non-boost payments - simple message
    const records: Record<number, string> = {};
    records[TLV_TIP_NOTE] = `${description} - ${recipientName}`;
    return { ...records, ...ownRecord };
  };

  useEffect(() => {
    // Only load Bitcoin Connect if Lightning is enabled
    if (!isLightningEnabled) {
      return;
    }
    
    const setUp = async () => {
      try {
        await loadBitcoinConnect();
        setMounted(true);
      } catch (error) {
        console.error('Failed to load Bitcoin Connect:', error);
      }
    };

    setUp();
  }, [isLightningEnabled]);

  // Helper function to create Nostr boost notes after successful payments
  const handleBoostCreation = async (paymentResults: any[], totalAmount: number) => {
    try {
      console.log('🔍 Boost creation conditions check:', {
        enableBoosts: !!enableBoosts,
        boostMetadata: !!boostMetadata,
        publicKey: !!publicKey,
        postBoost: !!postBoost
      });
      
      if (!enableBoosts || !boostMetadata || !publicKey) {
        console.log('❌ Boost creation blocked - missing required conditions');
        return;
      }

      console.log('🎵 Creating Nostr boost note for successful payments...');
      console.log('🔍 Raw boostMetadata received:', JSON.stringify(boostMetadata, null, 2));
      console.log('🔍 boostMetadata keys:', Object.keys(boostMetadata || {}));
      console.log('🔍 boostMetadata values:', {
        itemGuid: boostMetadata?.itemGuid,
        podcastFeedGuid: boostMetadata?.podcastFeedGuid,
        podcastGuid: boostMetadata?.podcastGuid,
        publisherGuid: boostMetadata?.publisherGuid
      });
      
      // Use the intended amount rather than actual amount paid
      // This shows what the user intended to boost, not just what succeeded
      
      // Create boost note using the Nostr boost system
      if (!postBoost) {
        console.warn('⚠️ postBoost function not available');
        return;
      }
      
      // Create boost with intended amount and metadata
      // Map boostMetadata to TrackMetadata format using correct property names
      const trackMetadata = {
        title: boostMetadata.title,
        artist: boostMetadata.artist,
        album: boostMetadata.album,
        url: boostMetadata.url,
        imageUrl: boostMetadata.imageUrl,
        // The note names the sender and the app with the strings the payment
        // carried (pc20-boost-notes.md rules 1 and 7), defaults included.
        senderName: senderNameOf(boostMetadata),
        appName: appNameOf(boostMetadata),
        // An album boost's metadata holds track 1's item GUID; the note's item tag
        // would then say track 1 was boosted.
        guid: boostMetadata.boostsAlbum ? undefined : boostMetadata.itemGuid,
        podcastGuid: boostMetadata.podcastGuid,
        feedGuid: boostMetadata.podcastFeedGuid, // Map podcastFeedGuid to feedGuid
        feedUrl: boostMetadata.feedUrl,
        publisherGuid: boostMetadata.publisherGuid,
        publisherUrl: boostMetadata.publisherUrl
      };
      
      console.log('🔍 Mapped trackMetadata:', JSON.stringify(trackMetadata, null, 2));
      
      const boostResult = await postBoost(
        totalAmount, 
        trackMetadata,
        boostMetadata.message // Pass custom message as comment
      );
      
      if (boostResult.success) {
        console.log('✅ Nostr boost note created:', boostResult.eventId);
        console.log('📝 Boost note published to Nostr with podcast metadata');
      } else {
        console.warn('⚠️ Failed to create boost note:', boostResult.error);
      }
    } catch (error) {
      console.warn('⚠️ Failed to create boost note:', error);
    }

    // Post to BoostBox (fire-and-forget)
    if (boostMetadata) {
      postToBoostBox(totalAmount, boostMetadata).catch(err =>
        console.warn('BoostBox post failed:', err)
      );
    }
  };

  const handlePayment = async () => {
    if (justSwapped() || !recipients || nobody) return;
    // Remembered before anything else happens. A boost with no result yet: show it, send nothing
    const started = boostRuns.start(target, amount);
    if (!started) {
      setRun(boostRuns.find(target));
      return;
    }
    // A row can wait a minute for its turn or for the payee's server. Meanwhile the listener can put
    // this boost away and send a new one, which pays the same rows: then this one sends no more
    const mustStillSend = () => {
      if (!boostRuns.maySend(started.id)) throw new Error(NOT_SENT);
    };
    
    // Use enhanced detection logic similar to context
    const weblnExists = !!(window as any).webln;
    const weblnEnabled = weblnExists && !!(window as any).webln?.enabled;
    const hasWeblnMethods = weblnExists && (
      typeof (window as any).webln?.makeInvoice === 'function' ||
      typeof (window as any).webln?.sendPayment === 'function' ||
      typeof (window as any).webln?.keysend === 'function'
    );
    const weblnAvailable = weblnEnabled || hasWeblnMethods;
    
    console.log('🔌 Bitcoin Connect payment attempt:', {
      isConnected,
      weblnExists,
      weblnEnabled,
      hasWeblnMethods,
      weblnAvailable,
      amount,
      recipientCount: recipients.length
    });
    
    const results: any[] = [];
    const problems: BoostProblem[] = [];
    let failure: string | undefined;
    let payAddress: PayAddress | undefined; // for the site fee: the wallet that paid the boost
    try {
      const webln = (window as any).webln;
      
      const paymentsToMake = recipients;
      console.log(`⚡ Processing payments to ${paymentsToMake.length} recipients:`, paymentsToMake);
      
      // Calculate total split value for proportional payments
      const totalSplit = paymentsToMake.reduce((sum, r) => sum + r.split, 0);
      
      // Check Bitcoin Connect's preferred connection method. The config is Bitcoin Connect's live
      // copy, or the saved one while it still restores: it is no longer in plain localStorage
      // (`bc:config`), see docs/wallet-storage.md.
      let bcConnectorType: string | null = null;
      let nwcConnectionString: string | null = null;
      try {
        const bc = await loadBitcoinConnect();
        const bcConfig = bc.getConnectorConfig() ?? currentConnectorConfig();
        bcConnectorType = bcConfig?.connectorType ?? null;
        nwcConnectionString = bcConfig?.nwcUrl ?? null;
      } catch (error) {
        console.warn('Failed to read the Bitcoin Connect config:', error);
      }
      
      // Fallback: the app's own NWC string (encrypted; it was plain `nwc_connection_string`)
      if (!nwcConnectionString) {
        nwcConnectionString = await walletSecrets.get('nwc');
      }
      
      console.log(`🔍 Bitcoin Connect state - connectorType: "${bcConnectorType}", NWC URL exists: ${!!nwcConnectionString}`);
      
      // Respect Bitcoin Connect's connector choice
      let shouldUseNWC = false;
      let nwcService = null;
      
      // Check if this is a Cashu wallet early
      const isCashuWallet = bcConnectorType === 'nwc.cashume' || 
                           bcConnectorType === 'nwc.cashu' ||
                           (nwcConnectionString && (nwcConnectionString.includes('cashu') || nwcConnectionString.includes('mint')));
      
      if (isCashuWallet) {
        console.log('🥜 Cashu wallet detected - keysend payments will be filtered out');
      }

      // If user selected NWC in Bitcoin Connect, prioritize that
      if (bcConnectorType === 'nwc.generic' || bcConnectorType === 'nwc' || bcConnectorType === 'nwc.cashume' || bcConnectorType === 'nwc.cashu' || (bcConnectorType && nwcConnectionString)) {
        try {
          const { getNWCService } = await import('../lib/nwc-service');
          nwcService = getNWCService();
          
          if (nwcConnectionString && !nwcService.isConnected()) {
            await nwcService.connect(nwcConnectionString);
          }
          
          shouldUseNWC = nwcService.isConnected();
          console.log(`🔍 NWC connection attempt: ${shouldUseNWC ? 'successful' : 'failed'}`);
        } catch (error) {
          console.warn('NWC service failed:', error);
          shouldUseNWC = false;
        }
      }
      
      // Analyze recipients to determine optimal payment method
      const nodeRecipients = paymentsToMake.filter(r => r.type === 'node' || (r.address && r.address.length === 66 && !r.address.includes('@')));
      const lnAddressRecipients = paymentsToMake.filter(r => r.type === 'lnaddress' || (r.address && r.address.includes('@')));
      
      console.log(`🔍 Recipient analysis: ${nodeRecipients.length} keysend, ${lnAddressRecipients.length} Lightning addresses`);
      
      // Comprehensive automatic routing: analyze all scenarios
      let useNWC = shouldUseNWC;
      let routingReason = 'default preference';
      
      // 🎯 PRIORITY: WebLN for Helipad compatibility
      // Direct WebLN (browser extensions like Alby) provides the best compatibility
      // with podcast apps like Helipad that monitor specific Lightning nodes
      // Also with addresses only. The site fee was a keysend until 2026-12-19, so this was always the way
      if (weblnAvailable) {
        console.log('🧠 Smart routing: WebLN available → Prioritizing for podcast compatibility (Helipad)');
        useNWC = false;
        routingReason = 'WebLN keysend ensures Helipad compatibility';
      } else if (shouldUseNWC && isCashuWallet) {
        // CASHU WALLET SCENARIOS
        if (nodeRecipients.length > 0 && lnAddressRecipients.length > 0) {
          // Mixed recipients: keysend + Lightning addresses
          if (weblnAvailable) {
            console.log('🧠 Smart routing: Cashu + mixed recipients → WebLN handles all payment types');
            useNWC = false;
            routingReason = 'WebLN handles all payment types natively';
          } else {
            console.log('🧠 Smart routing: Cashu + mixed recipients → Partial payments only');
            useNWC = true;
            routingReason = 'only Lightning addresses will succeed';
          }
        } else if (nodeRecipients.length > 0) {
          // Only keysend recipients
          if (weblnAvailable) {
            console.log('🧠 Smart routing: Cashu + keysend only → WebLN supports keysend');
            useNWC = false;
            routingReason = 'WebLN supports keysend natively';
          } else {
            console.log('🧠 Smart routing: Cashu + keysend only → No viable method available');
            useNWC = false;
            routingReason = 'Cashu wallets cannot send keysend';
          }
        } else {
          // Only Lightning addresses
          console.log('🧠 Smart routing: Cashu + Lightning addresses only → Perfect match');
          useNWC = true;
          routingReason = 'Cashu excels at Lightning address payments';
        }
      } else if (shouldUseNWC && !isCashuWallet) {
        // NON-CASHU NWC WALLET SCENARIOS
        if (nodeRecipients.length > 0) {
          console.log('🧠 Smart routing: NWC wallet + keysend → Checking native support');
          useNWC = true;
          routingReason = 'NWC wallet should support keysend natively';
        } else {
          console.log('🧠 Smart routing: NWC wallet + Lightning addresses → Optimal');
          useNWC = true;
          routingReason = 'Lightning addresses work perfectly with NWC';
        }
      } else if (weblnAvailable) {
        // WEBLN ONLY SCENARIOS
        console.log('🧠 Smart routing: WebLN available → Universal compatibility');
        useNWC = false;
        routingReason = 'WebLN supports all payment types natively';
      } else {
        // NO WALLET AVAILABLE
        console.log('🧠 Smart routing: No wallet available → Will prompt for connection');
        useNWC = false;
        routingReason = 'no wallet connected';
      }
      
      console.log(`🔍 Payment method selection: BC connector: "${bcConnectorType}", Use NWC: ${useNWC}, WebLN available: ${weblnAvailable}, Reason: ${routingReason}`);
      
      // Use the smart routing decision
      if (useNWC && nwcService) {
        console.log(`⚡ Bitcoin Connect using NWC (prioritized): ${amount} sats split among recipients`);
        payAddress = (address, sats, comment) => nwcService.payLightningAddress(address, sats, comment);

        // Process payments
        const paymentPromises = paymentsToMake.map(async (recipientData) => {
          // Calculate proportional amount based on split
          const recipientAmount = Math.floor((amount * recipientData.split) / totalSplit);
          
          if (recipientAmount <= 0) {
            console.log(`⏭️ Skipping ${recipientData.name || recipientData.address} - calculated amount is 0 sats`);
            return null;
          }
          
          console.log(`⚡ NWC sending ${recipientAmount} sats to ${recipientData.name || recipientData.address.slice(0, 10)}... (${recipientData.split}/${totalSplit} split)`);
          
          try {
            mustStillSend();
            let response;
            
            // Handle different payment types for NWC
            if (recipientData.type === 'lnaddress' || (recipientData.address && recipientData.address.includes('@'))) {
              // For Lightning addresses, resolve to invoice and pay
              console.log(`🔗 NWC resolving Lightning address: ${recipientData.address}`);
              const comment = buildLnurlComment(description, boostMetadata);
              
              response = await nwcService.payLightningAddress(
                recipientData.address,
                recipientAmount,
                comment,
                mustStillSend
              );
            } else {
              // For node public keys, use keysend with TLV records
              console.log(`⚡ NWC sending keysend to node: ${recipientData.address}`);
              const tlvRecords = toHexTlvRecords(createBoostRecords(recipientData, recipientAmount));

              // Direct keysend payment
              console.log('⚡ Using direct keysend payment');
              response = await nwcService.payKeysend(
                recipientData.address,
                recipientAmount,
                tlvRecords
              );
            }
            
            if (response.error) {
              throw { message: response.error, unknown: response.unknown };
            } else {
              console.log(`✅ NWC payment to ${recipientData.name || recipientData.address} successful:`, response);
              return { recipient: recipientData.name || recipientData.address, amount: recipientAmount, response };
            }
          } catch (paymentError) {
            console.error(`❌ NWC payment to ${recipientData.name || recipientData.address} failed:`, paymentError);
            throw paymentError;
          }
        });
        
        // Process all payments in parallel for maximum speed
        console.log('⚡ Processing direct payments in parallel');

        const paymentResults = await Promise.allSettled(paymentPromises);

        paymentResults.forEach((result, index) => {
          if (result.status === 'fulfilled' && result.value) {
            results.push(result.value);
          } else if (result.status === 'rejected') {
            problems.push(boostProblemOf(paymentsToMake[index], result.reason));
          }
        });
        
      } else if (weblnAvailable && webln.keysend) {
        console.log(`⚡ Bitcoin Connect WebLN keysend: ${amount} sats split among recipients for "${description}"`);
        payAddress = payAddressWithWebln(webln);
        
        // Separate recipients by type: node keys vs Lightning addresses
        const nodeRecipients = paymentsToMake.filter(r => r.type === 'node' || (r.address && r.address.length === 66 && !r.address.includes('@')));
        const lnAddressRecipients = paymentsToMake.filter(r => r.type === 'lnaddress' || (r.address && r.address.includes('@')));
        
        console.log(`🔍 Payment types: ${nodeRecipients.length} node keysend, ${lnAddressRecipients.length} Lightning addresses`);
        
        // Process all payments in parallel for speed
        const paymentPromises = paymentsToMake.map(async (recipientData) => {
          // Calculate proportional amount based on split
          const recipientAmount = Math.floor((amount * recipientData.split) / totalSplit);
          
          if (recipientAmount <= 0) {
            console.log(`⏭️ Skipping ${recipientData.name || recipientData.address} - calculated amount is 0 sats`);
            return null;
          }
          
          console.log(`⚡ Sending ${recipientAmount} sats to ${recipientData.name || recipientData.address.slice(0, 10)}... (${recipientData.split}/${totalSplit} split)`);
          
          try {
            mustStillSend();
            // Handle different payment types
            if (recipientData.type === 'node' || (recipientData.address && recipientData.address.length === 66 && !recipientData.address.includes('@'))) {
              // Use keysend for node public keys
              const customRecords = createBoostRecords(recipientData, recipientAmount);
              
              // DEBUG: Log WebLN keysend data for Sovereign Feeds
              if (recipientData.name === 'Sovereign Feeds') {
                console.log('🔍 WEBLN SOVEREIGN FEEDS DEBUG:', {
                  recipient: recipientData.name,
                  pubkey: recipientData.address,
                  amount: recipientAmount,
                  customRecordKeys: Object.keys(customRecords),
                  customRecordsData: Object.fromEntries(
                    Object.entries(customRecords).map(([key, value]) => [
                      key,
                      {
                        length: value.length,
                        decoded: (() => {
                          try {
                            return JSON.parse(Buffer.from(value, 'hex').toString('utf8'));
                          } catch {
                            return Buffer.from(value, 'hex').toString('utf8');
                          }
                        })()
                      }
                    ])
                  )
                });
              }
              
              const response = await fromWebln(webln.keysend({
                destination: recipientData.address,
                amount: recipientAmount, // Send in sats - Alby might expect sats not millisats
                customRecords
              }));
              
              console.log(`💰 Payment sent: ${recipientAmount} sats to ${recipientData.address}`);
              console.log(`✅ Payment to ${recipientData.name || recipientData.address} successful:`, response);
              return { recipient: recipientData.name || recipientData.address, amount: recipientAmount, response };
              
            } else if (recipientData.type === 'lnaddress' || (recipientData.address && recipientData.address.includes('@'))) {
              // For Lightning addresses, resolve to an invoice first, then pay
              console.log(`🔗 Resolving Lightning address to invoice: ${recipientData.address}`);
              
              const { LNURLService } = await import('../lib/lnurl-service');
              const amountMillisats = recipientAmount * 1000; // Convert sats to millisats
              const comment = buildLnurlComment(description, boostMetadata);
              
              const invoice = await LNURLService.getPaymentInvoice(
                recipientData.address,
                amountMillisats,
                comment
              );
              
              console.log(`💳 Got invoice for ${recipientData.address}, paying with WebLN`);
              
              mustStillSend();
              const response = await fromWebln(webln.sendPayment(invoice));
              
              console.log(`💰 Payment sent: ${recipientAmount} sats to ${recipientData.address}`);
              console.log(`✅ Payment to ${recipientData.name || recipientData.address} successful:`, response);
              return { recipient: recipientData.name || recipientData.address, amount: recipientAmount, response };
              
            } else {
              throw new Error(`Unknown recipient type for ${recipientData.address}`);
            }
          } catch (paymentError) {
            console.error(`❌ Payment to ${recipientData.name || recipientData.address} failed:`, paymentError);
            throw paymentError;
          }
        });
        
        // Wait for all payments to complete (in parallel)
        const paymentResults = await Promise.allSettled(paymentPromises);
        
        paymentResults.forEach((result, index) => {
          if (result.status === 'fulfilled' && result.value) {
            results.push(result.value);
          } else if (result.status === 'rejected') {
            problems.push(boostProblemOf(paymentsToMake[index], result.reason));
          }
        });
      } else {
        // Fallback: Use NWC service for real payments
        console.log(`⚡ Bitcoin Connect using NWC backend: ${amount} sats split among recipients`);
        
        // Import NWC service dynamically to avoid circular dependencies
        const { getNWCService } = await import('../lib/nwc-service');
        const nwcService = getNWCService();
        
        if (nwcService.isConnected()) {
          payAddress = (address, sats, comment) => nwcService.payLightningAddress(address, sats, comment);
          for (const recipientData of paymentsToMake) {
            // Calculate proportional amount based on split
            const recipientAmount = Math.floor((amount * recipientData.split) / totalSplit);
            
            if (recipientAmount > 0) {
              console.log(`⚡ Sending ${recipientAmount} sats to ${recipientData.name || recipientData.address.slice(0, 10)}... (${recipientData.split}/${totalSplit} split)`);
              
              try {
                mustStillSend();
                let response;
                
                // Handle different payment types for NWC
                if (recipientData.type === 'lnaddress' || (recipientData.address && recipientData.address.includes('@'))) {
                  // For Lightning addresses, resolve to invoice and pay
                  console.log(`🔗 NWC fallback resolving Lightning address: ${recipientData.address}`);
                  const comment = buildLnurlComment(description, boostMetadata);
                  
                  response = await nwcService.payLightningAddress(
                    recipientData.address,
                    recipientAmount,
                    comment,
                    mustStillSend
                  );
                } else {
                  // For node public keys, use keysend with TLV records
                  console.log(`⚡ NWC fallback sending keysend to node: ${recipientData.address}`);
                  const tlvRecords = toHexTlvRecords(createBoostRecords(recipientData, recipientAmount));

                  // Direct keysend payment
                  console.log('⚡ Using direct keysend payment (fallback)');
                  response = await nwcService.payKeysend(
                    recipientData.address,
                    recipientAmount,
                    tlvRecords
                  );
                }
                
                if (response.error) {
                  console.error(`❌ Payment to ${recipientData.name || recipientData.address} failed:`, response.error);
                  problems.push(boostProblemOf(recipientData, { message: response.error, unknown: response.unknown }));
                } else {
                  console.log(`✅ Payment to ${recipientData.name || recipientData.address} successful:`, response);
                  results.push({ recipient: recipientData.name || recipientData.address, amount: recipientAmount, response });
                }
              } catch (paymentError) {
                console.error(`❌ Payment to ${recipientData.name || recipientData.address} threw error:`, paymentError);
                problems.push(boostProblemOf(recipientData, paymentError));
              }
            } else {
              console.log(`⏭️ Skipping ${recipientData.name || recipientData.address} - calculated amount is 0 sats`);
            }
          }
        } else {
          throw new Error('No wallet connection available');
        }
      }
      
    } catch (error) {
      // Thrown before any row was paid: no wallet, for example. A row's own error is in `problems`.
      console.error('Payment failed:', error);
      failure = error instanceof Error ? error.message : 'Payment failed';
    }

    // The wallet's part is over. The listener hears it now: the note and BoostBox have no time
    // limit, and must not make a paid boost look like one that still runs.
    const wanted = boostRuns.maySend(started.id); // false: the listener put it away, here or in another tab
    const tracked = boostRuns.finish(started.id, problems.some((p) => p.mayBePaid));
    const windows = tracked ? openWindows.filter((w) => isSameBoost(w.current.target, target)) : [];
    const text = (message: string) => (windows.length > 0 ? message : boostTextFor(title, message));

    if (results.length > 0) {
      // A boost that the listener put away hands the wallet nothing more
      if (wanted && payAddress) void paySiteFee(payAddress);
      const problem = problems.length > 0 ? boostProblemText(results.length, problems) : undefined;
      if (problem) toast.warning(text(problem), 0); // 0: it stays until the listener closes it
      else if (windows.length === 0) toast.success(text(`${started.sats} sats sent.`), 0);
      windows.forEach((w) => w.current.onSuccess?.(results, problem));
      if (enableBoosts && boostMetadata) void handleBoostCreation(results, amount);
    } else if (failure || problems.length > 0) {
      const message = failure || boostProblemText(0, problems);
      toast.error(text(message), 0);
      onError?.(message);
    }
  };

  // Don't render anything if Lightning is disabled
  if (!isLightningEnabled) {
    return null;
  }

  if (!mounted) {
    return (
      <button className={`flex items-center gap-2 px-4 py-2 bg-yellow-500/50 text-black font-semibold rounded-lg animate-pulse ${className}`}>
        Loading...
      </button>
    );
  }

  return (
    <>
      <style jsx>{`
        @keyframes bounce-dot {
          0%, 80%, 100% {
            transform: translateY(0);
            opacity: 0.5;
          }
          40% {
            transform: translateY(-4px);
            opacity: 1;
          }
        }
        .dot-1 {
          animation: bounce-dot 1.4s ease-in-out infinite;
          animation-delay: 0s;
        }
        .dot-2 {
          animation: bounce-dot 1.4s ease-in-out infinite;
          animation-delay: 0.2s;
        }
        .dot-3 {
          animation: bounce-dot 1.4s ease-in-out infinite;
          animation-delay: 0.4s;
        }
      `}</style>
      {/* Always there: a screen reader does not read a live region that comes with its text */}
      <div role="status">{run && (
        <p className={`mt-4 mb-4 text-sm ${run.unanswered ? 'rounded-lg border border-yellow-500/40 bg-yellow-500/10 p-3 text-yellow-100' : 'text-gray-300'}`}>
          {run.unanswered
            ? `No full confirmation for your boost of ${run.sats} sats (${sentAt(run)}). It may be paid. Look in your wallet before you boost again.`
            : `Your boost of ${run.sats} sats is on its way. You can close this box, but keep the page open.`}
        </p>
      )}{!run && nobody && <p id={sendNoteId} className="mt-4 mb-4 text-sm text-gray-300">No boost here: {nobody}.</p>}</div>
      {/* Not in the live region: a screen reader would read it at each key of the amount */}
      {!run && !nobody && <p id={sendNoteId} className="mt-4 mb-2 text-sm text-gray-300">{siteFeeNote(amount)}</p>}
      <button
        key={`boost-button-${renderKey}-${isConnected}`}
        // A held Enter clicks again and again. It must not go on from "I looked in my wallet" to Send
        onKeyDown={(e) => { if (e.repeat && e.key === 'Enter') e.preventDefault(); }}
        onClick={run ? putAway : handlePayment}
        disabled={run ? !run.unanswered : !isConnected || !!nobody}
        aria-describedby={run ? undefined : sendNoteId}
        className={`flex items-center gap-2 px-4 py-2 ${run?.unanswered ? 'bg-gray-700 hover:bg-gray-600 text-white' : 'bg-yellow-500 hover:bg-yellow-600 text-black'} disabled:bg-gray-600 disabled:text-gray-400 font-semibold rounded-lg transition-colors touch-manipulation min-w-[44px] min-h-[44px] ${className}`}
      >
        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : run ? (
          <Wallet className="w-4 h-4" />
        ) : (
          <Zap className="w-4 h-4" />
        )}
        <span className={loading ? 'animate-pulse' : ''}>
          {loading ? (
            <span className="flex items-center gap-1">
              <span>Processing</span>
              <span className="flex gap-0.5">
                <span className="dot-1">.</span>
                <span className="dot-2">.</span>
                <span className="dot-3">.</span>
              </span>
            </span>
          ) : run ? 'I looked in my wallet' : !isConnected ? (isInitializing ? 'Connecting Wallet...' : 'Connect Wallet First') : `Send ${amount} sats`}
        </span>
      </button>
    </>
  );
}