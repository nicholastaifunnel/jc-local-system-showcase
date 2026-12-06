import { jsonOk } from '@/lib/api-utils';
import { listCompletedExportRuns } from '@/lib/hotsnet-uploader/export-source';

export const runtime = 'nodejs';

export async function GET() {
  return jsonOk({ exportRuns: listCompletedExportRuns() });
}
