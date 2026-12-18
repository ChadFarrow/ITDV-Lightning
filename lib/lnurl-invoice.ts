import { bech32 } from 'bech32';

/**
 * The amount of a BOLT11 invoice, so that the app can refuse an LNURL invoice for another
 * amount than it asked for (LUD-06) before a wallet sees it.
 *
 * Only the prefix is read: "lnbc", then the amount and its unit. It comes from a full
 * bech32 decode, checksum included, so it is the prefix that the wallet reads too.
 */

// Invoices are far longer than bech32's default limit of 90 characters.
const MAX_INVOICE_LENGTH = 7089;

// Mainnet only, matched whole: "lnbcrt20u" (regtest) starts with "lnbc" too. Up to 15
// digits, so that a number holds the amount exactly.
const PREFIX = /^lnbc([1-9][0-9]{0,14})([munp]?)$/;

const MSATS_PER_BTC = 1e11;
const MSATS_PER_UNIT: { [unit: string]: number } = { m: 1e8, u: 1e5, n: 100 };

/** The invoice's amount in msats, or null when it has no amount or cannot be read. */
export function invoiceMsats(invoice: unknown): number | null {
  if (typeof invoice !== 'string') return null;
  let prefix: string;
  try {
    prefix = bech32.decode(invoice, MAX_INVOICE_LENGTH).prefix;
  } catch {
    return null;
  }
  const match = PREFIX.exec(prefix);
  if (!match) return null;
  const amount = Number(match[1]);
  // "p" is a tenth of a msat, so BOLT11 wants such an amount to end in 0.
  if (match[2] === 'p') return amount % 10 === 0 ? amount / 10 : null;
  return amount * (MSATS_PER_UNIT[match[2]] || MSATS_PER_BTC);
}
