import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { prepareExportUpload } from '@/lib/hotsnet-uploader/prepare';
import { preparedSelectionView } from '@/lib/hotsnet-uploader/selection';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { exportRunId?: unknown };
    return jsonOk(preparedSelectionView(await prepareExportUpload(body.exportRunId)), 201);
  } catch (error) {
    return hotsnetApiError(error);
  }
}
