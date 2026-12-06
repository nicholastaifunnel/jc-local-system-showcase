import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { planLargeJob } from '@/lib/hotsnet-uploader/large-job-store';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const document = planLargeJob({
      prepareId: body.prepareId,
      dryRunId: body.dryRunId,
      productCodes: body.productCodes,
    });
    return jsonOk(
      {
        ...document,
        recoveredExisting: Boolean(document.recoveredExisting),
        message: document.recoveredExisting ? '已恢复现有任务' : '大批量任务已规划',
      },
      document.recoveredExisting ? 200 : 201,
    );
  } catch (error) {
    return hotsnetApiError(error);
  }
}
