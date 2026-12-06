import fs from 'node:fs';
import path from 'node:path';
import { ensureAppReady } from '@/lib/startup';
import { APP_VERSION } from '@/lib/paths';
import { PARSER_VERSION } from '@/lib/import-parser-version';
import { jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

function readBuildId(): string {
  try {
    return fs.readFileSync(path.join(process.cwd(), '.next', 'BUILD_ID'), 'utf8').trim();
  } catch {
    return 'unknown';
  }
}

export async function GET() {
  ensureAppReady();
  return jsonOk({
    ok: true,
    version: APP_VERSION,
    parserVersion: PARSER_VERSION,
    buildGitHead: process.env.JC_BUILD_GIT_HEAD ?? 'unknown',
    buildId: readBuildId(),
    nodeEnv: process.env.NODE_ENV ?? 'unknown',
    cwd: process.cwd(),
  });
}
