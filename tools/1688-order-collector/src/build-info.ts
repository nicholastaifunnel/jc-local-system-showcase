import fs from 'node:fs';
import path from 'node:path';

const BUILD_INFO_FILENAME = 'build-info.json';

interface BuildInfoFile {
  commit: string;
  builtAt: string;
}

function validCommit(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[0-9a-f]{7,40}|test-build|development)$/i.test(value);
}

export function readBuildCommit(
  env: Record<string, string | undefined> = process.env,
  cwd = process.cwd()
): string {
  const explicit = env.COLLECTOR_BUILD_COMMIT?.trim();
  if (validCommit(explicit)) return explicit;
  const target = path.join(cwd, 'dist', BUILD_INFO_FILENAME);
  try {
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8')) as BuildInfoFile;
    return validCommit(parsed.commit) ? parsed.commit : 'UNBUILT';
  } catch {
    return 'UNBUILT';
  }
}
