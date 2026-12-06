export interface ParsedJsonResponse<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}

export async function parseJsonResponse<T = Record<string, unknown>>(
  response: Response,
): Promise<ParsedJsonResponse<T>> {
  const status = response.status;
  const contentType = response.headers.get('content-type') ?? '';
  const text = await response.text();

  if (!text.trim()) {
    return {
      ok: false,
      status,
      error: '服务器没有返回内容，请查看后台日志。',
    };
  }

  if (!contentType.includes('application/json')) {
    return {
      ok: false,
      status,
      error: `服务器返回了非JSON错误，HTTP状态：${status}`,
    };
  }

  try {
    return { ok: true, status, data: JSON.parse(text) as T };
  } catch {
    return {
      ok: false,
      status,
      error: '服务器响应无法解析为JSON，请查看后台日志。',
    };
  }
}
