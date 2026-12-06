/**
 * Build a bounded, read-only short-name V2 comparison plan from an existing
 * audit CSV. The default path never opens SQLite, calls fetch, or invokes any
 * application startup/batch code.
 *
 *   npx tsx scripts/preview-short-name-v2.ts
 *   npx tsx scripts/preview-short-name-v2.ts --audit-csv <file> --output-dir <dir>
 *
 * A future live evaluator must be separately approved and explicitly provide
 * all three guards: --allow-paid-api --ids-file <file> --max-requests <n>.
 * This plan command intentionally has no live evaluator implementation.
 */
import fs from 'node:fs';
import path from 'node:path';

import {
  auditRowsFromCsv,
  buildShortNamePreviewPlan,
  SHORT_NAME_V2_PREVIEW_MAX_REQUESTS,
  SHORT_NAME_V2_PREVIEW_SEED,
} from '../lib/short-name-v2/preview';

const DEFAULT_AUDIT_CSV = path.resolve(process.cwd(), 'output', 'short-name-audit', '20260907-203445', 'SHORT_NAME_AUDIT_ALL.csv');
const DEFAULT_OUTPUT_ROOT = path.resolve(process.cwd(), 'output', 'short-name-v2-preview');

interface CliOptions {
  auditCsv: string;
  outputDir: string;
  seed: string;
  allowPaidApi: boolean;
  idsFile?: string;
  maxRequests?: number;
}

function usage(): string {
  return [
    'Usage: npx tsx scripts/preview-short-name-v2.ts [options]',
    '',
    'Default: read the audit CSV and write a fixed 20-row, 40-request plan only.',
    'Options:',
    '  --audit-csv <path>       Audit CSV input (default: current short-name audit)',
    '  --output-dir <path>      Ignored output directory (default: output/short-name-v2-preview/<run>)',
    `  --seed <value>           Stable selection seed (default: ${SHORT_NAME_V2_PREVIEW_SEED})`,
    '  --allow-paid-api         Reserved explicit live-evaluation guard',
    '  --ids-file <path>        Required with --allow-paid-api (not used by plan-only mode)',
    `  --max-requests <n>       Required with --allow-paid-api, 1-${SHORT_NAME_V2_PREVIEW_MAX_REQUESTS}`,
    '  --help                   Show this help',
  ].join('\n');
}

