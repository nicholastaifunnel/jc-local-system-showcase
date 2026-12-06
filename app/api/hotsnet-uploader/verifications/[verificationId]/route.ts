import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { readVerification } from '@/lib/hotsnet-uploader/process-manager';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ verificationId: string }> };

export async function GET(_request: Request, context: RouteContext) {
  try {
    return jsonOk(readVerification((await context.params).verificationId));
  } catch (error) {
    return hotsnetApiError(error);
  }
}
