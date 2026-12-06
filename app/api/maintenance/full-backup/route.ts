import { ensureAppReady } from '@/lib/startup';
import { createFullBackup } from '@/lib/backup';
import { jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function POST() {
  ensureAppReady();
  const path = await createFullBackup();
  return jsonOk({ path, success: true, formatVersion: 2 });
}
