import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { startDryRun } from '@/lib/hotsnet-uploader/process-manager';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { prepareId?: unknown };
    return jsonOk(startDryRun(body.prepareId), 202);
  } catch (error) {
    return hotsnetApiError(error);
  }
}
