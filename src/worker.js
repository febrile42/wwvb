// WWVB emulator Worker: GET/HEAD /time returns the edge clock; everything else is a static asset.
export default {
  fetch(request, env) {
    // Read the clock first, before any await: Workers advance Date.now() only on I/O,
    // so this is the request's arrival time at ms resolution.
    const now = Date.now();
    const url = new URL(request.url);
    if (url.pathname === '/time') {
      const headers = {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'x-server-time': String(now),
      };
      if (request.method === 'HEAD') return new Response(null, { headers });
      if (request.method !== 'GET') {
        return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' } });
      }
      return new Response(JSON.stringify({ t: now }), { headers });
    }
    return env.ASSETS.fetch(request);
  },
};
