// Serves a Bandcamp cover image from our own domain, so the tool pages can read its colours for the
// background (Bandcamp's image server doesn't allow that from other sites). Only images on bcbits.com,
// Bandcamp's image host, are served, so this can't be used as an open proxy.
//
//   GET /api/bandcamp-image?url=https://f4.bcbits.com/img/a1234567890_7.jpg

const ALLOWED_HOST = /(^|\.)bcbits\.com$/i;
const MAX_BYTES = 4 * 1024 * 1024;

export default async function handler(req, res) {
  let target;
  try {
    target = new URL(String(req.query.url || ''));
  } catch {
    return res.status(400).send('Missing or invalid url parameter.');
  }
  if (target.protocol !== 'https:' || !ALLOWED_HOST.test(target.hostname)) {
    return res.status(400).send('Only https://*.bcbits.com images are supported.');
  }

  try {
    const upstream = await fetch(target, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; usic-tools/1.0)', Accept: 'image/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
    });
    // A redirect must not lead somewhere other than Bandcamp's image host.
    if (!ALLOWED_HOST.test(new URL(upstream.url).hostname)) {
      return res.status(400).send('Redirected away from Bandcamp.');
    }
    const type = upstream.headers.get('content-type') || '';
    if (!upstream.ok) return res.status(upstream.status).send('Bandcamp returned an error.');
    if (!type.startsWith('image/')) return res.status(415).send('That address is not an image.');
    const body = Buffer.from(await upstream.arrayBuffer());
    if (body.length > MAX_BYTES) return res.status(502).send('Image too large.');

    res.setHeader('Content-Type', type);
    // Cover images at a given address don't change
    res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=604800, immutable');
    return res.status(200).send(body);
  } catch (err) {
    return res.status(502).send(`Could not reach Bandcamp: ${err.name === 'TimeoutError' ? 'timed out' : 'request failed'}.`);
  }
}
