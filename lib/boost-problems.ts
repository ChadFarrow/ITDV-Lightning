/** A row of a boost that has no confirmed payment, and why. */
export interface BoostProblem {
  name: string;
  reason: string;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * The problem of one row. The name comes from a feed, and the error from a wallet or a payee:
 * both are cut, because they stay on the page. A wallet can also reject with a plain object.
 */
export function boostProblemOf(row: { name?: string; address: string }, error: unknown): BoostProblem {
  const message = typeof error === 'string' ? error : (error as { message?: unknown } | null | undefined)?.message;
  return { name: cut(row.name || row.address, 60), reason: cut(typeof message === 'string' ? message : '', 200) };
}

/**
 * What the listener reads when a boost has such rows. Rows with the same reason share one
 * sentence. It never says "not paid" by itself: after a wallet that did not answer, a row
 * may be paid, and only its reason knows that.
 */
export function boostProblemText(paidRows: number, problems: BoostProblem[]): string {
  const groups: Array<{ reason: string; names: string[] }> = [];
  problems.forEach(({ name, reason }) => {
    const text = reason.trim().replace(/\.$/, '') || 'Unknown error';
    const group = groups.filter((g) => g.reason === text)[0];
    if (!group) groups.push({ reason: text, names: [name] });
    else if (group.names.indexOf(name) === -1) group.names.push(name);
  });
  const total = paidRows + problems.length;
  const start = paidRows > 0
    ? `Boost sent, but ${problems.length} of ${total} payments had a problem.`
    : 'No payment of this boost was confirmed.';
  return [start, ...groups.map((g) => `${g.names.join(', ')}: ${g.reason}.`)].join(' ');
}
