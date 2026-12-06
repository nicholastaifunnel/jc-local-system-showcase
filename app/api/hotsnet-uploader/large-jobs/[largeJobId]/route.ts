import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { getLargeJob } from '@/lib/hotsnet-uploader/large-job-process';

export const runtime = 'nodejs';

export async function GET(_request: Request, context: { params: Promise<{ largeJobId: string }> }) {
  try {
    const { largeJobId } = await context.params;
    return jsonOk(getLargeJob(largeJobId));
  } catch (error) {
    return hotsnetApiError(error);
  }
}
