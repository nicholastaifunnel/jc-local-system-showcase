import { ensureAppReady } from '@/lib/startup';
import { checkDatabaseIntegrity } from '@/lib/backup';
import { jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function GET() {
  ensureAppReady();
  const result = checkDatabaseIntegrity();
  return jsonOk(result);
}
