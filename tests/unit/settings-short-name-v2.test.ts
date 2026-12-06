import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const state = vi.hoisted(() => ({
  rows: [] as Array<{ key: string; value: string }>,
  ensureAppReady: vi.fn(),
  setSetting: vi.fn((key: string, value: string) => {
    state.rows = [...state.rows.filter((row) => row.key !== key), { key, value }];
  }),
}));

vi.mock('@/lib/startup', () => ({ ensureAppReady: state.ensureAppReady }));
vi.mock('@/lib/db', () => ({
  getDb: () => ({
    prepare: () => ({ all: () => state.rows }),
  }),
  setSetting: state.setSetting,
}));

import { GET, PATCH } from '@/app/api/settings/route';

describe('short-name V2 settings entry', () => {
  beforeEach(() => {
    state.rows = [];
    state.ensureAppReady.mockClear();
    state.setSetting.mockClear();
  });

  it('exposes legacy by default without backfilling app_settings', async () => {
    const response = await GET();
    const body = (await response.json()) as {
      settings: {
        short_name_rule_preset: string;
        short_name_v2_candidate: {
          ruleVersion: string;
          promptSha256: string;
          productionStatus: string;
        };
      };
    };

    expect(response.status).toBe(200);
    expect(body.settings.short_name_rule_preset).toBe('legacy');
    expect(body.settings.short_name_v2_candidate.ruleVersion).toContain('v2');
    expect(body.settings.short_name_v2_candidate.promptSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(body.settings.short_name_v2_candidate.productionStatus).toBe('PRODUCTION_RULE_NOT_ACTIVATED');
    expect(state.setSetting).not.toHaveBeenCalled();
    expect(state.ensureAppReady).toHaveBeenCalledTimes(1);
  });

  it('rejects the old hyphen spelling and does not write it', async () => {
    const response = await PATCH(
      new Request('http://localhost/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ short_name_rule_preset: 'v2-candidate' }),
        headers: { 'content-type': 'application/json' },
      }),
    );

    expect(response.status).toBe(400);
    expect(state.setSetting).not.toHaveBeenCalled();
  });

  it('trims and saves the candidate only when PATCH explicitly includes it', async () => {
    const response = await PATCH(
      new Request('http://localhost/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ short_name_rule_preset: ' v2_candidate ' }),
        headers: { 'content-type': 'application/json' },
      }),
    );

    expect(response.status).toBe(200);
    expect(state.setSetting).toHaveBeenCalledWith('short_name_rule_preset', 'v2_candidate');
    const body = (await response.json()) as { settings: { short_name_rule_preset: string } };
    expect(body.settings.short_name_rule_preset).toBe('v2_candidate');
  });

  it('keeps the existing DeepSeek save fields independent from the preset', async () => {
    const response = await PATCH(
      new Request('http://localhost/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ deepseek_model: '  deepseek-chat  ', deepseek_prompt: 'existing prompt' }),
        headers: { 'content-type': 'application/json' },
      }),
    );

    expect(response.status).toBe(200);
    expect(state.setSetting).toHaveBeenCalledWith('deepseek_model', 'deepseek-chat');
    expect(state.setSetting).toHaveBeenCalledWith('deepseek_prompt', 'existing prompt');
    expect(state.setSetting).not.toHaveBeenCalledWith('short_name_rule_preset', expect.anything());
  });

  it('never serializes a configured DeepSeek key in GET', async () => {
    const fakeKey = 'sk-STEP2-SENTINEL-NEVER-RETURN-12345678';
    state.rows = [
      { key: 'deepseek_api_key', value: fakeKey },
      { key: 'deepseek_model', value: 'deepseek-chat' },
    ];

    const response = await GET();
    const body = await response.json() as { settings: Record<string, unknown> };

    expect(JSON.stringify(body)).not.toContain(fakeKey);
    expect(body.settings).not.toHaveProperty('deepseek_api_key');
    expect(body.settings.deepseek_api_key_configured).toBe(true);
    expect(body.settings.deepseek_api_key_masked).toBe('sk-S************5678');
  });

  it('preserves a configured key when PATCH updates ordinary settings', async () => {
    const fakeKey = 'sk-STEP2-KEEP-THIS-KEY-12345678';
    state.rows = [{ key: 'deepseek_api_key', value: fakeKey }];

    const response = await PATCH(new Request('http://localhost/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ exchange_rate: '1.7000', deepseek_model: ' deepseek-chat ' }),
      headers: { 'content-type': 'application/json' },
    }));
    const serialized = JSON.stringify(await response.json());

    expect(response.status).toBe(200);
    expect(serialized).not.toContain(fakeKey);
    expect(state.rows.find((row) => row.key === 'deepseek_api_key')?.value).toBe(fakeKey);
    expect(state.setSetting).not.toHaveBeenCalledWith('deepseek_api_key', expect.anything());
  });

  it('does not store a masked placeholder but accepts an explicit new key', async () => {
    const oldKey = 'sk-STEP2-OLD-KEY-12345678';
    const newKey = 'sk-STEP2-NEW-KEY-87654321';
    state.rows = [{ key: 'deepseek_api_key', value: oldKey }];

    const maskedResponse = await PATCH(new Request('http://localhost/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ deepseek_api_key: 'sk-S************5678', exchange_rate: '1.6' }),
      headers: { 'content-type': 'application/json' },
    }));
    expect(maskedResponse.status).toBe(200);
    expect(state.rows.find((row) => row.key === 'deepseek_api_key')?.value).toBe(oldKey);

    const newResponse = await PATCH(new Request('http://localhost/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ deepseek_api_key: `  ${newKey}  ` }),
      headers: { 'content-type': 'application/json' },
    }));
    const newBody = await newResponse.json() as { settings: Record<string, unknown> };
    expect(state.rows.find((row) => row.key === 'deepseek_api_key')?.value).toBe(newKey);
    expect(JSON.stringify(newBody)).not.toContain(newKey);
    expect(newBody.settings.deepseek_api_key_configured).toBe(true);
  });

  it('reports an unconfigured key without returning a raw key field', async () => {
    const body = await (await GET()).json() as { settings: Record<string, unknown> };
    expect(body.settings.deepseek_api_key_configured).toBe(false);
    expect(body.settings.deepseek_api_key_masked).toBe('');
    expect(body.settings).not.toHaveProperty('deepseek_api_key');
  });

  it('keeps the browser key input empty and separate from fetched settings', () => {
    const page = fs.readFileSync(path.join(process.cwd(), 'app/settings/page.tsx'), 'utf8');
    expect(page).toContain("const [deepseekApiKeyDraft, setDeepseekApiKeyDraft] = useState('')");
    expect(page).toContain('value={deepseekApiKeyDraft}');
    expect(page).toContain('已配置；留空不修改');
    expect(page).not.toContain('settings.deepseek_api_key ||');
  });

  it('does not echo a key supplied alongside an invalid setting', async () => {
    const fakeKey = 'sk-STEP2-ERROR-RESPONSE-12345678';
    const response = await PATCH(new Request('http://localhost/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ deepseek_api_key: fakeKey, short_name_rule_preset: 'invalid' }),
      headers: { 'content-type': 'application/json' },
    }));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain(fakeKey);
    expect(state.setSetting).not.toHaveBeenCalled();
  });
});
