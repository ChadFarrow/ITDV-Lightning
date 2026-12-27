'use client';

import { useEffect, useRef } from 'react';

// A slider that a screen reader can name and read ("Seek, 1:20 of 4:05"), and that a finger can hit: the
// input is 24 px high or more, and lies over a bar that stays as thin as `className` makes it.

interface RangeSliderProps {
  label: string;
  value: number;
  max: number;
  step?: number;
  /** What one press of an arrow key adds, in the unit of `value`. */
  keyStep: number;
  valueText: string;
  /** For time: a key that is held down stops one step before the end. Auto boost pays at each end of a song. */
  holdStopsBeforeEnd?: boolean;
  onChange: (value: number) => void;
  /** Size and margins of the bar that people see. */
  className?: string;
  /** The filled and the empty part of the bar. */
  colors?: [string, string];
  /** Height of the part that takes the press. */
  hitClassName?: string;
  /** The knob, a small blue one if not given. 'slider-large' is in app/globals.css; '' is the browser's own. */
  thumbClassName?: string;
}

const BLUE_KNOB =
  '[&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-blue-500 [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-solid [&::-webkit-slider-thumb]:border-white '
  + '[&::-moz-range-thumb]:h-3 [&::-moz-range-thumb]:w-3 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-blue-500 [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-solid [&::-moz-range-thumb]:border-white';

export const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds)) return '0:00';
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;
};

export default function RangeSlider({
  label, value, max, step, keyStep, valueText, holdStopsBeforeEnd = false, onChange,
  className = 'w-full h-1', colors = ['#3b82f6', '#374151'], hitClassName = 'h-6', thumbClassName = BLUE_KNOB,
}: RangeSliderProps) {
  const ref = useRef<HTMLInputElement>(null);
  const top = Number.isFinite(max) ? max : 0;
  const percent = top > 0 ? Math.min(100, (value / top) * 100) : 0;

  // A drag of the knob is no swipe: the player around it takes a swipe to the side as "next song"
  // (hooks/useSwipeGestures.ts, whose listeners are on the DOM, before React's own).
  useEffect(() => {
    const input = ref.current;
    const stop = (e: Event) => e.stopPropagation();
    const types = ['touchstart', 'touchmove']; // not touchend: React hears it from the page
    types.forEach((type) => input?.addEventListener(type, stop, { passive: true }));
    return () => types.forEach((type) => input?.removeEventListener(type, stop));
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || top === 0) return;
    if (e.key === 'End' && e.repeat) e.preventDefault();
    const move = {
      ArrowRight: keyStep, ArrowUp: keyStep, ArrowLeft: -keyStep, ArrowDown: -keyStep, PageUp: top / 10, PageDown: -top / 10,
    }[e.key];
    if (!move) return;
    e.preventDefault();
    // Not back, when the song itself is past that point
    const limit = holdStopsBeforeEnd && e.repeat ? Math.max(value, top - keyStep) : top;
    const next = Math.max(0, Math.min(limit, value + move));
    // At the end already: a second seek there would end the song, and pay an auto boost, once more
    if (next !== value) onChange(next);
  };

  // Some phones send no change event for a drag. The input rounds to its step: half a step is no move.
  const onTouchEnd = (e: React.TouchEvent<HTMLInputElement>) => {
    const next = parseFloat(e.currentTarget.value);
    if (Math.abs(next - value) > (step ?? 1) / 2) onChange(next);
  };

  return (
    <div className={`relative ${className}`}>
      <div
        className="absolute inset-0 rounded-lg"
        style={{ background: `linear-gradient(to right, ${colors[0]} 0%, ${colors[0]} ${percent}%, ${colors[1]} ${percent}%, ${colors[1]} 100%)` }}
      />
      <input
        ref={ref}
        type="range"
        min={0}
        max={top}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        onTouchEnd={onTouchEnd}
        onKeyDown={onKeyDown}
        aria-label={label}
        aria-valuetext={valueText}
        className={`absolute inset-x-0 top-1/2 -translate-y-1/2 w-full m-0 bg-transparent rounded-lg appearance-none [&::-moz-range-track]:bg-transparent cursor-pointer touch-manipulation ${hitClassName} ${thumbClassName}`}
        style={{ WebkitTapHighlightColor: 'transparent' }}
      />
    </div>
  );
}
