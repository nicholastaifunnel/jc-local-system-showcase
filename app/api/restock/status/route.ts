import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { setRestockStatus, type RestockStatusAction } from '@/lib/restock';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();
  const body = await request.json().catch(() => null) as { linkIds?: unknown; action?: unknown } | null;
  try {
    return jsonOk(setRestockStatus({
      linkIds: Array.isArray(body?.linkIds) ? body.linkIds.map(Number) : [],
      action: body?.action as RestockStatusAction,
    }));
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : String(error), 400);
  }
}
