'use client';

import { forwardRef, useEffect, useRef, type HTMLAttributes } from 'react';

// One dialog for every pop-up: a role and a name, the focus goes in, stays in and comes back, and Escape
// does what the close button does (`onClose`). It adds no look of its own: `className` goes on the outer
// element, the one with the dark cover.
//
// Not <dialog showModal()>: that puts the window in the browser's top layer, above the toasts, and a toast
// is where a boost says that it may be paid (docs/boost-payments.md). For the same reason there is no
// `aria-modal`: Chrome on a Mac and VoiceOver then leave out everything else, the live regions too.
// The rest of the page is made `inert` here, and these elements are left alone:
//   data-behind-dialog="keep"     a live region or the toasts: spoken, and reachable with Tab
//   data-behind-dialog="pointer"  works with the mouse, for example the player bar below a boost window

const MARK = 'data-behind-dialog';
const TABBABLE = 'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled])';
const tabbable = (root: Element | null) =>
  Array.from(root?.querySelectorAll<HTMLElement>(TABBABLE) ?? []).filter((e) => e.getClientRects().length > 0);

/** The open dialogs, the one on top last. Only that one takes Escape. */
const stack: HTMLElement[] = [];

// Safari gives a button no focus when it is pressed, so the control that opened a dialog is also the last
// one that was pressed.
let lastPressed: { element: HTMLElement; at: number } | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const element = (e.target as Element | null)?.closest?.<HTMLElement>('button,a[href]');
    lastPressed = element ? { element, at: Date.now() } : null;
  }, true);
}
const openerOf = () => {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) return active;
  return lastPressed && Date.now() - lastPressed.at < 1000 ? lastPressed.element : null;
};

/** Takes everything beside `node`, up to the body, out of reach. Returns the way back. */
function hideTheRest(node: HTMLElement): () => void {
  const undo: Array<() => void> = [];
  const set = (element: Element, name: string, value: string) => {
    if (element.hasAttribute(name)) return; // a dialog below this one, or a closed menu, owns it
    element.setAttribute(name, value);
    undo.push(() => element.removeAttribute(name));
  };
  for (let at: HTMLElement | null = node; at && at !== document.body; at = at.parentElement) {
    Array.from(at.parentElement?.children ?? []).forEach((sibling) => {
      if (sibling === at || /^(SCRIPT|STYLE|LINK)$/.test(sibling.tagName)) return;
      const mark = sibling.getAttribute(MARK);
      if (mark === 'pointer') set(sibling, 'aria-hidden', 'true');
      else if (mark !== 'keep') set(sibling, 'inert', '');
    });
  }
  return () => undo.forEach((f) => f());
}

interface DialogProps extends HTMLAttributes<HTMLDivElement> {
  /** What a screen reader says when the dialog opens. */
  label: string;
  /** The same function as the close button. */
  onClose: () => void;
  /** For a panel that stays in the page when it is closed. It is out of reach then. */
  isOpen?: boolean;
}

const Dialog = forwardRef<HTMLDivElement, DialogProps>(function Dialog(
  { label, onClose, isOpen = true, children, ...rest },
  outerRef,
) {
  const ref = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  useEffect(() => {
    const node = ref.current;
    if (!isOpen || !node) return;
    const opener = openerOf();
    const showTheRest = hideTheRest(node);
    stack.push(node);
    node.focus({ preventScroll: true });

    const onKeyDown = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== node || e.defaultPrevented) return;
      if (document.querySelector('bc-modal')) return; // the wallet window of Bitcoin Connect is on top
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        onCloseRef.current();
      } else if (e.key === 'Tab') {
        const active = document.activeElement;
        const items = tabbable(node);
        if (active === node && e.shiftKey) {
          e.preventDefault();
          (items[items.length - 1] ?? node).focus();
        } else if (active?.closest(`[${MARK}="pointer"]`)) {
          // The mouse was in the player bar
          e.preventDefault();
          (items[0] ?? node).focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      stack.splice(stack.indexOf(node), 1);
      showTheRest();
      // Not when the person already went on to something else, for example the player bar
      const active = document.activeElement;
      const lost = !active || active === document.body || node.contains(active);
      if (lost && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [isOpen]);

  // Tab out of the dialog lands on one of the two edges, which sends the focus on: to a toast when there is
  // one, else to the other end. The browser itself does each step inside, so a list that scrolls keeps its stop.
  const goOn = (from: 'start' | 'end') => (e: React.FocusEvent) => {
    const node = ref.current;
    if (!node) return;
    const items = tabbable(node);
    // The dialog itself has the focus when it opens: Tab goes to the first control then, as from outside
    const fromInside = e.relatedTarget instanceof Node && e.relatedTarget !== node && node.contains(e.relatedTarget);
    const others = fromInside
      ? Array.from(document.querySelectorAll(`[${MARK}="keep"]`)).reduce<HTMLElement[]>((all, k) => all.concat(tabbable(k)), [])
      : [];
    const forward = (from === 'end') === fromInside;
    const list = forward ? others.concat(items) : items.concat(others);
    ((forward ? list[0] : list[list.length - 1]) ?? node).focus();
  };
  const edge = 'fixed w-px h-px opacity-0 pointer-events-none';

  return (
    <div
      {...rest}
      ref={(node) => {
        ref.current = node;
        if (typeof outerRef === 'function') outerRef(node);
        else if (outerRef) outerRef.current = node;
      }}
      className={`outline-none ${rest.className ?? ''}`}
      {...(isOpen ? { role: 'dialog', 'aria-label': label, tabIndex: -1 } : { inert: true })}
    >
      {isOpen && <span tabIndex={0} className={edge} onFocus={goOn('start')} />}
      {children}
      {isOpen && <span tabIndex={0} className={edge} onFocus={goOn('end')} />}
    </div>
  );
});

export default Dialog;
