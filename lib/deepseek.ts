import { logger } from '@/lib/logger';

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-chat';
export const BATCH_SIZE = 5;
export const REQUEST_TIMEOUT_MS = 60_000;
export const SHORT_NAME_CONCURRENCY = 4;
export const SHORT_NAME_MAX_TOKENS = 128;
export const SHORT_NAME_TEMPERATURE = 0.1;

/** Hard cap for an accepted live short name (analysis dumps are 1000+ chars). */
export const MAX_SHORT_NAME_LENGTH = 80;

/**
 * Immutable output contract. Always sent as a separate system message and must
 * not be overridden by the user-editable naming-rule prompt.
 */
export const SHORT_NAME_OUTPUT_CONTRACT = `你只负责返回最终直播短名。
严格要求：
1. 只输出最终短名。
2. 不要解释。
3. 不要分析。
4. 不要列步骤。
5. 不要重复商品资料。
6. 不要使用Markdown。
7. 不要使用代码块。
8. 不要输出多个候选。
9. 不要输出“最终答案：”或“最终短名：”。
10. 必须只输出一行JSON：{"shortName":"最终直播短名"}`;

export const RETRY_CORRECTION_INSTRUCTION =
  '上一条输出未通过格式或安全校验。请只返回符合契约的一行 JSON，不要解释。';

export const DEFAULT_DEEPSEEK_PROMPT = `你是商品信息提取助手。输入包含"名称"、"颜色"、"规格"三字段。请提取核心品名（从名称中提取，不超过5个字），然后与颜色、规格拼接成短标题。
格式：[核心品名] | [颜色] | [规格]
规则：
1. 核心品名从名称中取最核心的名词（如"帆布袋"、"贴纸"、"马克笔"）。
2. 颜色和规格直接使用对应字段的值，若字段为空则跳过。
3. 如果颜色或规格的值是"无"、"无规格"、"没有"、"-"、"N/A"，视为空并跳过。
4. 不要删除、修改或缩写颜色和规格的内容，保留原样。
5. 不限制长度。
6. 命名规则由本提示决定；最终返回格式由系统输出契约单独控制。`;

export class InvalidAiOutputError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = 'InvalidAiOutputError';
    this.code = code;
  }
}

export function buildUserPrompt(name: string, color: string, spec: string): string {
  return `名称：${name.trim()}
颜色：${color.trim() || ''}
规格：${spec.trim() || ''}`;
}

export function clampShortNameConcurrency(value: number): number {
  return Math.min(6, Math.max(1, Math.floor(value) || SHORT_NAME_CONCURRENCY));
}

export function maxTokensForModel(_model: string): number {
  return SHORT_NAME_MAX_TOKENS;
}

export interface DeepSeekMessage {
  content?: string | null;
  reasoning_content?: string | null;
}

const ANALYSIS_MARKERS = [
  '我们根据',
  '我们需根据',
  '商品原始名称',
  '首先识别',
  '根据示例',
  '我倾向于',
  '最终短名可能是',
  '规则要求',
  '根据规则',
  '分析过程',
  '思考过程',
  '先提取',
  '先分析',
  '首先，',
  '首先清理',
  '需要清理',
  '最终答案',
  '最终短名：',
  '最终短名:',
  'reasoning',
];

