import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { stopRun } from '@/lib/hotsnet-uploader/process-manager';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ runId: string }> };

export async function POST(_request: Request, context: RouteContext) {
  try {
    return jsonOk(stopRun((await context.params).runId));
  } catch (error) {
    return hotsnetApiError(error);
  }
}