function takeValue(args: string[], index: number, option: string): [string, number] {
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${option} requires a value`);
  return [value, index + 1];
}

export function parsePreviewArgs(args: string[]): CliOptions | { help: true } {
  const options: CliOptions = {
    auditCsv: DEFAULT_AUDIT_CSV,
    outputDir: path.join(DEFAULT_OUTPUT_ROOT, new Date().toISOString().replace(/[:.]/g, '-')),
    seed: SHORT_NAME_V2_PREVIEW_SEED,
    allowPaidApi: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--help' || argument === '-h') return { help: true };
    if (argument === '--audit-csv') {
      const [value, next] = takeValue(args, index, argument);
      options.auditCsv = path.resolve(value);
      index = next;
    } else if (argument === '--output-dir') {
      const [value, next] = takeValue(args, index, argument);
      options.outputDir = path.resolve(value);
      index = next;
    } else if (argument === '--seed') {
      const [value, next] = takeValue(args, index, argument);
      options.seed = value;
      index = next;
    } else if (argument === '--allow-paid-api') {
      options.allowPaidApi = true;
    } else if (argument === '--ids-file') {
      const [value, next] = takeValue(args, index, argument);
      options.idsFile = path.resolve(value);
      index = next;
    } else if (argument === '--max-requests') {
      const [value, next] = takeValue(args, index, argument);
      if (!/^\d+$/.test(value)) throw new Error('--max-requests must be a positive integer');
      options.maxRequests = Number(value);
      index = next;
    } else {
      throw new Error(`Unknown option: ${argument}`);
    }
  }
  if (options.allowPaidApi) {
    if (!options.idsFile) throw new Error('--allow-paid-api requires --ids-file');
    if (!options.maxRequests || options.maxRequests < 1 || options.maxRequests > SHORT_NAME_V2_PREVIEW_MAX_REQUESTS) {
      throw new Error(`--allow-paid-api requires --max-requests between 1 and ${SHORT_NAME_V2_PREVIEW_MAX_REQUESTS}`);
    }
    throw new Error('Bounded live evaluation is not enabled by this plan-only tool; obtain approval and use a separately reviewed evaluator.');
  }
  if (options.idsFile || options.maxRequests !== undefined) {
    throw new Error('--ids-file and --max-requests are only accepted together with the explicitly approved --allow-paid-api mode');
  }
  return options;
}

function escapeCsv(value: string | number | boolean): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function planCsv(plan: ReturnType<typeof buildShortNamePreviewPlan>): string {
  const header = [
    'ordinal', 'product_id', 'segment', 'source_type', 'original_name', 'original_color', 'original_spec',
    'current_short_name', 'current_short_name_source', 'current_short_name_is_verified_ai_output',
    'v2_input_hash', 'v2_ambiguity_codes', 'legacy_request_ordinal', 'legacy_prompt_hash',
    'v2_request_ordinal', 'v2_prompt_hash', 'planned_only', 'network_call',
  ];
  const lines = [header.join(',')];
  for (const item of plan.items) {
    lines.push([
      item.ordinal, item.productId, item.segment, item.sourceType, item.original.name, item.original.color,
      item.original.spec, item.currentShortName.value, item.currentShortName.source,
      item.currentShortName.isVerifiedAiOutput, item.v2Input.inputHash, item.v2Input.ambiguityCodes.join('|'),
      item.requestPlan.legacy.requestOrdinal, item.requestPlan.legacy.promptHash,
      item.requestPlan.v2.requestOrdinal, item.requestPlan.v2.promptHash,
      item.requestPlan.legacy.plannedOnly, item.requestPlan.legacy.networkCall,
    ].map(escapeCsv).join(','));
  }
  return `${lines.join('\n')}\n`;
}

function planMarkdown(plan: ReturnType<typeof buildShortNamePreviewPlan>, auditCsv: string): string {
  const quotas = Object.entries(plan.segmentQuotas).map(([segment, count]) => `- ${segment}: ${count}`).join('\n');
  const rows = plan.items.map((item) => `| ${item.ordinal} | ${item.productId} | ${item.segment} | ${item.original.summary.replace(/\|/g, '\\|')} | ${item.currentShortName.source || 'UNKNOWN'} | ${item.v2Input.inputHash.slice(0, 16)} |`).join('\n');
  return `# Short-name V2 bounded comparison preview\n\n- Status: \`${plan.status}\`\n- Input: \`${auditCsv}\`\n- Seed: \`${plan.seed}\`\n- Sample size: **${plan.sampleSize}** real audit rows\n- Planned calls: **${plan.plannedRequestCount}** (legacy current-config + V2 candidate for each row)\n- Maximum first-round budget: **${plan.maximumAllowedRequests}**\n- Network calls in this run: **0**\n- Production DB writes in this run: **0**\n- V2 rule: \`${plan.rules.ruleVersion}\`; prompt hash: \`${plan.rules.promptHash}\`\n\n## Stratification\n\n${quotas}\n\n## Interpretation boundary\n\nCurrent \`short_name\` values are included only as provenance-labelled context. They are not treated as verified AI output, a same-run legacy baseline, or a human gold answer. The comparison requires running the legacy current configuration and V2 candidate against the same frozen 20 rows, with failures counted and no automatic retries.\n\n## Frozen request plan\n\n| # | Product ID | Segment | Original field summary | Current-name source | V2 input hash |\n|---:|---:|---|---|---|---|\n${rows}\n`;
}

export function writePreviewPlan(options: CliOptions): { jsonPath: string; csvPath: string; markdownPath: string; plan: ReturnType<typeof buildShortNamePreviewPlan> } {
  const csv = fs.readFileSync(options.auditCsv, 'utf8');
  const rows = auditRowsFromCsv(csv);
  const plan = buildShortNamePreviewPlan(rows, options.seed);
  fs.mkdirSync(options.outputDir, { recursive: true });
  const jsonPath = path.join(options.outputDir, 'SHORT_NAME_V2_PREVIEW_PLAN.json');
  const csvPath = path.join(options.outputDir, 'SHORT_NAME_V2_PREVIEW_PLAN.csv');
  const markdownPath = path.join(options.outputDir, 'SHORT_NAME_V2_PREVIEW_PLAN.md');
  fs.writeFileSync(jsonPath, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
  fs.writeFileSync(csvPath, planCsv(plan), 'utf8');
  fs.writeFileSync(markdownPath, planMarkdown(plan, options.auditCsv), 'utf8');
  return { jsonPath, csvPath, markdownPath, plan };
}

export function main(args = process.argv.slice(2)): void {
  const parsed = parsePreviewArgs(args);
  if ('help' in parsed) {
    console.log(usage());
    return;
  }
  const result = writePreviewPlan(parsed);
  console.log(JSON.stringify({
    status: result.plan.status,
    planOnly: result.plan.planOnly,
    networkCalls: result.plan.networkCalls,
    productionDbWrites: result.plan.productionDbWrites,
    sampleSize: result.plan.sampleSize,
    plannedRequestCount: result.plan.plannedRequestCount,
    output: [result.jsonPath, result.csvPath, result.markdownPath],
  }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\//u, '').replace(/^([A-Za-z]):/u, '$1:'))) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
