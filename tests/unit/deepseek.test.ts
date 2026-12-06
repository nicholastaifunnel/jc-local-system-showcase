import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  parseDeepSeekResponse,
  parseShortNameResponse,
  callDeepSeek,
  callDeepSeekForProduct,
  extractAssistantText,
  extractFinalContent,
  isContaminatedShortName,
  SHORT_NAME_MAX_TOKENS,
  summarizeFailureReasons,
  mapDeepSeekHttpError,
  InvalidAiOutputError,
  SHORT_NAME_OUTPUT_CONTRACT,
  buildDeepSeekMessages,
} from '@/lib/deepseek';

describe('parseShortNameResponse', () => {
  it('parses strict shortName JSON', () => {
    expect(parseShortNameResponse('{"shortName":"帆布袋 | 红色 | 大号"}')).toBe('帆布袋 | 红色 | 大号');
  });

  it('accepts legacy short_name JSON key', () => {
    expect(parseShortNameResponse('{"short_name":"收纳袋 | 蓝色 | 大号"}')).toBe('收纳袋 | 蓝色 | 大号');
  });

  it('accepts safe single-line plain text', () => {
    expect(parseShortNameResponse('星星人皮革平摊本-A5-04')).toBe('星星人皮革平摊本-A5-04');
  });

  it('rejects empty final content', () => {
    expect(() => parseShortNameResponse('')).toThrow(InvalidAiOutputError);
    expect(() => parseShortNameResponse('   ')).toThrow(InvalidAiOutputError);
  });

  it('rejects prefixed answers and analysis prose', () => {
    expect(() => parseShortNameResponse('最终短名：A5皮面笔记本-星星人-01')).toThrow(InvalidAiOutputError);
    expect(() =>
      parseShortNameResponse('我们根据规则处理。最终短名可能是 A5皮面笔记本-星星人-01'),
    ).toThrow(InvalidAiOutputError);
  });

  it('rejects analysis JSON and markdown fences with prose', () => {
    expect(() =>
      parseShortNameResponse('{"analysis":"思考","shortName":"贴纸"}'),
    ).toThrow(InvalidAiOutputError);
    expect(() =>
      parseShortNameResponse('说明如下\n```json\n{"shortName":"贴纸"}\n```'),
    ).toThrow(InvalidAiOutputError);
  });

  it('does not extract short names from embedded analysis text', () => {
    expect(() =>
      parseShortNameResponse('说明文字 {"short_name":"收纳袋 | 蓝色 | 大号"}'),
    ).toThrow(InvalidAiOutputError);
  });
});

describe('parseDeepSeekResponse compatibility wrapper', () => {
  it('returns null instead of throwing', () => {
    expect(parseDeepSeekResponse('')).toBeNull();
    expect(parseDeepSeekResponse('{"shortName":"测试短名"}')).toBe('测试短名');
  });
});

describe('extractFinalContent', () => {
  it('uses only message.content and never reasoning_content', () => {
    expect(
      extractFinalContent({
        content: '{"shortName":"收纳袋 | 蓝色 | 大号"}',
        reasoning_content: '我们根据规则处理……',
      }),
    ).toEqual({
      content: '{"shortName":"收纳袋 | 蓝色 | 大号"}',
      reasoningContentPresent: true,
    });

    expect(
      extractFinalContent({
        content: '',
        reasoning_content: '分析后输出 {"short_name":"贴纸 | 红色 | 大号"}',
      }),
    ).toEqual({ content: '', reasoningContentPresent: true });

    expect(extractAssistantText({ content: '', reasoning_content: '整段推理' })).toBe('');
  });
});

describe('isContaminatedShortName', () => {
  it('flags analysis dumps and keeps normal short names', () => {
    expect(isContaminatedShortName('星星人皮革平摊本-A5-04')).toBe(false);
    expect(isContaminatedShortName('B5笔记本-星星人-01')).toBe(false);
    expect(
      isContaminatedShortName(
        '我们根据规则处理。商品原始名称：春日绿意信封信纸。首先识别具体品类。',
      ),
    ).toBe(true);
    expect(isContaminatedShortName(`${'很长的分析文字'.repeat(20)}`)).toBe(true);
  });
});