/** Detect AI analysis / reasoning text wrongly stored as a live short name. */
export function isContaminatedShortName(value: string | null | undefined): boolean {
  if (value == null) return false;
  const text = value.trim();
  if (!text) return false;
  if (text.includes('\n') || text.includes('\r')) return true;
  if (text.length > MAX_SHORT_NAME_LENGTH) return true;
  if (/^```/.test(text) || /```$/.test(text)) return true;
  if (/最终短名\s*[:：]/.test(text) || /最终答案\s*[:：]/.test(text)) return true;
  if (/^\s*\{[\s\S]*"analysis"\s*:/.test(text)) return true;
  return ANALYSIS_MARKERS.some((marker) => text.includes(marker));
}

function looksLikeSafePlainShortName(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.includes('\n') || trimmed.includes('\r')) return false;
  if (trimmed.length > MAX_SHORT_NAME_LENGTH) return false;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return false;
  if (trimmed.includes('{') || trimmed.includes('}')) return false;
  if (/short[_ ]?name/i.test(trimmed)) return false;
  if (/^```/.test(trimmed)) return false;
  if (/最终短名\s*[:：]/.test(trimmed) || /最终答案\s*[:：]/.test(trimmed)) return false;
  if (isContaminatedShortName(trimmed)) return false;
  // Reject multi-sentence analysis leftovers.
  if ((trimmed.match(/[。；;]/g) ?? []).length >= 2) return false;
  return true;
}

function unwrapJsonCandidate(raw: string): string {
  let text = raw.trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) text = fenced[1].trim();
  return text;
}

function readShortNameField(parsed: Record<string, unknown>): string | null {
  const keys = ['shortName', 'short_name'] as const;
  for (const key of keys) {
    const value = parsed[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Strict parser for DeepSeek final answer text.
 * Only call with message.content — never reasoning_content.
 */
export function parseShortNameResponse(content: string | null | undefined): string {
  const finalContent = content?.trim() ?? '';
  if (!finalContent) {
    throw new InvalidAiOutputError('empty_final_content', 'DeepSeek返回空的最终内容');
  }

  const unwrapped = unwrapJsonCandidate(finalContent);

  // Reject markdown fences that still contain prose outside a pure JSON object.
  if (/```/.test(finalContent) && !/^```(?:json)?\s*\{[\s\S]*\}\s*```$/i.test(finalContent.trim())) {
    throw new InvalidAiOutputError('markdown_or_analysis', 'DeepSeek返回了分析或Markdown内容');
  }

  try {
    const parsed = JSON.parse(unwrapped) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object') {
      if ('analysis' in parsed || 'reasoning' in parsed || 'steps' in parsed) {
        throw new InvalidAiOutputError('analysis_json', 'DeepSeek返回了含分析字段的JSON');
      }
      const shortName = readShortNameField(parsed);
      if (!shortName) {
        throw new InvalidAiOutputError('missing_short_name_field', 'DeepSeek JSON缺少 shortName');
      }
      if (isContaminatedShortName(shortName) || !looksLikeSafePlainShortName(shortName)) {
        throw new InvalidAiOutputError('unsafe_short_name', 'DeepSeek shortName 未通过安全校验');
      }
      // Extra keys beyond the contract are rejected to avoid analysis payloads.
      const allowed = new Set(['shortName', 'short_name']);
      const unexpected = Object.keys(parsed).filter((key) => !allowed.has(key));
      if (unexpected.length > 0) {
        throw new InvalidAiOutputError('unexpected_json_keys', 'DeepSeek JSON包含额外字段');
      }
      return shortName;
    }
  } catch (err) {
    if (err instanceof InvalidAiOutputError) throw err;
    // not JSON — maybe plain single-line short name
  }

  if (unwrapped.startsWith('{')) {
    throw new InvalidAiOutputError('invalid_json', 'DeepSeek返回了无法解析的JSON');
  }

  // Compatibility: single-line plain text only, with full safety checks.
  if (!looksLikeSafePlainShortName(unwrapped)) {
    throw new InvalidAiOutputError('unsafe_plain_text', 'DeepSeek返回了不可用的短名文本');
  }

  // Reject prefixed forms such as "最终短名：xxx"
  if (/[:：]/.test(unwrapped) && /最终|答案|短名\s*[:：]/.test(unwrapped)) {
    throw new InvalidAiOutputError('prefixed_answer', 'DeepSeek返回了带前缀的短名');
  }

  return unwrapped;
}

/**
 * @deprecated Use parseShortNameResponse. Kept as a thin wrapper for older imports.
 */
export function parseDeepSeekResponse(content: string): string | null {
  try {
    return parseShortNameResponse(content);
  } catch {
    return null;
  }
}

/**
 * Only message.content is a final-answer candidate.
 * reasoning_content is analysis and must be discarded.
 */
export function extractFinalContent(message?: DeepSeekMessage | null): {
  content: string;
  reasoningContentPresent: boolean;
} {
  const reasoningContentPresent = Boolean(message?.reasoning_content?.trim());
  const content = message?.content?.trim() ?? '';
  return { content, reasoningContentPresent };
}

/** @deprecated Never use reasoning_content. Prefer extractFinalContent. */
export function extractAssistantText(message?: DeepSeekMessage): string {
  return extractFinalContent(message).content;
}

export function mapDeepSeekHttpError(status: number): string {
  if (status === 401) return 'DeepSeek返回401，API Key无效';
  if (status === 403) return 'DeepSeek返回403，API Key无权限';
  if (status === 404) return 'DeepSeek返回404，模型名称无效';
  if (status === 429) return 'DeepSeek返回429，请求额度或频率受限';
  if (status >= 500) return `DeepSeek服务异常（${status}），请稍后重试`;
  return `DeepSeek API 返回 ${status}`;
}

export function mapDeepSeekNetworkError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || /timeout/i.test(err.message)) {
      return 'DeepSeek请求超时，请稍后重试';
    }
    if (/fetch failed|ENOTFOUND|ECONNREFUSED|network/i.test(err.message)) {
      return '网络无法连接DeepSeek，请检查网络';
    }
    return err.message;
  }
  return String(err);
}

