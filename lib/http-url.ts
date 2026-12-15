// A link from a feed is shown as an <a href>. React 18 does not block `javascript:` (or `data:`) in
// href, so every such link is checked when the feed is parsed: http and https only (security review
// 2026-12-15, IT-2). The value is kept as written, not normalized, so the cache files do not change.

/** The trimmed URL when it is an absolute http(s) URL, else undefined. */
export function httpUrlOrUndefined(raw: string | null | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:' ? value : undefined;
  } catch {
    return undefined;
  }
}
