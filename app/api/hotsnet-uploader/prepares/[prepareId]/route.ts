import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { readPrepare } from '@/lib/hotsnet-uploader/prepare';
import { preparedSelectionView } from '@/lib/hotsnet-uploader/selection';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ prepareId: string }> };

export async function GET(_request: Request, context: RouteContext) {
  try {
    return jsonOk(preparedSelectionView(readPrepare((await context.params).prepareId)));
  } catch (error) {
    return hotsnetApiError(error);
  }
}
