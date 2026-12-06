import { describe, expect, it } from 'vitest';
import { GET, POST } from '@/app/api/short-names/v2/preview/route';

describe('short-name V2 preview metadata route', () => {
  it('is read-only and advertises the fixed bounded plan', async () => {
    const response = await GET(new Request('http://localhost/api/short-names/v2/preview?mode=metadata'));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.planOnly).toBe(true);
    expect(body.networkCalls).toBe(0);
    expect(body.productionDbWrites).toBe(0);
    expect(body.sampleSize).toBe(20);
    expect(body.plannedRequestCount).toBe(40);
    expect(body.status).toBe('READY_FOR_BOUNDED_LIVE_EVAL_APPROVAL');
  });

  it('rejects POST so the endpoint cannot become a live evaluator by accident', async () => {
    const response = await POST();
    expect(response.status).toBe(405);
  });
});
