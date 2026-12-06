import { jsonError, jsonOk } from '@/lib/api-utils';
import { logger } from '@/lib/logger';
import { scanSystemOrderSource } from '@/lib/system-order-import-source';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return jsonOk(await scanSystemOrderSource());
  } catch (error) {
    const details = error instanceof Error ? error.message : String(error);
    logger.error('System order source scan failed', { details, error });
    return jsonError('系统订单来源扫描失败', 500, details);
  }
}
