import { ensureAppReady } from '@/lib/startup';
import { cleanupExpiredImages } from '@/lib/image-cleanup';
import { jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function POST() {
  ensureAppReady();
  const deleted = cleanupExpiredImages();
  return jsonOk({ deleted, success: true });
}
