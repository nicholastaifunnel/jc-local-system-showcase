import crypto from 'crypto';
import {
  executeRecentSevenDaySheetUpload,
  type RecentSevenDayProgress,
  type RecentSevenDayUploadResult,
} from './recent-seven-day-upload';
import { getActiveGoogleSheetsUpload, GOOGLE_SHEETS_UPLOAD_ALREADY_RUNNING } from './upload-lock';

export interface RecentSevenDayUploadJob {
  jobId: string;
  state: 'RUNNING' | 'COMPLETED' | 'FAILED';
  createdAt: string;
  updatedAt: string;
  progress: RecentSevenDayProgress;
  result: RecentSevenDayUploadResult | null;
  error: string | null;
}

const jobs = new Map<string, RecentSevenDayUploadJob>();
const MAX_JOBS = 20;
const POST_WRITE_READ_DELAY_MS = 1_300;

function trimJobs(): void {
  if (jobs.size <= MAX_JOBS) return;
  const completed = [...jobs.values()]
    .filter((job) => job.state !== 'RUNNING')
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  while (jobs.size > MAX_JOBS && completed.length > 0) {
    jobs.delete(completed.shift()!.jobId);
  }
}

export function startRecentSevenDayUploadJob(planFingerprint: string): RecentSevenDayUploadJob {
  if (!planFingerprint.trim()) throw new Error('缺少 planFingerprint，请重新预览');
  if (getActiveGoogleSheetsUpload() || [...jobs.values()].some((job) => job.state === 'RUNNING')) {
    throw new Error(`${GOOGLE_SHEETS_UPLOAD_ALREADY_RUNNING}: 另一个 Google Sheets 上传任务正在执行`);
  }
  const now = new Date().toISOString();
  const job: RecentSevenDayUploadJob = {
    jobId: crypto.randomUUID(),
    state: 'RUNNING',
    createdAt: now,
    updatedAt: now,
    progress: { current: 0, total: 0, orderNo: null, quotaBackoff: null },
    result: null,
    error: null,
  };
  jobs.set(job.jobId, job);
  trimJobs();
  void executeRecentSevenDaySheetUpload({
    planFingerprint,
    timing: { postWriteReadDelayMs: POST_WRITE_READ_DELAY_MS },
    onProgress(progress) {
      job.progress = { ...progress };
      job.updatedAt = new Date().toISOString();
    },
  }).then((result) => {
    job.state = 'COMPLETED';
    job.result = result;
    job.updatedAt = new Date().toISOString();
  }).catch((error) => {
    job.state = 'FAILED';
    job.error = error instanceof Error ? error.message : '最近 7 天上传失败';
    job.updatedAt = new Date().toISOString();
  });
  return { ...job, progress: { ...job.progress } };
}

export function getRecentSevenDayUploadJob(jobId: string): RecentSevenDayUploadJob | null {
  const job = jobs.get(jobId);
  return job ? { ...job, progress: { ...job.progress } } : null;
}

export function resetRecentSevenDayUploadJobsForTests(): void {
  jobs.clear();
}
