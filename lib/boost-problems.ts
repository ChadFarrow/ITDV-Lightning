/** A row of a boost that has no confirmed payment, and why. */
export interface BoostProblem {
  name: string;
  reason: string;
  /** Nobody knows if the wallet paid this row. */
  mayBePaid?: boolean;
}

const messageOf = (error: unknown): string => {
  const message = typeof error === 'string' ? error : (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' ? message : '';
};

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * The problem of one row. The name comes from a feed, and the error from a wallet or a payee:
 * both are cut, because they stay on the page. A wallet can also reject with a plain object.
 */
export function boostProblemOf(row: { name?: string; address: string }, error: unknown): BoostProblem {
  return {
    name: cut(row.name || row.address, 60),
    reason: cut(messageOf(error), 200),
    mayBePaid: (error as { unknown?: unknown } | null | undefined)?.unknown === true,
  };
}

/** A wallet that gave up on its own node or backend. That proves nothing: the payment may be paid. */
export const gaveUp = (message: string) => /timed?[ -]?out/i.test(message);

/**
 * The answer of a WebLN wallet. An extension that gives up on its own backend (Alby: "reply
 * timeout") rejects as if the payment failed, but that proves nothing: the payment may be paid.
 */
export function fromWebln<T>(answer: Promise<T>): Promise<T> {
  return Promise.resolve(answer).catch((error) => {
    if (!gaveUp(messageOf(error))) throw error;
    throw { unknown: true, message: 'The wallet did not answer in time, so this may be paid. Look in the wallet before you send it again' };
  });
}

/** A row that the app did not hand to the wallet any more (`maySend` in lib/boost-runs.ts). */
export const NOT_SENT = 'Not sent, because you tapped “I looked in my wallet” first';

/** The result of a boost when no window shows it any more: it names the song or the album. */
export const boostTextFor = (title: string, text: string) => `Boost for “${cut(title, 60)}”: ${text}`;

/**
 * What the listener reads when a boost has such rows. Rows with the same reason share one
 * sentence. It never says "not paid" by itself: after a wallet that did not answer, a row
 * may be paid, and only its reason knows that. `start` replaces the first sentence.
 */
export function boostProblemText(paidRows: number, problems: BoostProblem[], start?: string): string {
  const groups: Array<{ reason: string; names: string[] }> = [];
  problems.forEach(({ name, reason }) => {
    const text = reason.trim().replace(/\.$/, '') || 'Unknown error';
    const group = groups.filter((g) => g.reason === text)[0];
    if (!group) groups.push({ reason: text, names: [name] });
    else if (group.names.indexOf(name) === -1) group.names.push(name);
  });
  const total = paidRows + problems.length;
  const result = paidRows > 0
    ? `Boost sent, but ${problems.length} of ${total} payments had a problem.`
    : 'No payment of this boost was confirmed.';
  return [start || result, ...groups.map((g) => `${g.names.join(', ')}: ${g.reason}.`)].join(' ');
}
