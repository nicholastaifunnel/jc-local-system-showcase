import { createHash, timingSafeEqual } from 'node:crypto';
import { withReadOnlyDb } from './db/read-only';
import { getReadableProduct, listReadableProducts, readProductImage } from './product-reader';
import { MUSE_POLICY, POLICY_REQUEST_HEADER } from './muse-product-policy.mjs';

const privateHeaders = { 'Cache-Control': 'private, no-store', Vary: `Authorization, ${POLICY_REQUEST_HEADER}`, 'X-Content-Type-Options': 'nosniff' };
function musePolicy(request: Request) {
  const policy = request.headers.get(POLICY_REQUEST_HEADER);
  if (policy !== null && policy !== MUSE_POLICY) throw Error('INVALID_POLICY');
  return policy === MUSE_POLICY;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { ...privateHeaders, ...headers } });
}

export function authenticateProductReader(request: Request): Response | null {
  const configured = process.env.JC_BOT_PRODUCT_READER_TOKEN;
  const supplied = /^Bearer ([^\s,]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  // A server-only token grants the single fixed products:read scope. Fail closed.
  if (!configured || configured.length < 32 || /\s/.test(configured) || !supplied
    || !timingSafeEqual(createHash('sha256').update(configured).digest(), createHash('sha256').update(supplied).digest())) {
    return json({ error: 'Unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer realm="products", scope="products:read"' });
  }
  return null;
}

function integer(value: string, min: number, max: number): number | null {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

export function botProductList(request: Request, learningOnly = false): Response {
  const denied = authenticateProductReader(request);
  if (denied) return denied;
  let scoped: boolean;
  try { scoped = musePolicy(request); } catch { return json({ error: 'Invalid product policy' }, 400); }
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some((key) => !['limit', 'offset'].includes(key) || params.getAll(key).length !== 1)) {
    return json({ error: 'Only limit and offset are supported' }, 400);
  }
  const limit = integer(params.get('limit') ?? '50', 1, 100);
  const offset = integer(params.get('offset') ?? '0', 0, Number.MAX_SAFE_INTEGER);
  if (limit === null || offset === null) return json({ error: 'Invalid pagination: limit 1–100; offset a nonnegative safe integer' }, 400);
  try {
    return json(withReadOnlyDb((db) => listReadableProducts(db, { limit, offset }, learningOnly, scoped ? Date.now() : undefined)),
      200, scoped ? { [POLICY_REQUEST_HEADER]: MUSE_POLICY } : {});
  } catch {
    return json({ error: 'Product reader unavailable' }, 503);
  }
}

export async function botProductDetail(request: Request, context: { params: Promise<{ id: string }> }, image: false | 'current' | 'original' = false) {
  const denied = authenticateProductReader(request);
  if (denied) return denied;
  let scoped: boolean;
  try { scoped = musePolicy(request); } catch { return json({ error: 'Invalid product policy' }, 400); }
  const policyHeaders: Record<string, string> = scoped ? { [POLICY_REQUEST_HEADER]: MUSE_POLICY } : {};
  const id = integer((await context.params).id, 1, Number.MAX_SAFE_INTEGER);
  if (id === null) return json({ error: 'Invalid product ID' }, 400);
  try {
    if (image) {
      const result = withReadOnlyDb((db) => readProductImage(db, id, image === 'original', scoped ? Date.now() : undefined));
      return result ? new Response(result.bytes, { headers: { ...privateHeaders, ...policyHeaders, 'Content-Type': result.mime,
        ...(scoped && result.sourceUploadedAt ? { 'X-JC-Source-Uploaded-At': result.sourceUploadedAt } : {}) } })
        : json({ error: 'Image not found' }, 404);
    }
    const product = withReadOnlyDb((db) => getReadableProduct(db, id, scoped ? Date.now() : undefined));
    return product ? json(product, 200, policyHeaders) : json({ error: 'Product not found' }, 404);
  } catch {
    return json({ error: 'Product reader unavailable' }, 503);
  }
}

export function rejectBotWrite() {
  return json({ error: 'Method Not Allowed' }, 405, { Allow: 'GET, HEAD, OPTIONS' });
}
