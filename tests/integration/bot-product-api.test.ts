import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createHash, randomBytes, generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { getDb, runMigrations } from '@/lib/db';
import { withReadOnlyDb } from '@/lib/db/read-only';
import { DATA_ROOT, DB_PATH, IMAGE_DIR, relativeDataPath } from '@/lib/paths';
import * as list from '@/app/api/bot/v1/products/route';
import * as detail from '@/app/api/bot/v1/products/[id]/route';
import * as samples from '@/app/api/bot/v1/product-learning-samples/route';
import * as image from '@/app/api/bot/v1/products/[id]/image/route';
import * as sourceImage from '@/app/api/bot/v1/products/[id]/source-image/route';
import { stageSourceImageAssets } from '@/lib/source-image-reconciliation';
import { GET as poolGet } from '@/app/api/products/route';
import { PATCH as namePatch } from '@/app/api/products/[id]/route';
import { PATCH as pricePatch } from '@/app/api/products/[id]/selling-price/route';
import { MUSE_POLICY, POLICY_REQUEST_HEADER, PRODUCT_WINDOW_MS } from '@/lib/muse-product-policy.mjs';
import { createGateway, HOST } from '../../tools/muse-product-access/gateway.mjs';

let token: string;
const context = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });
const request = (query = '', credential = token) => new Request(`http://localhost/api/bot/v1/products${query}`, {
  headers: credential ? { Authorization: `Bearer ${credential}` } : {},
});

function seed() {
  const db = getDb();
  const doc = Number(db.prepare(`INSERT INTO source_documents (original_filename, stored_path, sha256)
    VALUES ('synthetic.pdf', 'files/pdfs/private.pdf', 'synthetic')`).run().lastInsertRowid);
  const order = Number(db.prepare(`INSERT INTO orders (document_id, order_no_original, order_no_normalized)
    VALUES (?, '5110000000000000001', '5110000000000000001')`).run(doc).lastInsertRowid);
  const add = (source: string, name: string, short: string, price: number | null, parent: number | null = null) => Number(db.prepare(`
    INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_spec, original_color,
      original_unit_price_rmb, original_line_total_rmb, reference_unit_cost_myr, short_name,
      short_name_status, selling_price_myr, source_type, parent_product_id)
    VALUES (?, ?, 1, ?, '大号', '蓝色', 1.83, 18.3, 1.14, ?, 'completed', ?, ?, ?)`)
    .run(order, doc, name, short, price, source, parent).lastInsertRowid);
  const id = add('import', '1688 原始收纳盒', 'AI 短名', 6.9);
  const manual = add('manual_receiving', '人工当前名称', '人工当前名称', null);
  const bundle = add('bundle', '套装当前名称', '套装当前名称', 10);
  const parent = add('split_parent', '可验证原始名称', '原父短名', null);
  getDb().prepare('UPDATE products SET active = 0 WHERE id = ?').run(parent);
  const child = add('split_child', '不能当作原始名称的子名称', '子名称', 0, parent);
  db.prepare(`INSERT INTO product_transformations (transformation_type, scope, transformation_group_id, source_product_id, before_snapshot_json, after_snapshot_json)
    VALUES ('split', 'pool', 'synthetic-split', ?, ?, '{}')`).run(parent, JSON.stringify({ products: [{ productId: parent, sourceType: 'import' }] }));
  const file = path.join(IMAGE_DIR, 'synthetic.png');
  fs.writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jV1kAAAAASUVORK5CYII=', 'base64'));
  db.prepare(`INSERT INTO product_images (product_id, stored_path, original_filename) VALUES (?, ?, 'synthetic.png')`)
    .run(id, relativeDataPath(file));
  return { id, manual, bundle, child, parent, file };
}

