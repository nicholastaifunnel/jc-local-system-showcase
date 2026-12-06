import { ensureAppReady } from '@/lib/startup';
import { getSetting } from '@/lib/db';
import { callDeepSeek, readDeepSeekConfig } from '@/lib/deepseek';
import { jsonError, jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();

  const body = (await request.json()) as {
    name?: string;
    color?: string;
    spec?: string;
    apiKey?: string;
    model?: string;
    prompt?: string;
  };

  const config = readDeepSeekConfig({
    apiKey: body.apiKey ?? getSetting('deepseek_api_key', ''),
    model: body.model ?? getSetting('deepseek_model', ''),
    prompt: body.prompt ?? getSetting('deepseek_prompt', ''),
  });

  const name = body.name ?? '透明收纳袋家用衣物整理袋';
  const color = body.color ?? '蓝色';
  const spec = body.spec ?? '大号';

  const result = await callDeepSeek(
    config.apiKey,
    config.model,
    config.prompt,
    name,
    color,
    spec,
    config.baseUrl,
  );

  if (!result.success) return jsonError(result.error ?? '测试失败');

  return jsonOk({ shortName: result.shortName });
}