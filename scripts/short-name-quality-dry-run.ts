/**
 * Isolation dry-run quality gate for short-name generation.
 * Reads real product facts, calls DeepSeek (if configured), NEVER writes formal short_name.
 *
 *   npx tsx scripts/short-name-quality-dry-run.ts
 */
import { getDb, getSetting, runMigrations } from '../lib/db';
import { callDeepSeekForProduct, readDeepSeekConfig } from '../lib/deepseek';

type Row = {
  id: number;
  original_name: string;
  original_color: string;
  original_spec: string;
};

function pickDiverse(rows: Row[]): Row[] {
  const picked: Row[] = [];
  const take = (pred: (row: Row) => boolean) => {
    const found = rows.find((row) => pred(row) && !picked.some((p) => p.id === row.id));
    if (found) picked.push(found);
  };
  take((row) => Boolean(row.original_color) && Boolean(row.original_spec));
  take((row) => /[\u4e00-\u9fff]{2,}/.test(row.original_name) && row.original_name.length > 40);
  take((row) => !row.original_color?.trim());
  take((row) => !row.original_spec?.trim());
  take((row) => /\d/.test(row.original_color + row.original_spec));
  take((row) => /盲盒|贴纸|笔记本|摆件/.test(row.original_name));
  for (const row of rows) {
    if (picked.length >= 10) break;
    if (!picked.some((p) => p.id === row.id)) picked.push(row);
  }
  return picked.slice(0, 10);
}

async function main() {
  runMigrations();
  const db = getDb();
  const config = readDeepSeekConfig({
    apiKey: getSetting('deepseek_api_key', ''),
    model: getSetting('deepseek_model', ''),
    prompt: getSetting('deepseek_prompt', ''),
  });
  if (!config.apiKey) {
    console.log(JSON.stringify({ skipped: true, reason: 'no_api_key' }, null, 2));
    return;
  }

  const rows = db
    .prepare(
      `SELECT id, original_name, original_color, original_spec
       FROM products WHERE active = 1 AND source_type != 'split_parent'
       ORDER BY id LIMIT 200`,
    )
    .all() as Row[];
  const sample = pickDiverse(rows);
  const results = [];
  for (const row of sample) {
    const result = await callDeepSeekForProduct({
      apiKey: config.apiKey,
      model: config.model || 'deepseek-v4-flash',
      namingPrompt: config.prompt,
      name: row.original_name,
      color: row.original_color,
      spec: row.original_spec,
      productId: row.id,
    });
    results.push({
      productId: row.id,
      namePreview: row.original_name.slice(0, 40).replace(/\s+/g, ' '),
      hasColor: Boolean(row.original_color?.trim()),
      hasSpec: Boolean(row.original_spec?.trim()),
      success: result.success,
      shortName: result.shortName ?? null,
      errorCode: result.errorCode ?? null,
      reasoning_content_present: result.reasoningContentPresent,
      durationMs: result.durationMs,
      usage: result.usage ?? null,
    });
  }

  console.log(
    JSON.stringify(
      {
        model: config.model,
        sampleSize: results.length,
        successCount: results.filter((r) => r.success).length,
        reasoningPresentCount: results.filter((r) => r.reasoning_content_present).length,
        // Formal DB was not written.
        formalWrite: false,
        results,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