export function summarizeFailureReasons(errors: string[]): string | null {
  if (errors.length === 0) return null;
  const unique = [...new Set(errors.filter(Boolean))];
  if (unique.length === 1) return unique[0];
  return '存在多种失败原因，查看应用日志。';
}

export function buildDeepSeekMessages(
  namingPrompt: string,
  name: string,
  color: string,
  spec: string,
  opts: { productId?: number; retry?: boolean; correctionInstruction?: string } = {},
) {
  const userRules = namingPrompt.trim() || DEFAULT_DEEPSEEK_PROMPT;
  // Keep fixed naming rules first for cache hits; put all dynamic product facts last.
  const dynamicBlock = [
    '--- 当前商品 ---',
    opts.productId != null ? `商品ID：${opts.productId}（仅用于系统对应，不要复述）` : null,
    `原始名称：${name.trim()}`,
    `颜色：${(color || '').trim()}`,
    `规格：${(spec || '').trim()}`,
  ]
    .filter(Boolean)
    .join('\n');
  const retryCorrection = opts.correctionInstruction?.trim()
    ? `\n${opts.correctionInstruction.trim()}`
    : opts.retry ? `\n${RETRY_CORRECTION_INSTRUCTION}` : '';
  return [
    { role: 'system' as const, content: SHORT_NAME_OUTPUT_CONTRACT },
    {
      role: 'user' as const,
      content: `${userRules}\n\n${dynamicBlock}${retryCorrection}`,
    },
  ];
}

export function validateGeneratedShortName(
  value: string,
): { ok: true; shortName: string } | { ok: false; code: string } {
  const shortName = value.trim();
  if (!shortName) return { ok: false, code: 'invalid_short_name' };
  if (shortName.length > MAX_SHORT_NAME_LENGTH) return { ok: false, code: 'short_name_too_long' };
  if (/^\d+(\.\d+)?$/.test(shortName)) return { ok: false, code: 'invalid_short_name' };
  if (isContaminatedShortName(shortName) || !looksLikeSafePlainShortName(shortName)) {
    return { ok: false, code: 'invalid_short_name' };
  }
  return { ok: true, shortName };
}

export interface DeepSeekCallResult {
  success: boolean;
  shortName?: string;
  error?: string;
  errorCode?:
    | 'empty_final_content'
    | 'invalid_json_output'
    | 'reasoning_output_detected'
    | 'request_timeout'
    | 'http_429'
    | 'http_5xx'
    | 'network_error'
    | 'authentication_failed'
    | 'configuration_error'
    | 'invalid_short_name'
    | 'short_name_too_long'
    | 'unknown_error';
  httpStatus?: number;
  finishReason?: string;
  durationMs: number;
  reasoningContentPresent: boolean;
  /** The exact assistant final content, retained only for V2 strict gating/audit. */
  finalContent?: string;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    prompt_cache_hit_tokens: number;
    prompt_cache_miss_tokens: number;
  };
}

function invalidOutputCode(code: string): DeepSeekCallResult['errorCode'] {
  if (code === 'empty_final_content') return 'empty_final_content';
  if (code === 'invalid_json') return 'invalid_json_output';
  if (code === 'unsafe_short_name') return 'invalid_short_name';
  return 'invalid_json_output';
}

