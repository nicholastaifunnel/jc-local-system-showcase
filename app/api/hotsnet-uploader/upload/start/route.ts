import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { startUpload } from '@/lib/hotsnet-uploader/process-manager';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    return jsonOk(
      startUpload({
        prepareId: body.prepareId,
        dryRunId: body.dryRunId,
        productCodes: body.productCodes,
        confirmUpload: body.confirmUpload,
        importConfirmed: body.importConfirmed,
      }),
      202,
    );
  } catch (error) {
    return hotsnetApiError(error);
  }
}
