import { ensureAppReady } from '@/lib/startup';
import { backupDatabase } from '@/lib/backup';
import { jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function POST() {
  ensureAppReady();
  const path = await backupDatabase();
  return jsonOk({ path, success: true });
}