export async function callDeepSeekForProduct(input: {
  apiKey: string;
  model: string;
  namingPrompt: string;
  name: string;
  color: string;
  spec: string;
  productId?: number;
  retry?: boolean;
  /** Optional machine-generated V2 semantic correction; never contains a secret. */
  correctionInstruction?: string;
  baseUrl?: string;
  timeoutMs?: number;
}): Promise<DeepSeekCallResult> {
  const startedAt = Date.now();
  const result = (partial: Omit<DeepSeekCallResult, 'durationMs' | 'reasoningContentPresent'> & {
    reasoningContentPresent?: boolean;
  }): DeepSeekCallResult => ({
    ...partial,
    durationMs: Date.now() - startedAt,
    reasoningContentPresent: partial.reasoningContentPresent ?? false,
  });
  const trimmedKey = input.apiKey.trim();
  if (!trimmedKey) {
    return result({
      success: false,
      error: 'DeepSeek API Key尚未设置，请到「设置」页面填写',
      errorCode: 'configuration_error',
    });
  }
  const resolvedModel = input.model.trim() || DEFAULT_DEEPSEEK_MODEL;
  try {
    const response = await fetch(`${(input.baseUrl ?? DEEPSEEK_BASE_URL).replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${trimmedKey}` },
      body: JSON.stringify({
        model: resolvedModel,
        messages: buildDeepSeekMessages(input.namingPrompt, input.name, input.color, input.spec, {
          productId: input.productId,
          retry: input.retry,
          correctionInstruction: input.correctionInstruction,
        }),
        response_format: { type: 'json_object' },
        temperature: SHORT_NAME_TEMPERATURE,
        max_tokens: SHORT_NAME_MAX_TOKENS,
        stream: false,
        thinking: { type: 'disabled' },
      }),
      signal: AbortSignal.timeout(input.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const errorCode =
        response.status === 401 || response.status === 403
          ? 'authentication_failed'
          : response.status === 429
            ? 'http_429'
            : response.status >= 500
              ? 'http_5xx'
              : response.status === 404
                ? 'configuration_error'
                : 'unknown_error';
      return result({ success: false, error: mapDeepSeekHttpError(response.status), errorCode, httpStatus: response.status });
    }
    const data = (await response.json()) as {
      choices?: Array<{ message?: DeepSeekMessage; finish_reason?: string }>;
      usage?: DeepSeekCallResult['usage'] & {
        prompt_tokens_details?: { cached_tokens?: number };
      };
    };
    const choice = data.choices?.[0];
    const { content, reasoningContentPresent } = extractFinalContent(choice?.message);
    if (reasoningContentPresent) logger.info('DeepSeek response metadata', { reasoning_content_present: true });
    const usage = data.usage
      ? {
          prompt_tokens: Number(data.usage.prompt_tokens ?? 0),
          completion_tokens: Number(data.usage.completion_tokens ?? 0),
          prompt_cache_hit_tokens: Number(
            data.usage.prompt_cache_hit_tokens ?? data.usage.prompt_tokens_details?.cached_tokens ?? 0,
          ),
          prompt_cache_miss_tokens: Number(data.usage.prompt_cache_miss_tokens ?? 0),
        }
      : undefined;
    try {
      const parsed = parseShortNameResponse(content);
      const validated = validateGeneratedShortName(parsed);
      if (!validated.ok) {
        return result({
          success: false,
          error: 'DeepSeek返回的短名未通过安全校验',
          errorCode: validated.code as DeepSeekCallResult['errorCode'],
          finalContent: content,
          finishReason: choice?.finish_reason,
          reasoningContentPresent,
          usage,
        });
      }
      return result({
        success: true,
        shortName: validated.shortName,
        finalContent: content,
        finishReason: choice?.finish_reason,
        reasoningContentPresent,
        usage,
      });
    } catch (err) {
      const outputError = err instanceof InvalidAiOutputError ? err : null;
      const empty = outputError?.code === 'empty_final_content';
      return result({
        success: false,
        error: empty
          ? reasoningContentPresent
            ? 'DeepSeek未返回最终短名（仅有分析过程，已丢弃）'
            : 'DeepSeek返回空内容'
          : outputError?.message ?? 'DeepSeek返回内容无法解析为短名',
        errorCode: empty && reasoningContentPresent ? 'reasoning_output_detected' : invalidOutputCode(outputError?.code ?? ''),
        finalContent: content,
        finishReason: choice?.finish_reason,
        reasoningContentPresent,
        usage,
      });
    }
  } catch (err) {
    const timeout = err instanceof Error && (err.name === 'TimeoutError' || /timeout/i.test(err.message));
    return result({
      success: false,
      error: mapDeepSeekNetworkError(err),
      errorCode: timeout ? 'request_timeout' : 'network_error',
    });
  }
}

export async function callDeepSeek(
  apiKey: string,
  model: string,
  systemPrompt: string,
  name: string,
  color: string,
  spec: string,
  baseUrl = DEEPSEEK_BASE_URL,
): Promise<{ success: boolean; shortName?: string; error?: string }> {
  const result = await callDeepSeekForProduct({
    apiKey,
    model,
    namingPrompt: systemPrompt,
    name,
    color,
    spec,
    baseUrl,
  });
  return { success: result.success, shortName: result.shortName, error: result.error };
}

export function maskApiKey(key: string): string {
  if (!key || key.length < 8) return key ? '****' : '';
  return `${key.slice(0, 4)}${'*'.repeat(Math.min(key.length - 8, 12))}${key.slice(-4)}`;
}

export function readDeepSeekConfig(settings: {
  apiKey: string;
  model: string;
  prompt: string;
}) {
  return {
    apiKey: settings.apiKey.trim(),
    model: settings.model.trim() || DEFAULT_DEEPSEEK_MODEL,
    prompt: settings.prompt.trim() || DEFAULT_DEEPSEEK_PROMPT,
    baseUrl: DEEPSEEK_BASE_URL,
  };
}
