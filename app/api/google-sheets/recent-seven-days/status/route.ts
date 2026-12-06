import { jsonError, jsonOk } from '@/lib/api-utils';
import { getRecentSevenDayUploadJob } from '@/lib/google-sheets/recent-seven-day-job-store';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  ensureAppReady();
  const jobId = new URL(request.url).searchParams.get('jobId')?.trim() ?? '';
  if (!jobId) return jsonError('缺少 jobId');
  const job = getRecentSevenDayUploadJob(jobId);
  return job ? jsonOk(job) : jsonError('上传任务不存在或服务已重新启动', 404);
}
