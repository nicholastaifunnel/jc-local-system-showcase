import { jsonOk } from '@/lib/api-utils';
import { activeProcessSummary, uploaderHealth } from '@/lib/hotsnet-uploader/process-manager';

export const runtime = 'nodejs';

export async function GET() {
  return jsonOk({ ...uploaderHealth(), activeProcess: activeProcessSummary() });
}
