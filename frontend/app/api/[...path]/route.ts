const BACKEND_API_URL = process.env.BACKEND_API_URL || process.env.NEXT_PUBLIC_API_URL;
const BODYLESS_METHODS = new Set(['GET', 'HEAD']);
const HOP_BY_HOP_HEADERS = [
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

async function proxyToBackend(request: Request): Promise<Response> {
  if (!BACKEND_API_URL) {
    return Response.json({ message: 'Backend API is not configured.' }, { status: 500 });
  }

  const incomingUrl = new URL(request.url);
  const backendBase = `${BACKEND_API_URL.replace(/\/+$/, '')}/`;
  const targetUrl = new URL(`${incomingUrl.pathname}${incomingUrl.search}`, backendBase);
  const requestHeaders = new Headers();

  for (const header of ['accept', 'content-type', 'cookie', 'x-csrf-token']) {
    const value = request.headers.get(header);
    if (value) requestHeaders.set(header, value);
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers: requestHeaders,
      body: BODYLESS_METHODS.has(request.method) ? undefined : await request.arrayBuffer(),
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(25000),
    });

    const responseHeaders = new Headers(upstream.headers);
    for (const header of HOP_BY_HOP_HEADERS) responseHeaders.delete(header);
    responseHeaders.set('cache-control', 'no-store');

    const upstreamHeaders = upstream.headers as Headers & { getSetCookie?: () => string[] };
    const cookies = upstreamHeaders.getSetCookie?.() ?? [];
    responseHeaders.delete('set-cookie');
    for (const cookie of cookies) responseHeaders.append('set-cookie', cookie);
    if (cookies.length === 0) {
      const cookie = upstream.headers.get('set-cookie');
      if (cookie) responseHeaders.set('set-cookie', cookie);
    }

    return new Response(
      request.method === 'HEAD' || upstream.status === 204 || upstream.status === 304
        ? null
        : upstream.body,
      { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders },
    );
  } catch {
    return Response.json({ message: 'Backend API is temporarily unavailable.' }, { status: 502 });
  }
}

export const dynamic = 'force-dynamic';
export const GET = proxyToBackend;
export const HEAD = proxyToBackend;
export const POST = proxyToBackend;
export const PUT = proxyToBackend;
export const PATCH = proxyToBackend;
export const DELETE = proxyToBackend;
export const OPTIONS = proxyToBackend;
