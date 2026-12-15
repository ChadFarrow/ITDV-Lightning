import { NextRequest, NextResponse } from 'next/server';
import { validateSession, ADMIN_COOKIE_NAME } from '@/lib/admin-auth';
import { contentSecurityPolicy, newNonce } from '@/lib/csp';

/**
 * Fail-closed guard for the admin API.
 *
 * Every route under /api/admin requires a valid session **here**, before the
 * handler runs, so adding a new admin route cannot accidentally ship without
 * auth. Eight of them previously had no check at all — including a DELETE that
 * truncated the feeds table and a POST that wrote caller-supplied text into
 * app/page.tsx. Handlers still do their own check as defence in depth; this is
 * the layer that makes forgetting one harmless.
 *
 * Only the login endpoint is exempt, since that is where a session is obtained.
 */
const PUBLIC_ADMIN_ROUTES = ['/api/admin/simple-auth'];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // The matcher sends only /api/admin/* of the API here. Any /api path still goes to the guard, so a
  // wider matcher can never hand an API route the page branch: it fails closed instead.
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return adminGuard(request);
  }
  return withContentSecurityPolicy(request);
}

async function adminGuard(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (PUBLIC_ADMIN_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`))) {
    return NextResponse.next();
  }

  const authenticated = await validateSession(request.cookies.get(ADMIN_COOKIE_NAME)?.value);
  if (!authenticated) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  return NextResponse.next();
}

/**
 * Pages: an enforced Content-Security-Policy with a fresh nonce (docs/csp.md). Next reads the nonce from
 * the request's copy of the header and puts it on its scripts; that works only for a page rendered per
 * request, so app/layout.tsx reads headers() and every page renders dynamically.
 */
function withContentSecurityPolicy(request: NextRequest) {
  const nonce = newNonce();
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === 'development');
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = {
  matcher: [
    '/api/admin/:path*',
    // Every page; not the API, Next's static files or a static file from public/.
    {
      source: '/((?!api/|api$|_next/static|_next/image|.*\\.(?:ico|png|jpe?g|gif|svg|webp|avif|json|js|css|map|txt|xml|webmanifest|mp3|mp4|m4a|woff2?)$).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
