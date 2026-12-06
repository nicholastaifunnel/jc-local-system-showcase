import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import {
  deactivateBundleMainImage,
  getBundleImageCandidates,
  setBundleMainImageFromCandidate,
} from '@/lib/bundle-images';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const db = getDb();
  const product = db.prepare(`SELECT id, source_type FROM products WHERE id = ?`).get(id) as
    | { id: number; source_type: string }
    | undefined;
  if (!product) return jsonError('商品不存在', 404);
  if (product.source_type !== 'bundle') return jsonError('该商品不是配套', 400);

  return jsonOk(getBundleImageCandidates(id));
}

export async function POST(request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const body = (await request.json()) as { sourceImageId?: number };
  if (!body.sourceImageId) return jsonError('缺少 sourceImageId');

  const db = getDb();
  const product = db.prepare(`SELECT id, source_type FROM products WHERE id = ?`).get(id) as
    | { id: number; source_type: string }
    | undefined;
  if (!product) return jsonError('商品不存在', 404);
  if (product.source_type !== 'bundle') return jsonError('该商品不是配套', 400);

  try {
    setBundleMainImageFromCandidate(id, body.sourceImageId);
    return jsonOk(getBundleImageCandidates(id));
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err));
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const db = getDb();
  const product = db.prepare(`SELECT id, source_type FROM products WHERE id = ?`).get(id) as
    | { id: number; source_type: string }
    | undefined;
  if (!product) return jsonError('商品不存在', 404);
  if (product.source_type !== 'bundle') return jsonError('该商品不是配套', 400);

  deactivateBundleMainImage(id);
  return jsonOk(getBundleImageCandidates(id));
}
