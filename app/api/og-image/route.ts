import { NextRequest, NextResponse } from 'next/server';
import sharp from 'sharp';
import {
  validateProxyTarget,
  fetchProxyTarget,
  isAllowedMediaType,
  hardeningHeadersFor,
  MEDIA_LIMITS,
} from '@/lib/proxy-guard';

// A static PNG of an album's art for link previews (og:image). app/album/[id]/page.tsx
// sends GIF art here, because crawlers show only the first frame or nothing.
//
// The URL comes from the caller and the answer is served from this origin, so the
// route follows the media-proxy recipe (docs/media-proxies.md): the shared address
// guard, a time and size limit, an image type check, nosniff. On top of that it never
// passes upstream bytes or an upstream type through: sharp decodes the image and
// writes a new PNG, so only a PNG made here leaves the route.
const OG_CACHE = 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400'; // 1 week browser, 1 month CDN

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);

    // Rejects non-HTTPS targets and private addresses as written. The fetch
    // below checks again after DNS and on every redirect.
    const target = validateProxyTarget(searchParams.get('url'));
    if (!target.ok) {
      return NextResponse.json({ error: target.error }, { status: target.status });
    }

    const fetched = await fetchProxyTarget(target.url, MEDIA_LIMITS.gif, {
      headers: { 'Accept': 'image/*' },
    });
    if (!fetched.ok) {
      return NextResponse.json({ error: fetched.error }, { status: fetched.status });
    }

    const response = fetched.response;
    if (!response.ok) {
      await fetched.body?.cancel().catch(() => {});
      return NextResponse.json({ error: `Failed to fetch image: ${response.status}` }, { status: 502 });
    }
    if (!isAllowedMediaType(response.headers.get('content-type'), ['image/'])) {
      await fetched.body?.cancel().catch(() => {});
      return NextResponse.json({ error: 'Upstream response is not an image' }, { status: 415 });
    }

    // The capped body errors past MEDIA_LIMITS.gif.maxBytes or the time limit.
    let input: Buffer;
    try {
      input = Buffer.from(await new Response(fetched.body).arrayBuffer());
    } catch {
      return NextResponse.json({ error: 'Upstream fetch failed' }, { status: 502 });
    }

    // First frame only; sharp refuses bytes that are not an image it can decode.
    let png: Buffer;
    try {
      png = await sharp(input, { pages: 1 }).png().toBuffer();
    } catch {
      return NextResponse.json({ error: 'Upstream response is not an image' }, { status: 415 });
    }

    const headers = new Headers({
      'Content-Type': 'image/png',
      'Content-Length': String(png.length),
      'Cache-Control': OG_CACHE,
      'Access-Control-Allow-Origin': '*',
      'X-OG-Image-Proxy': 'itdv.podtards.com',
    });
    for (const [key, value] of Object.entries(hardeningHeadersFor('image/png'))) {
      headers.set(key, value);
    }
    // A plain Uint8Array: with TypeScript 5.9 and @types/node 20.19.43 a Buffer
    // (Buffer<ArrayBufferLike>) is no BodyInit.
    return new NextResponse(new Uint8Array(png), { status: 200, headers });
  } catch (error) {
    // Do not echo the message: it can name the upstream host.
    console.error('OG image proxy error:', error);
    return NextResponse.json({ error: 'OG image proxy error' }, { status: 500 });
  }
}
