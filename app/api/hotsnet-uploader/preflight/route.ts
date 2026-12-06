import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { rerunPreparedPreflight } from '@/lib/hotsnet-uploader/prepare';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { prepareId?: unknown };
    return jsonOk({ prepareId: body.prepareId, preflight: rerunPreparedPreflight(body.prepareId) });
  } catch (error) {
    return hotsnetApiError(error);
  }
}
