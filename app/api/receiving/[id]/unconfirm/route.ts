import { jsonError, jsonOk, parseId } from '@/lib/api-utils';
import { logger } from '@/lib/logger';
import {
  ReceivingUnconfirmError,
  unconfirmReceivingRecord,
} from '@/lib/receiving-unconfirm';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: RouteContext) {
  ensureAppReady();

  const receivingId = parseId((await context.params).id);
  if (!receivingId) return jsonError('无效 ID', 400);

  try {
    const record = unconfirmReceivingRecord(receivingId);
    return jsonOk({
      ok: true,
      message: '已取消点货',
      record,
    });
  } catch (error) {
    if (error instanceof ReceivingUnconfirmError) {
      return jsonError(error.message, error.status);
    }
    logger.error('Receiving unconfirm failed', {
      receivingId,
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonError('取消点货失败', 500);
  }
}
