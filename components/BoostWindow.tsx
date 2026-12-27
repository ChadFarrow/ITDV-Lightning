'use client';

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import Dialog from './Dialog';

interface BoostWindowProps {
  /** What a screen reader says when the window opens. */
  label: string;
  onClose: () => void;
  /** Width and background of the window. */
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

// The frame of every boost window: the dark cover, the place on the screen and the close button. It lies above
// the player bar, and it fits into the part of the screen that the keyboard of a phone leaves free. The window
// scrolls as a whole. Its close button stays in view, on a solid row with the name once the window is scrolled, so
// that no field goes under the button.
// It is a child of <body>: the page lies in a layer of its own below the bar (`z-10` in app/layout.tsx), and no
// z-index inside it goes over the bar.
export default function BoostWindow({
  label,
  onClose,
  className = 'sm:max-w-md bg-gradient-to-b from-gray-900 to-black',
  style,
  children,
}: BoostWindowProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);

  // The keyboard makes only the visual viewport smaller: what is fixed to the page keeps its size, and the
  // lower part lies behind the keys.
  useEffect(() => {
    const view = window.visualViewport;
    const cover = ref.current;
    if (!view || !cover) return;
    const fit = () => {
      const page = cover.getBoundingClientRect();
      // Zoomed in by hand, a part of the page is out of view on purpose
      const zoomed = view.scale > 1.01;
      const above = zoomed ? 0 : Math.max(0, view.offsetTop - page.top);
      const below = zoomed ? 0 : Math.max(0, page.bottom - view.offsetTop - view.height);
      cover.style.setProperty('--hidden-above', `${above}px`);
      cover.style.setProperty('--hidden-below', `${below}px`);
    };
    const onResize = () => {
      fit();
      const field = document.activeElement;
      if (field?.matches('input,textarea') && cover.contains(field)) field.scrollIntoView({ block: 'nearest' });
    };
    fit();
    view.addEventListener('resize', onResize);
    view.addEventListener('scroll', fit);
    return () => {
      view.removeEventListener('resize', onResize);
      view.removeEventListener('scroll', fit);
    };
  }, []);

  return createPortal(
    <Dialog
      ref={ref}
      label={label}
      onClose={onClose}
      className="boost-cover fixed inset-0 z-[110] flex items-center justify-center bg-black/80 backdrop-blur-sm"
    >
      <div
        className={`relative w-full max-h-full overflow-y-auto overscroll-contain scroll-pt-[3.75rem] rounded-2xl shadow-2xl text-white ${className}`}
        style={style}
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 64)}
      >
        <div className="sticky top-0 z-30 h-0">
          {scrolled && (
            <div aria-hidden="true" className="h-[3.75rem] flex items-center pl-6 pr-16 bg-gray-900 border-b border-white/10">
              <span className="font-semibold truncate">{label}</span>
            </div>
          )}
          <button
            onClick={onClose}
            className="absolute top-2 right-3 w-11 h-11 flex items-center justify-center bg-black/50 hover:bg-black/70 text-white rounded-full transition-colors backdrop-blur-sm touch-manipulation"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        {children}
      </div>
    </Dialog>,
    document.body,
  );
}
