/**
 * Utility functions for Lightning payments
 */

import { buildBoostagram, buildLnurlComment, customRecordOf, TLV_BOOSTAGRAM, TLV_TIP_NOTE, type BoostMetadata } from '@/lib/boostagram';
import { boostProblemOf, boostProblemText, fromWebln, type BoostProblem } from '@/lib/boost-problems';
import type { PaymentRecipient } from '@/lib/payment-recipients';

/**
 * Records for one auto-boost keysend, as UTF-8 text keyed by TLV type: the shape WebLN
 * keysend takes, because the wallet encodes each value itself. This used to put hex
 * here, so every receiver got hex text instead of JSON in 7629169. It used to send only
 * five fields as well (no feed, GUIDs or album); the shared builder gives it the same
 * set as a manual boost, with action "auto", which BoostBox and Helipad also record.
 * Commit 1ca4115 cut the set down after the Alby extension answered 500. The code it
 * replaced passed an array as customRecords, which a wallet reads as TLV types 0, 1
 * and 2. The full set as text is what the manual boost sends through the same WebLN.
 */
function createAutoBoostRecords(metadata: BoostMetadata, recipient: PaymentRecipient, amountSats: number, totalSats: number) {
  const customRecords: Record<number, string> = {};
  customRecords[TLV_TIP_NOTE] = `Auto boost: ${metadata.title || 'Unknown Track'} by ${metadata.artist || 'Unknown Artist'}`;
  customRecords[TLV_BOOSTAGRAM] = JSON.stringify(
    buildBoostagram(metadata, { action: 'auto', amountSats, totalSats, recipientName: recipient.name })
  );
  return { ...customRecords, ...customRecordOf(recipient) };
}

/**
 * Make a Lightning payment using WebLN for auto boost. `recipients` holds the site fee too (its
 * `fixedAmount`). With nobody else to pay, nothing is sent: the answer has `nobodyToPay`, and the
 * reason in `error`. `problem` names the rows with no confirmed payment when others were paid.
 */
export async function makeAutoBoostPayment({
  amount,
  description,
  recipients,
  boostMetadata,
}: {
  amount: number;
  description: string;
  recipients: PaymentRecipient[];
  boostMetadata: BoostMetadata;
}): Promise<{ success: boolean; results?: any[]; problem?: string; error?: string; nobodyToPay?: boolean }> {
  try {
    const webln = (window as any).webln;

    // Auto boost requires WebLN wallet connection
    if (!webln) {
      return {
        success: false,
        error: 'Auto boost requires a WebLN wallet connection. Please connect your wallet to enable auto boost.'
      };
    }

    const totalSplit = recipients.reduce((sum, r) => sum + r.split, 0);
    const payments = recipients
      .map((recipient) => ({ recipient, sats: recipient.fixedAmount || Math.floor((amount * recipient.split) / totalSplit) }))
      .filter((p) => p.recipient.address && p.sats > 0);

    // Never the site fee alone: also not when every share of the artists is less than 1 sat
    if (payments.every((p) => p.recipient.fixedAmount)) {
      const named = recipients.filter((r) => !r.fixedAmount && r.split > 0).length;
      return {
        success: false,
        nobodyToPay: true,
        error: named ? `${amount} sats are less than 1 sat for each of its ${named} payees` : 'its feed names nobody to pay'
      };
    }

    if (!webln.enabled) {
      await webln.enable();
    }
    if (typeof webln.keysend !== 'function') {
      throw new Error('Keysend not available for auto boost payments');
    }

    // Each row once, and no second try: a row that failed may still be paid
    const answers = await Promise.allSettled(payments.map(async ({ recipient, sats }) => {
      let response;
      if (recipient.type === 'lnaddress') {
        // As the manual boost pays it (components/BitcoinConnect.tsx)
        const { LNURLService } = await import('@/lib/lnurl-service');
        const invoice = await LNURLService.getPaymentInvoice(recipient.address, sats * 1000, buildLnurlComment(description, boostMetadata));
        response = await fromWebln(webln.sendPayment(invoice));
      } else {
        response = await fromWebln(webln.keysend({
          destination: recipient.address,
          amount: sats,
          customRecords: createAutoBoostRecords(boostMetadata, recipient, sats, amount)
        }));
      }
      return { recipient: recipient.name || recipient.address, amount: sats, response };
    }));

    const results: any[] = [];
    const problems: BoostProblem[] = [];
    let artistPaid = false;
    answers.forEach((answer, index) => {
      const { recipient } = payments[index];
      if (answer.status === 'fulfilled') {
        results.push(answer.value);
        if (!recipient.fixedAmount) artistPaid = true;
      } else {
        problems.push(boostProblemOf(recipient, answer.reason));
        console.error(`❌ WebLN auto boost payment failed to ${recipient.name || recipient.address}:`, answer.reason);
      }
    });

    // The site fee alone is no boost
    if (!artistPaid) {
      throw new Error(boostProblemText(0, problems, results.length > 0 ? 'Only the site fee was confirmed.' : undefined));
    }
    return { success: true, results, problem: problems.length > 0 ? boostProblemText(results.length, problems) : undefined };
  } catch (error) {
    console.error('Auto boost payment failed:', error);
    return { 
      success: false, 
      error: error instanceof Error ? error.message : 'Auto boost payment failed'
    };
  }
}
