import { jsonOk } from '@/lib/api-utils';
import { hotsnetApiError } from '@/lib/hotsnet-uploader/api';
import { stopLargeJob } from '@/lib/hotsnet-uploader/large-job-process';

export const runtime = 'nodejs';

export async function POST(_request: Request, context: { params: Promise<{ largeJobId: string }> }) {
  try {
    const { largeJobId } = await context.params;
    return jsonOk(stopLargeJob(largeJobId));
  } catch (error) {
    return hotsnetApiError(error);
  }
}
