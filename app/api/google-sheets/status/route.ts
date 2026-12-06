import { jsonOk } from '@/lib/api-utils';
import { getStatusSummary } from '@/lib/google-sheets/sync-engine';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function GET() {
  ensureAppReady();
  return jsonOk(getStatusSummary());
}
