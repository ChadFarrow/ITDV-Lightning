// Says a short text to a screen reader, through the live region in components/Announcer.tsx.
export const ANNOUNCE_EVENT = 'player-announce';

export function announce(text: string) {
  window.dispatchEvent(new CustomEvent(ANNOUNCE_EVENT, { detail: text }));
}
