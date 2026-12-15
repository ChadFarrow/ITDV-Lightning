/**
 * The Content-Security-Policy of every page (docs/csp.md). middleware.ts sends it with a fresh nonce per
 * request; Next reads the nonce from the request's copy of the header and puts it on its own scripts, and
 * app/layout.tsx puts it on the one inline script of the layout.
 *
 * Edge runtime code (middleware imports it): no Node APIs.
 */

/** A fresh nonce: 16 random bytes, base64. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = '';
  bytes.forEach((b) => { binary += String.fromCharCode(b); });
  return btoa(binary);
}

/**
 * Why each source is there:
 * - script-src: this origin and the nonce, never 'unsafe-inline' (an injected inline script or a
 *   `javascript:` link would run and could read the wallet secrets). No 'wasm-unsafe-eval': only the
 *   Lightning Node Connect connector compiles WebAssembly, and in this build it fails before that
 *   (docs/known-issues.md). Whoever fixes it adds 'wasm-unsafe-eval' and tests LNC with e2e-csp.mjs.
 * - style-src 'unsafe-inline': React style attributes, Bitcoin Connect's and next/font's style tags.
 * - img-src / media-src https: http:: album art, audio and video come from many feed hosts, and the HLS
 *   player plays from blob: URLs. Images and media cannot run script.
 * - connect-src https: wss:: NWC relays (any relay a wallet names), LNURL hosts, Podcast Index, feeds.
 *   A narrower list would break payments for a wallet on a relay that is not on it.
 * - worker-src blob:: hls.js and canvas-confetti start their workers from blob: URLs.
 */
export function contentSecurityPolicy(nonce: string, dev = false): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http:",
    "media-src 'self' data: blob: https: http:",
    "font-src 'self' data:",
    `connect-src 'self' https: wss:${dev ? ' ws:' : ''}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
