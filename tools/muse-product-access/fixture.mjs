import http from 'node:http';
import { parseTarget, sameSecret } from './gateway.mjs';
import { MUSE_POLICY, POLICY_REQUEST_HEADER, inProductWindow } from '../../lib/muse-product-policy.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jV1kAAAAASUVORK5CYII=', 'base64');
export async function createFixtureOrigin(token, { now = Date.now } = {}) {
  const sourceUploadedAt = new Date(now()).toISOString();
  const items = Array.from({ length: 5 }, (_, i) => ({ productId: i + 1,
    access: { policy: MUSE_POLICY, sourceUploadedAt },
    source: { originalName: `SYNTHETIC 模拟商品 ${i + 1}`, originalColor: '蓝色', originalSpec: '大号', purchasePriceRmb: 1.83,
      originalImageUrl: i === 0 ? null : `/api/bot/v1/products/${i + 1}/source-image` },
    current: { shortName: `模拟直播短名 ${i + 1}`, sellingPriceMyr: 7.35, referenceUnitCostMyr: 1.14, manualNameEditVerified: true },
    image: { available: true, url: `/api/bot/v1/products/${i + 1}/image` },
  }));
  const server = http.createServer((req, res) => {
    const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' }).end(JSON.stringify(body));
    if (req.method !== 'GET' || !sameSecret(req.headers.authorization, `Bearer ${token}`)) return json(401, { error: 'Unauthorized' });
    if (req.headers[POLICY_REQUEST_HEADER.toLowerCase()] !== MUSE_POLICY) return json(400, { error: 'Product policy required' });
    res.setHeader(POLICY_REQUEST_HEADER, MUSE_POLICY);
    try {
      const route = parseTarget(req.url);
      const eligible = inProductWindow(sourceUploadedAt, now()) ? items : [];
      const page = eligible.slice(route.offset, route.offset + route.limit);
      if (route.list) return json(200, { items: page,
        pagination: { limit: route.limit, offset: route.offset, total: eligible.length, hasMore: route.offset + page.length < eligible.length } });
      if (!eligible[route.id - 1] || (route.id === 1 && req.url.endsWith('/source-image'))) return json(404, { error: 'Not found' });
      if (route.image) return res.writeHead(200, { 'Content-Type': 'image/png', 'X-JC-Source-Uploaded-At': sourceUploadedAt }).end(png);
      return json(200, items[route.id - 1]);
    } catch { return json(400, { error: 'Invalid target' }); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
