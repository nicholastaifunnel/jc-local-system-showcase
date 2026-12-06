import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { listRestockItems } from '@/lib/restock';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  ensureAppReady();
  const status = new URL(request.url).searchParams.get('status') ?? 'pending';
  if (status !== 'pending' && status !== 'refunded') return jsonError('无效补货分类', 400);
  return jsonOk(listRestockItems(status));
}
