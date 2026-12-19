/**
 * The site fee: 2 sats of the listener for each boost, on top of the amount of the boost (Chad, 2026-12-19).
 *
 * It is no row of the song's split. It goes out after a boost that paid somebody, and nobody waits for it: so
 * it is never sent alone, and a fee that is slow or fails cannot stop a boost or mark it as failed. Read
 * docs/boost-payments.md before you change it.
 */
export const SITE_FEE = {
  address: 'chadf@getalby.com',
  sats: 2,
  /** Never the name or the message of the listener: they are for the artists, and Helipad would list them twice. */
  comment: 'Site fee of itdv.podtards.com',
};

/** What the listener reads next to the amount of a boost, so that they know what leaves the wallet. */
export const siteFeeNote = (boostSats: number) => `+ ${SITE_FEE.sats} sats site fee (${boostSats + SITE_FEE.sats} sats in all)`;

/** Pays a Lightning address with the wallet of the boost. */
export type PayAddress = (address: string, sats: number, comment: string) => Promise<unknown>;

export const payAddressWithWebln = (webln: { sendPayment: (invoice: string) => Promise<unknown> }): PayAddress =>
  async (address, sats, comment) => {
    const { LNURLService } = await import('./lnurl-service');
    return webln.sendPayment(await LNURLService.getPaymentInvoice(address, sats * 1000, comment));
  };

/** Never throws, and tells the listener nothing. Do not wait for it. */
export async function paySiteFee(pay: PayAddress): Promise<void> {
  try {
    await pay(SITE_FEE.address, SITE_FEE.sats, SITE_FEE.comment);
  } catch (error) {
    console.warn('The site fee was not paid:', error);
  }
}
