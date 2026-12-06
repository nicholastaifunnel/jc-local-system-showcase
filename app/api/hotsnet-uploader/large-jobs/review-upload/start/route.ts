import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { startIntegratedLargeJob } from '@/lib/hotsnet-uploader/large-job-process';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const document = startIntegratedLargeJob({
      prepareId: body.prepareId,
      productCodes: body.productCodes,
      importConfirmed: body.importConfirmed,
      confirmUpload: body.confirmUpload,
    });
    return jsonOk({
      ...document,
      recoveredExisting: Boolean(document.recoveredExisting),
      message: document.recoveredExisting
        ? '已恢复同一次审核并上传任务'
        : '审核并上传任务已建立，正在启动浏览器',
    }, document.recoveredExisting ? 200 : 202);
  } catch (error) {
    return hotsnetApiError(error);
  }
}
