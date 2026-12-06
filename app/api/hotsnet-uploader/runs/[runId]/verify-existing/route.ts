import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { verifyExistingRun } from '@/lib/hotsnet-uploader/process-manager';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ runId: string }> };

export async function POST(_request: Request, context: RouteContext) {
  try {
    return jsonOk(verifyExistingRun((await context.params).runId), 202);
  } catch (error) {
    return hotsnetApiError(error);
  }
}