function fingerprint() {
  const db = getDb();
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`).all() as { name: string }[];
  return {
    business: createHash('sha256').update(JSON.stringify(tables.map(({ name }) => db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all()))).digest('hex'),
    files: [DB_PATH, `${DB_PATH}-wal`].map((file) => fs.existsSync(file)
      ? { hash: createHash('sha256').update(fs.readFileSync(file)).digest('hex'), size: fs.statSync(file).size, mtime: fs.statSync(file).mtimeMs } : null),
  };
}

beforeEach(() => {
  resetTestDatabase();
  runMigrations();
  token = randomBytes(32).toString('hex');
  vi.stubEnv('JC_BOT_PRODUCT_READER_TOKEN', token);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Bot product API read-only boundary', () => {
  it('authenticates all GETs, preserves exact UI values and images, paginates, and never writes', async () => {
    const { id, file } = seed();
    // Exercise actual existing edit APIs on synthetic data, then observe through Bot API.
    await namePatch(new Request('http://localhost', { method: 'PATCH', body: JSON.stringify({ shortName: '用户最终收纳盒' }) }), context(id));
    await pricePatch(new Request('http://localhost', { method: 'PATCH', body: JSON.stringify({ sellingPriceMyr: 7.35 }) }), context(id));
    const ui = await (await poolGet(new Request('http://localhost/api/products'))).json();
    const before = fingerprint();
    for (const credential of ['', randomBytes(32).toString('hex')]) {
      expect(list.GET(request('', credential)).status).toBe(401);
      expect(samples.GET(request('', credential)).status).toBe(401);
      expect((await detail.GET(request('', credential), context(id))).status).toBe(401);
      expect((await image.GET(request('', credential), context(id))).status).toBe(401);
    }
    const response = list.GET(request('?limit=1&offset=0'));
    expect(response.status).toBe(200);
    expect((await response.json()).pagination).toEqual({ limit: 1, offset: 0, total: 4, hasMore: true });
    expect((await list.GET(request('?offset=100')).json()).items).toEqual([]);
    const product = await (await detail.GET(request(), context(id))).json();
    expect(product.source).toMatchObject({ originalName: '1688 原始收纳盒', purchasePriceRmb: 1.83, sourceOrder: '5110000000000000001' });
    expect(product.current).toMatchObject({ shortName: '用户最终收纳盒', name: '用户最终收纳盒', sellingPriceMyr: 7.35, manualNameEditVerified: true });
    expect(product.current.sellingPriceMyr).toBe(ui.items.find((p: { id: number }) => p.id === id).sellingPriceMyr);
    expect(product.image).toEqual({ available: true, url: `/api/bot/v1/products/${id}/image` });
    const learning = await samples.GET(request()).json();
    expect(learning.items.map((p: { productId: number }) => p.productId)).toEqual([id]);
    expect(learning.items[0]).toEqual(product);
    const photo = await image.GET(request(), context(id));
    expect(photo.status).toBe(200);
    expect(photo.headers.get('Content-Type')).toBe('image/png');
    expect(Buffer.from(await photo.arrayBuffer())).toEqual(fs.readFileSync(file));
    for (const route of [list, detail, samples, image, sourceImage]) {
      for (const method of ['POST', 'PATCH', 'PUT', 'DELETE'] as const) expect(route[method]().status).toBe(405);
    }
    expect((await detail.GET(request(), context('1xyz'))).status).toBe(400);
    expect((await detail.GET(request(), context(99999))).status).toBe(404);
    expect(JSON.stringify(product)).not.toMatch(/stored_path|private\.pdf|files\/|short_name_error|notes|token/);
    expect(() => withReadOnlyDb((db) => db.prepare('UPDATE products SET short_name = ?').run('forbidden'))).toThrow(/readonly/i);
    expect(fingerprint()).toEqual(before);
  });

  it('does not invent original facts for manual/bundle rows; follows proven split ancestry and preserves zero', async () => {
    const { manual, bundle, child, parent } = seed();
    for (const id of [manual, bundle]) {
      const product = await (await detail.GET(request(), context(id))).json();
      expect(product.source.originalName).toBeNull();
      expect(product.source.purchasePriceRmb).toBeNull();
      expect(product.fieldSources.originalName).toBeNull();
    }
    const product = await (await detail.GET(request(), context(child))).json();
    expect(product.source.originalName).toBe('可验证原始名称');
    expect(product.source.sourceProductId).toBe(parent);
    expect(product.current.sellingPriceMyr).toBe(0);
    expect((await detail.GET(request(), context(parent))).status).toBe(404);
    getDb().prepare(`UPDATE product_transformations SET before_snapshot_json = 'broken'`).run();
    expect((await (await detail.GET(request(), context(child))).json()).source.originalName).toBeNull();
    expect((await samples.GET(request()).json()).items).toEqual([]);
  });

  it('distinguishes an unavailable live short name from the compatible UI name fallback', async () => {
    const { id } = seed();
    getDb().prepare('UPDATE products SET short_name = ? WHERE id = ?').run('', id);
    const before = fingerprint();
    const product = await (await detail.GET(request(), context(id))).json();
    expect(product.current.shortName).toBeNull();
    expect(product.current.name).toBe('1688 原始收纳盒');
    expect(product.fieldSources.name).toBe('products.original_name');
    expect(product.fieldSources.shortName).toContain('no original-name fallback');
    expect(product.source.originalName).toBe('1688 原始收纳盒');
    expect(fingerprint()).toEqual(before);
  });

  it('supports the local process-only preview without printing credentials or changing data', () => {
    seed();
    const before = fingerprint();
    const child = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/preview-bot-products.ts', '--limit', '2'], {
      env: process.env, encoding: 'utf8', timeout: 15000,
    });
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout).pagination).toMatchObject({ limit: 2, total: 4 });
    expect(child.stdout).not.toContain(token);
    expect(child.stderr).toBe('');
    expect(fingerprint()).toEqual(before);
  });

  it('rejects missing files and paths outside managed images without leaking internal details', async () => {
    const { id } = seed();
    for (const stored of ['../secret.png', 'files/images/../pdfs/private.pdf', 'files/images/missing.png', path.join(DATA_ROOT, 'jc-local.db')]) {
      getDb().prepare('UPDATE product_images SET stored_path = ? WHERE product_id = ?').run(stored, id);
      expect((await image.GET(request(), context(id))).status).toBe(404);
      expect((await (await detail.GET(request(), context(id))).json()).image).toEqual({ available: false, url: null });
    }
  });

  it('returns a verified persisted original image independently of a replaced current image', async () => {
    const { id, file } = seed();
    const { document_id } = getDb().prepare('SELECT document_id FROM products WHERE id = ?').get(id) as { document_id: number };
    const originalBytes = fs.readFileSync(file);
    stageSourceImageAssets({ documentId: document_id, pdfSha256: 'synthetic', sourceSubfolder: 'synthetic',
      productSequences: [1], sourceAssets: [{ filename: '1.png', buffer: originalBytes }] }).commit();
    fs.writeFileSync(file, Buffer.from('different current image'));
    const before = fingerprint();
    const product = await (await detail.GET(request(), context(id))).json();
    expect(product.source.originalImageUrl).toBe(`/api/bot/v1/products/${id}/source-image`);
    const response = await sourceImage.GET(request(), context(id));
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(originalBytes);
    expect((await sourceImage.GET(request('', ''), context(id))).status).toBe(401);
    expect(fingerprint()).toEqual(before);
  });
});

describe('Muse rolling source-upload policy', () => {
  const now = Date.parse('2026-10-08T12:00:00.000Z');
  const scoped = (query = '') => new Request(`http://localhost/api/bot/v1/products${query}`, {
    headers: { Authorization: `Bearer ${token}`, [POLICY_REQUEST_HEADER]: MUSE_POLICY },
  });
  const prepare = async () => {
    const data = seed();
    const db = getDb();
    const { document_id: doc } = db.prepare('SELECT document_id FROM products WHERE id = ?').get(data.id) as { document_id: number };
    db.prepare("UPDATE source_documents SET imported_at = ?, parse_status = 'success' WHERE id = ?").run('2026-10-08 10:00:00', doc);
    await namePatch(new Request('http://localhost', { method: 'PATCH', body: JSON.stringify({ shortName: '已验证人工短名' }) }), context(data.id));
    stageSourceImageAssets({ documentId: doc, pdfSha256: 'synthetic', sourceSubfolder: 'synthetic', productSequences: [1],
      sourceAssets: [{ filename: '1.png', buffer: fs.readFileSync(data.file) }] }).commit();
    return { ...data, doc };
  };

  it('filters before pagination and totals; all five routes share verified import lineage and UTC time', async () => {
    const data = await prepare();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const before = fingerprint();
    const first = list.GET(scoped('?limit=1'));
    expect(first.headers.get(POLICY_REQUEST_HEADER)).toBe(MUSE_POLICY);
    expect(await first.json()).toMatchObject({ items: [{ productId: data.child }], pagination: { limit: 1, offset: 0, total: 2, hasMore: true } });
    expect(await list.GET(scoped('?limit=1&offset=1')).json()).toMatchObject({ items: [{ productId: data.id }], pagination: { total: 2, hasMore: false } });
    const learning = await samples.GET(scoped()).json();
    expect(learning.items.map((p: { productId: number }) => p.productId)).toEqual([data.id]);
    for (const id of [data.id, data.child]) {
      const response = await detail.GET(scoped(), context(id));
      expect(response.status).toBe(200);
      expect((await response.json()).access).toEqual({ policy: MUSE_POLICY, sourceUploadedAt: '2026-10-08T10:00:00.000Z' });
    }
    for (const route of [image, sourceImage]) {
      const response = await route.GET(scoped(), context(data.id));
      expect(response.status).toBe(200);
      expect(response.headers.get('X-JC-Source-Uploaded-At')).toBe('2026-10-08T10:00:00.000Z');
    }
    for (const id of [data.manual, data.bundle, data.parent]) for (const route of [detail, image, sourceImage]) {
      expect((await route.GET(scoped(), context(id))).status).toBe(404);
    }
    expect(fingerprint()).toEqual(before);
  });

  it('allows exact boundaries, reevaluates on every request, and excludes old/future/malformed sources everywhere', async () => {
    const data = await prepare();
    let clock = now;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    for (const uploaded of [now, now - PRODUCT_WINDOW_MS, now - PRODUCT_WINDOW_MS - 1, now + 1, 'invalid', '2026-02-30 12:00:00']) {
      const value = typeof uploaded === 'number' ? new Date(uploaded).toISOString() : uploaded;
      getDb().prepare('UPDATE source_documents SET imported_at = ? WHERE id = ?').run(value, data.doc);
      const allowed = uploaded === now || uploaded === now - PRODUCT_WINDOW_MS;
      const before = fingerprint();
      for (const route of [list, samples]) expect((await route.GET(scoped()).json()).items.length > 0).toBe(allowed);
      for (const route of [detail, image, sourceImage]) expect((await route.GET(scoped(), context(data.id))).status).toBe(allowed ? 200 : 404);
      expect(fingerprint()).toEqual(before);
    }
    getDb().prepare('UPDATE source_documents SET imported_at = ? WHERE id = ?').run(new Date(now - PRODUCT_WINDOW_MS).toISOString(), data.doc);
    expect((await detail.GET(scoped(), context(data.id))).status).toBe(200);
    clock++;
    expect((await detail.GET(scoped(), context(data.id))).status).toBe(404);
  });

  it('price edits, repair-created rows and split children cannot renew an old source; unreliable relations are denied', async () => {
    const data = await prepare();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const db = getDb();
    db.prepare("UPDATE source_documents SET imported_at = '2020-01-01 00:00:00' WHERE id = ?").run(data.doc);
    db.prepare("UPDATE products SET created_at = '2026-10-08 12:00:00', updated_at = '2026-10-08 12:00:00'").run();
    await pricePatch(new Request('http://localhost', { method: 'PATCH', body: JSON.stringify({ sellingPriceMyr: 99 }) }), context(data.id));
    expect((await list.GET(scoped()).json()).pagination.total).toBe(0);
    for (const id of [data.id, data.child]) for (const route of [detail, image, sourceImage]) expect((await route.GET(scoped(), context(id))).status).toBe(404);
    db.prepare("UPDATE source_documents SET imported_at = '2026-10-08 10:00:00', parse_status = 'parse_failed' WHERE id = ?").run(data.doc);
    expect((await detail.GET(scoped(), context(data.id))).status).toBe(404);
    db.prepare("UPDATE source_documents SET parse_status = 'success' WHERE id = ?").run(data.doc);
    db.prepare("UPDATE product_transformations SET before_snapshot_json = 'broken'").run();
    expect((await detail.GET(scoped(), context(data.child))).status).toBe(404);
    expect((await detail.GET(scoped(), context(data.id))).status).toBe(200);
    const foreign = Number(db.prepare("INSERT INTO source_documents(original_filename, stored_path, sha256) VALUES ('other.pdf','fake','other')").run().lastInsertRowid);
    db.prepare('UPDATE orders SET document_id = ?').run(foreign);
    expect((await detail.GET(scoped(), context(data.id))).status).toBe(404);
    const invalid = new Request('http://localhost/api/bot/v1/products', { headers: { Authorization: `Bearer ${token}`, [POLICY_REQUEST_HEADER]: 'all-products' } });
    expect(list.GET(invalid).status).toBe(400);
  });

  it('real gateway to real API handlers on isolated DB rejects direct detail/current/source image after ageing', async () => {
    const data = await prepare();
    let clock = now;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const before = fingerprint();
    const origin = http.createServer(async (req, res) => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value);
      const request = new Request('http://localhost' + req.url, { headers });
      const match = /\/products\/(\d+)(?:\/(image|source-image))?$/.exec(req.url!);
      const response = match
        ? await (match[2] === 'image' ? image : match[2] === 'source-image' ? sourceImage : detail).GET(request, context(match[1]))
        : req.url!.includes('learning') ? samples.GET(request) : list.GET(request);
      res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
    });
    await new Promise<void>(resolve => origin.listen(0, '127.0.0.1', resolve));
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const access = { jwks: { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test' }] }, serviceTokenExpiresAt: now + 86400000 };
    const key = 'SYNTHETIC_GATEWAY_KEY_000000000000000000';
    const gateway = createGateway({ gatewayKey: key, internalToken: token, teamName: 'test', cfClientId: 'test', audience: 'test', ...access },
      { origin: `http://127.0.0.1:${(origin.address() as { port: number }).port}`, now: () => clock });
    try {
      await new Promise<void>(resolve => gateway.server.listen(0, '127.0.0.1', resolve));
      const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test' })).toString('base64url');
      const p = Buffer.from(JSON.stringify({ iss: 'https://test.cloudflareaccess.com', aud: ['test'], common_name: 'test', exp: (now + 86400000) / 1000 })).toString('base64url');
      const jwt = `${h}.${p}.${sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url')}`;
      const get = (target: string) => new Promise<Response>((resolve, reject) => {
        const request = http.get({ host: '127.0.0.1', port: (gateway.server.address() as { port: number }).port, path: target,
          headers: { Host: HOST, 'X-JC-Product-Key': key, 'Cf-Access-Jwt-Assertion': jwt } }, response => {
          const chunks: Buffer[] = []; response.on('data', chunk => chunks.push(chunk));
          response.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode })));
        }); request.on('error', reject);
      });
      for (const target of ['/api/bot/v1/products', '/api/bot/v1/product-learning-samples', ...['', '/image', '/source-image'].map(s => `/api/bot/v1/products/${data.id}${s}`)]) {
        const response = await get(target);
        expect(response.status, `${target}: ${response.status === 200 ? '' : await response.text()}`).toBe(200);
      }
      clock += 3600001; gateway.updateAccess(access);
      for (const suffix of ['', '/image', '/source-image']) expect((await get(`/api/bot/v1/products/${data.id}${suffix}`)).status).toBe(404);
      expect((await (await get('/api/bot/v1/products')).json()).pagination.total).toBe(0);
      expect(fingerprint()).toEqual(before);
    } finally { gateway.stop(); origin.closeAllConnections(); origin.close(); }
  });
});
