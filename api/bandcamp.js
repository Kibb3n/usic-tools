// Fetches a Bandcamp page server-side so the Ranker can read it without
// relying on a third-party CORS proxy. Only bandcamp.com pages are allowed,
// so this can't be used as an open proxy.
//
//   GET /api/bandcamp?url=https://artist.bandcamp.com/album/some-album

const ALLOWED_HOST = /(^|\.)bandcamp\.com$/i;
const MAX_BYTES = 5 * 1024 * 1024;

export default async function handler(req, res) {
  let target;
  try {
    target = new URL(String(req.query.url || ''));
  } catch {
    return res.status(400).send('Missing or invalid url parameter.');
  }
  if (target.protocol !== 'https:' || !ALLOWED_HOST.test(target.hostname)) {
    return res.status(400).send('Only https://*.bandcamp.com URLs are supported.');
  }

  try {
    const upstream = await fetch(target, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; usic-tools/1.0)',
        Accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
    });
    // A redirect must not lead somewhere other than Bandcamp.
    if (!ALLOWED_HOST.test(new URL(upstream.url).hostname)) {
      return res.status(400).send('Redirected away from Bandcamp.');
    }
    const body = await upstream.text();
    if (body.length > MAX_BYTES) return res.status(502).send('Upstream page too large.');

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (upstream.ok) res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(upstream.status).send(body);
  } catch (err) {
    return res.status(502).send(`Could not reach Bandcamp: ${err.name === 'TimeoutError' ? 'timed out' : 'request failed'}.`);
  }
}