describe('output contract messages', () => {
  it('uses a fixed system contract and places product data last', () => {
    const messages = buildDeepSeekMessages('自定义命名规则', '名称', '红', '大');
    expect(messages[0]).toEqual({ role: 'system', content: SHORT_NAME_OUTPUT_CONTRACT });
    expect(messages[1].content).toContain('自定义命名规则');
    expect(messages[1].content).toContain('--- 当前商品 ---');
    expect(messages).toHaveLength(2);
  });

  it('places a machine-generated semantic correction after the product data', () => {
    const messages = buildDeepSeekMessages('固定命名规则', '商品', '', '规格', {
      retry: true,
      correctionInstruction: '不要把供应商起批数量当成直播销售规格。',
    });
    expect(messages[1].content).toContain('--- 当前商品 ---');
    expect(messages[1].content).toContain('不要把供应商起批数量当成直播销售规格。');
    expect(messages[1].content).not.toContain('上一条输出未通过格式或安全校验');
  });
});

describe('summarizeFailureReasons', () => {
  it('returns single shared reason', () => {
    expect(summarizeFailureReasons(['DeepSeek返回401，API Key无效', 'DeepSeek返回401，API Key无效'])).toBe(
      'DeepSeek返回401，API Key无效',
    );
  });

  it('returns mixed reason hint', () => {
    expect(summarizeFailureReasons(['错误A', '错误B'])).toBe('存在多种失败原因，查看应用日志。');
  });
});

describe('callDeepSeek', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns clear message when API key missing', async () => {
    const result = await callDeepSeek('', 'deepseek-chat', 'prompt', '名称', '红', '大');
    expect(result.success).toBe(false);
    expect(result.error).toContain('API Key尚未设置');
  });

  it('trims API key whitespace and sends output contract', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: { content: '{"shortName":"测试 | 红 | 大"}' } }] }),
      }),
    );

    const result = await callDeepSeek('  test-key  ', 'deepseek-chat', 'prompt', '名称', '红', '大');
    expect(result.success).toBe(true);
    expect(result.shortName).toBe('测试 | 红 | 大');
    const fetchMock = vi.mocked(fetch);
    const headers = (fetchMock.mock.calls[0][1]?.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-key');
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
      messages: Array<{ role: string; content: string }>;
      response_format: { type: string };
      max_tokens: number;
      thinking: { type: string };
      stream?: boolean;
      temperature?: number;
      reasoning_effort?: unknown;
    };
    expect(body.messages[0].content).toBe(SHORT_NAME_OUTPUT_CONTRACT);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.max_tokens).toBe(SHORT_NAME_MAX_TOKENS);
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.stream).toBe(false);
    expect(body.temperature).toBe(0.1);
  });

  it('maps 401 to Chinese reason', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    const result = await callDeepSeek('test-key', 'deepseek-chat', 'prompt', '名称', '红', '大');
    expect(result.error).toBe(mapDeepSeekHttpError(401));
  });

  it('maps 429 to Chinese reason', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429 }));
    const result = await callDeepSeek('test-key', 'deepseek-chat', 'prompt', '名称', '红', '大');
    expect(result.error).toBe(mapDeepSeekHttpError(429));
  });

  it('maps timeout to Chinese reason', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Object.assign(new Error('Timeout'), { name: 'TimeoutError' })));
    const result = await callDeepSeek('test-key', 'deepseek-chat', 'prompt', '名称', '红', '大');
    expect(result.error).toContain('超时');
  });

  it('fails when content empty even if reasoning_content has text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: '',
                reasoning_content: '最终 {"short_name":"收纳袋 | 蓝色 | 大号"}',
              },
            },
          ],
        }),
      }),
    );

    const result = await callDeepSeek('test-key', 'deepseek-v4-flash', 'prompt', '名称', '蓝', '大');
    expect(result.success).toBe(false);
    expect(result.shortName).toBeUndefined();
    expect(result.error).toContain('分析过程');
  });

  it('treats blank content as failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: { content: '   ' } }] }),
      }),
    );

    const result = await callDeepSeek('test-key', 'deepseek-chat', 'prompt', '名称', '红', '大');
    expect(result.success).toBe(false);
    expect(result.error).toBe('DeepSeek返回空内容');
  });

  it('retains the exact final content when the legacy parser rejects it', async () => {
    const raw = '{"shortName":"候选","extra":"分析证据"}';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: raw } }] }),
    }));
    const result = await callDeepSeekForProduct({ apiKey: 'test-key', model: 'deepseek-chat', namingPrompt: 'prompt', name: '名称', color: '红', spec: '大' });
    expect(result.success).toBe(false);
    expect(result.finalContent).toBe(raw);
  });
});
