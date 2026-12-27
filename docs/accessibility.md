# Accessibility

Read before you edit `components/Dialog.tsx`, `components/BoostWindow.tsx`, `components/Toast.tsx`, `components/RangeSlider.tsx`, `components/Announcer.tsx`, `lib/announce.ts`, or any pop-up, slider, clickable row or text colour.

Until 2026-12-26 a person who uses only a keyboard or a screen reader could not choose a song: the rows were `<div onClick>`. `scripts/e2e-keyboard.mjs` does a whole visit with keys only, at 390 and 1280 px.

### Pop-ups: `components/Dialog.tsx`
- Every pop-up uses it: the boost windows, the full player, the menu of the home page. It sets the role and the name, moves the focus in, keeps Tab in, and gives the focus back to the control that opened it.
- **Escape runs `onClose`, and `onClose` is the function of the close button.** Give both the same function. A payment that runs goes on after both (`docs/boost-payments.md`).
- Every dialog also has a close button inside: a phone has no Escape key, and the button that opened it is out of reach.
- Only the dialog on top takes Escape: with a boost window open in the full player, the player stays.
- **Not `<dialog showModal()>`, and no `aria-modal`.** The browser's top layer would cover the toasts, and a toast is where a boost says that it may be paid. `aria-modal` hides the live regions from VoiceOver in Chrome. The rest of the page gets `inert` instead.
- An element with `data-behind-dialog="keep"` (toasts, live region) stays reachable. One with `data-behind-dialog="pointer"` (the player bar) still works with the mouse beside the menu; a boost window lies above it. A new element beside the page content that must work over a dialog needs one of the two.
- The wallet window (`bc-modal`) belongs to Bitcoin Connect. While it is open, our dialogs leave the keys alone.

### Boost windows: `components/BoostWindow.tsx`
- All five boost windows use this frame (album, song, full player, home page, video). It has the dark cover, the place on the screen and the close button. Until 2026-12-26 the player bar covered Send, and the window of the full player did not scroll on a low screen.
- **It is a child of `<body>` (a portal).** The page lies in a layer below the player bar (`z-10` in `app/layout.tsx`), so no `z-index` in the page goes over the bar.
- **The keyboard of a phone makes only the visual viewport smaller.** The frame measures it, and the window ends above the keys. A page that is zoomed by hand is left alone.
- The window scrolls as a whole. The close button stays in view, on a solid row with the name once it is scrolled, so no field goes under it. A field has 16 px text at every width: iOS zooms into a smaller one, also in landscape, and a zoomed page is left alone. Put no second scroll area or `max-h` around the form.
- Put no `duration-*` on the cover or the window: Tailwind then moves the place too, and the field in focus is measured on the way.

### Toasts: `components/Toast.tsx`
- **Two live regions, always on the page**, one for warnings and errors (`assertive`) and one for the rest. A screen reader does not read a region that comes together with its first text. A toast has no `role` of its own, or it is said twice.
- **A toast covers no control that stays in place** (`.toasts` in `app/globals.css`): on a page it lies above the player bar, which tells its height (`--player-bar`). With the full player or a boost window open on a screen below 1280 px, it lies at the top left, on the picture. Content that scrolls can still go under a toast.
- The lane `window` of `e2e-keyboard.mjs` checks all of this, at five sizes.

### Sliders: `components/RangeSlider.tsx`
- Seek and volume in the bar, the full player and the video player. It gives the name, the spoken value ("1:20 of 4:05") and an input of 24 px or more over a thin bar. An arrow key moves 5 seconds, or 5 % of the volume.
- It stops `touchstart` and `touchmove`, or a drag of the knob is also a swipe to the next song (`hooks/useSwipeGestures.ts`).
- The slider seeks only when the value changes, and a key that is held down stops 5 seconds before the end (`holdStopsBeforeEnd`). Without that, a held arrow key with Repeat on ended the same song many times. An end that a seek reached pays no auto boost (`docs/boost-payments.md`). The lane `held` of `e2e-keyboard.mjs` checks both.

### Live region: `components/Announcer.tsx`
- One region for the player, always on the page (the toasts have their own). It says a new song or video once, and a song that cannot play. Say something else with `announce()`. Never say the time there.
- `AudioContext` says the playback error from the `error` event of the `<audio>`. An aborted load is no error.

### Rows, colours, motion, zoom
- A clickable row keeps its click for the mouse, and has one real `<button>` inside with the title in its name. That button stops the click, so one press starts the song once.
- A control that shows on hover also shows on `:focus-visible`.
- Text over the background picture needs a dark panel behind it. axe cannot measure text on a picture; `e2e-keyboard.mjs` measures the pixels.
- `app/globals.css` stops every animation when the person asked for less motion.
- No `maximumScale` in the viewport. iOS zooms into a field with text below 16 px, so a field has 16 px on a phone.
