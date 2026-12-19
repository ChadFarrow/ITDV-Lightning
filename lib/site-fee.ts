/**
 * The site fee: 2 sats of the listener for each boost, on top of the amount of the boost (Chad, 2026-12-19).
 *
 * It is no row of the song's split. It goes out after a boost that paid somebody, and nobody waits for it: so
 * it is never sent alone, and a fee that is slow or fails cannot stop a boost or mark it as failed. Read
 * docs/boost-payments.md before you change it.
 */
import { buildLnurlComment, type BoostMetadata } from './boostagram';

export const SITE_FEE = { address: 'chadf@getalby.com', sats: 2 };

/** Pays a Lightning address with the wallet of the boost. */
export type PayAddress = (address: string, sats: number, comment: string) => Promise<unknown>;

export const payAddressWithWebln = (webln: { sendPayment: (invoice: string) => Promise<unknown> }): PayAddress =>
  async (address, sats, comment) => {
    const { LNURLService } = await import('./lnurl-service');
    return webln.sendPayment(await LNURLService.getPaymentInvoice(address, sats * 1000, comment));
  };

/** Never throws, and tells the listener nothing. Do not wait for it. */
export async function paySiteFee(pay: PayAddress, description: string, metadata?: BoostMetadata): Promise<void> {
  try {
    await pay(SITE_FEE.address, SITE_FEE.sats, `Site fee: ${buildLnurlComment(description, metadata)}`);
  } catch (error) {
    console.warn('The site fee was not paid:', error);
  }
}
