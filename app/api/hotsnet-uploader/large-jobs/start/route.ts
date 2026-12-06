import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { startLargeJob } from '@/lib/hotsnet-uploader/large-job-process';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const document = startLargeJob({
      largeJobId: body.largeJobId,
      confirmUpload: body.confirmUpload,
      importConfirmed: body.importConfirmed,
    });
    return jsonOk(
      {
        ...document,
        recoveredExisting: Boolean(document.recoveredExisting),
        message: document.recoveredExisting
          ? '已恢复现有任务'
          : '上传任务已建立，正在启动浏览器',
      },
      document.recoveredExisting ? 200 : 202,
    );
  } catch (error) {
    return hotsnetApiError(error);
  }
}
