import { describe, expect, it } from 'vitest';
import { parseJsonResponse } from '@/lib/fetch-json-client';

function mockResponse(body: string, init?: { status?: number; contentType?: string }) {
  return new Response(body, {
    status: init?.status ?? 200,
    headers: { 'content-type': init?.contentType ?? 'application/json' },
  });
}

describe('parseJsonResponse', () => {
  it('returns Chinese error for empty body', async () => {
    const result = await parseJsonResponse(mockResponse('   ', { contentType: 'application/json' }));
    expect(result.ok).toBe(false);
    expect(result.error).toContain('服务器没有返回内容');
  });

  it('returns Chinese error for non-JSON body', async () => {
    const result = await parseJsonResponse(mockResponse('<html>error</html>', { contentType: 'text/html', status: 500 }));
    expect(result.ok).toBe(false);
    expect(result.error).toContain('非JSON错误');
    expect(result.error).toContain('500');
  });

  it('returns Chinese error for invalid JSON', async () => {
    const result = await parseJsonResponse(mockResponse('{not json', { contentType: 'application/json' }));
    expect(result.ok).toBe(false);
    expect(result.error).toContain('无法解析为JSON');
  });

  it('parses valid JSON', async () => {
    const result = await parseJsonResponse<{ success: boolean }>(
      mockResponse(JSON.stringify({ success: true })),
    );
    expect(result.ok).toBe(true);
    expect(result.data?.success).toBe(true);
  });
});
