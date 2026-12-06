import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UNKNOWN = 'UNKNOWN';
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function unknownStatus() {
  return {
    packageVersion: UNKNOWN,
    diskBuildId: UNKNOWN,
    running: {
      pid: UNKNOWN,
      pidStatus: UNKNOWN,
      loadedBuildId: UNKNOWN,
      loadedGitHead: UNKNOWN,
    },
  };
}

async function isRealDirectory(root) {
  const parsedRoot = path.parse(root);
  const segments = root.slice(parsedRoot.root.length).split(path.sep).filter(Boolean);
  let currentPath = parsedRoot.root;

  try {
    let entry = await lstat(currentPath);
    if (!entry.isDirectory() || entry.isSymbolicLink()) return false;

    for (const segment of segments) {
      currentPath = path.join(currentPath, segment);
      entry = await lstat(currentPath);
      if (!entry.isDirectory() || entry.isSymbolicLink()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function readAllowedFile(root, segments) {
  let currentPath = root;

  try {
    for (const [index, segment] of segments.entries()) {
      currentPath = path.join(currentPath, segment);
      const entry = await lstat(currentPath);
      if (entry.isSymbolicLink()) return UNKNOWN;

      const isLastSegment = index === segments.length - 1;
      if (isLastSegment ? !entry.isFile() : !entry.isDirectory()) return UNKNOWN;
    }

    return (await readFile(currentPath, 'utf8')).trim() || UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}

function readPidStatus(rawPid) {
  if (rawPid === UNKNOWN || !/^\d+$/.test(rawPid)) {
    return { pid: UNKNOWN, pidStatus: UNKNOWN };
  }

  const pid = Number(rawPid);
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return { pid: UNKNOWN, pidStatus: UNKNOWN };
  }

  try {
    process.kill(pid, 0);
    return { pid, pidStatus: 'ALIVE' };
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : undefined;
    return { pid, pidStatus: code === 'ESRCH' ? 'DEAD' : UNKNOWN };
  }
}

async function readStatus(root) {
  if (!(await isRealDirectory(root))) return unknownStatus();

  const [packageJson, diskBuildId, rawPid] = await Promise.all([
    readAllowedFile(root, ['package.json']),
    readAllowedFile(root, ['.next', 'BUILD_ID']),
    readAllowedFile(root, ['.jc-local.pid']),
  ]);

  let packageVersion = UNKNOWN;
  if (packageJson !== UNKNOWN) {
    try {
      const parsed = JSON.parse(packageJson);
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        packageVersion = parsed.version.trim();
      }
    } catch {
      // Invalid or unreadable metadata stays unknown.
    }
  }

  return {
    packageVersion,
    diskBuildId,
    running: {
      ...readPidStatus(rawPid),
      loadedBuildId: UNKNOWN,
      loadedGitHead: UNKNOWN,
    },
  };
}

async function main() {
  const rootArgumentIndex = process.argv.indexOf('--root');
  const rootArgument = rootArgumentIndex === -1
    ? DEFAULT_ROOT
    : process.argv[rootArgumentIndex + 1];
  const status = rootArgument
    ? await readStatus(path.resolve(rootArgument))
    : unknownStatus();

  process.stdout.write(`${JSON.stringify(status)}\n`);
}

void main();
