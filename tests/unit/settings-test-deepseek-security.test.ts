import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  fakeKey: 'sk-STEP2-TEST-ENDPOINT-NEVER-RETURN-12345678',
  callDeepSeek: vi.fn(),
}));

vi.mock('@/lib/startup', () => ({ ensureAppReady: vi.fn() }));
vi.mock('@/lib/db', () => ({
  getSetting: (key: string) => key === 'deepseek_api_key' ? state.fakeKey : '',
}));
vi.mock('@/lib/deepseek', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/deepseek')>(),
  callDeepSeek: state.callDeepSeek,
}));

import { POST } from '@/app/api/settings/test-deepseek/route';

describe('DeepSeek connection-test response security', () => {
  beforeEach(() => {
    state.callDeepSeek.mockReset();
  });

  it('does not return the configured key on success', async () => {
    state.callDeepSeek.mockResolvedValue({ success: true, shortName: '测试短名' });
    const response = await POST(new Request('http://localhost/api/settings/test-deepseek', {
      method: 'POST',
      body: JSON.stringify({}),
      headers: { 'content-type': 'application/json' },
    }));
    const serialized = JSON.stringify(await response.json());

    expect(response.status).toBe(200);
    expect(serialized).not.toContain(state.fakeKey);
    expect(state.callDeepSeek).toHaveBeenCalledWith(
      state.fakeKey,
      expect.any(String),
      expect.any(String),
      expect.any(String),
      expect.any(String),
      expect.any(String),
      expect.any(String),
    );
  });

  it('does not return a supplied key on failure', async () => {
    state.callDeepSeek.mockResolvedValue({ success: false, error: 'synthetic connection failure' });
    const suppliedKey = 'sk-STEP2-SUPPLIED-NEVER-RETURN-87654321';
    const response = await POST(new Request('http://localhost/api/settings/test-deepseek', {
      method: 'POST',
      body: JSON.stringify({ apiKey: suppliedKey }),
      headers: { 'content-type': 'application/json' },
    }));
    const serialized = JSON.stringify(await response.json());

    expect(response.status).toBe(400);
    expect(serialized).not.toContain(suppliedKey);
    expect(serialized).not.toContain(state.fakeKey);
  });
});
