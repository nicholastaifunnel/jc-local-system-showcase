/** Explicit operator-run, LOCAL ONLY, read-only acceptance. Never prints products or keys. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, generateKeyPairSync, sign } from 'node:crypto';
import { botProductList } from '../../lib/bot-product-api';
import { createGateway, projectResponse, parseTarget, HOST } from './gateway.mjs';
import { MUSE_POLICY, POLICY_REQUEST_HEADER } from '../../lib/muse-product-policy.mjs';

const root = path.resolve(import.meta.dirname, '../..');
function fingerprint() {
  const digest = createHash('sha256'); let assets = 0;
  const add = (file: string) => {
    if (!fs.existsSync(file)) { digest.update(`absent:${file}`); return; }
    const stat = fs.statSync(file);
    digest.update(file).update(String(stat.size)).update(String(stat.mtimeMs)).update(fs.readFileSync(file));
  };
  for (const file of ['data/jc-local.db', 'data/jc-local.db-wal', '.env.local']) add(path.join(root, file));
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) throw Error('ASSET_LINK_REQUIRES_REVIEW');
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file); else { add(file); assets++; }
    }
  };
  walk(path.join(root, 'data/files/images')); walk(path.join(root, 'data/files/source-images'));
  return { sha256: digest.digest('hex'), assets };
}

async function main() {
  const before = fingerprint();
  const previous = process.env.JC_BOT_PRODUCT_READER_TOKEN;
  let configured: string | undefined;
  if (fs.existsSync(path.join(root, '.env.local'))) {
    process.loadEnvFile(path.join(root, '.env.local'));
    configured = process.env.JC_BOT_PRODUCT_READER_TOKEN;
  }
  try {
    const token = randomBytes(32).toString('hex');
    process.env.JC_BOT_PRODUCT_READER_TOKEN = token;
    const local = botProductList(new Request('http://localhost/api/bot/v1/products?limit=5', { headers: { Authorization: `Bearer ${token}`, [POLICY_REQUEST_HEADER]: MUSE_POLICY } }));
    if (local.status !== 200) throw Error('LOCAL_READER_UNAVAILABLE');
    const expected = await local.json();
    let httpVerified = false;
    if (configured) {
      const response = await fetch('http://127.0.0.1:3847/api/bot/v1/products?limit=5', {
        headers: { Authorization: `Bearer ${configured}`, [POLICY_REQUEST_HEADER]: MUSE_POLICY }, redirect: 'error', signal: AbortSignal.timeout(10000),
      });
      if (response.status !== 200) throw Error('HTTP_AUTHENTICATION_FAILED');
      if (response.headers.get(POLICY_REQUEST_HEADER) !== MUSE_POLICY) throw Error('DEPLOY_V2_READER_BEFORE_PRODUCTION_CONNECTION');
      const actual = await response.json();
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw Error('HTTP_FACTS_DIFFER_FROM_CURRENT_READER');
      // Local-only gateway acceptance with a synthetic Access signing key; no tunnel.
      const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const gatewayKey = randomBytes(32).toString('hex');
      const gateway = createGateway({ gatewayKey, internalToken: configured, teamName: 'local-fixture', audience: 'local-fixture', cfClientId: 'local-fixture',
        jwks: { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'local-fixture' }] }, serviceTokenExpiresAt: Date.now() + 30000 });
      try {
        await new Promise<void>((resolve, reject) => { gateway.server.once('error', reject); gateway.server.listen(3851, '127.0.0.1', resolve); });
        const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'local-fixture' })).toString('base64url');
        const p = Buffer.from(JSON.stringify({ iss: 'https://local-fixture.cloudflareaccess.com', aud: ['local-fixture'], common_name: 'local-fixture', exp: Date.now() / 1000 + 30 })).toString('base64url');
        const jwt = `${h}.${p}.${sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url')}`;
        const routed = await fetch('http://127.0.0.1:3851/api/bot/v1/products?limit=5', { headers: { Host: HOST, 'X-JC-Product-Key': gatewayKey, 'Cf-Access-Jwt-Assertion': jwt }, signal: AbortSignal.timeout(10000) });
        if (routed.status !== 200 || JSON.stringify(await routed.json()) !== JSON.stringify(projectResponse(expected, parseTarget('/api/bot/v1/products?limit=5')))) throw Error('LOCAL_GATEWAY_FACTS_MISMATCH');
      } finally { gateway.stop(); }
      for (const item of actual.items) {
        for (const url of [item.image.url, item.source.originalImageUrl].filter(Boolean)) {
          if (!new RegExp(`^/api/bot/v1/products/${item.productId}/(image|source-image)$`).test(url)) throw Error('UNSAFE_IMAGE_URL');
          const image = await fetch(`http://127.0.0.1:3847${url}`, { headers: { Authorization: `Bearer ${configured}`, [POLICY_REQUEST_HEADER]: MUSE_POLICY }, redirect: 'error', signal: AbortSignal.timeout(10000) });
          if (image.status !== 200 || !['image/png', 'image/jpeg', 'image/webp'].includes(image.headers.get('content-type') ?? '')) throw Error('IMAGE_READ_FAILED');
          await image.arrayBuffer();
        }
      }
      httpVerified = true;
    }
    const after = fingerprint();
    if (JSON.stringify(before) !== JSON.stringify(after)) throw Error('PRODUCTION_FINGERPRINT_CHANGED');
    console.log(JSON.stringify({ localReader: 'PASS', httpAndGateway3851: httpVerified ? 'PASS' : 'BLOCKED_MISSING_LOCAL_TOKEN',
      productsChecked: expected.items.length, productCount: expected.pagination.total, assets: before.assets,
      databaseWalAssetsAndEnvUnchanged: true, externalRequests: 0 }));
  } finally {
    if (previous === undefined) delete process.env.JC_BOT_PRODUCT_READER_TOKEN;
    else process.env.JC_BOT_PRODUCT_READER_TOKEN = previous;
  }
}
main().catch(error => { console.error(/^[A-Z_]+$/.test(error.message) ? error.message : 'LOCAL_VERIFICATION_FAILED'); process.exitCode = 1; });
