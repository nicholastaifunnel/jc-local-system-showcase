import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const scriptPath = fileURLToPath(new URL('../../scripts/read-only-system-status.mjs', import.meta.url));
const temporaryRoots = new Set<string>();

async function createRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'jc-read-only-status-'));
  temporaryRoots.add(root);
  return root;
}

async function fileManifest(root: string): Promise<Record<string, string>> {
  const manifest: Record<string, string> = {};

  async function walk(directory: string) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
        return;
      }
      throw error;
    }

    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const absolutePath = path.join(directory, entry.name);
      const relativePath = path.relative(root, absolutePath).split(path.sep).join('/');
      const info = await lstat(absolutePath);

      if (info.isSymbolicLink()) {
        manifest[relativePath] = 'symlink';
      } else if (info.isDirectory()) {
        manifest[relativePath] = 'directory';
        await walk(absolutePath);
      } else if (info.isFile()) {
        manifest[relativePath] = `file:${(await readFile(absolutePath)).toString('base64')}`;
      } else {
        manifest[relativePath] = 'other';
      }
    }
  }

  await walk(root);
  return manifest;
}

async function runAndCheckReadOnly(root: string) {
  const before = await fileManifest(root);
  const stdout = execFileSync(process.execPath, [scriptPath, '--root', root], {
    encoding: 'utf8',
    timeout: 5000,
  });
  const after = await fileManifest(root);

  expect(after).toEqual(before);
  expect(stdout.endsWith('\n')).toBe(true);
  expect(stdout.trim()).toBe(JSON.stringify(JSON.parse(stdout)));
  return JSON.parse(stdout);
}

function isExplicitJunctionInability(error: unknown) {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && ['EACCES', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP'].includes(String(error.code));
}

afterEach(async () => {
  for (const root of temporaryRoots) {
    await rm(root, { recursive: true, force: true });
  }
  temporaryRoots.clear();
});

describe('read-only-system-status CLI', () => {
  it('reports exact UNKNOWN values for an empty root without creating files or directories', async () => {
    const root = await createRoot();

    expect(await runAndCheckReadOnly(root)).toEqual({
      packageVersion: 'UNKNOWN',
      diskBuildId: 'UNKNOWN',
      running: {
        pid: 'UNKNOWN',
        pidStatus: 'UNKNOWN',
        loadedBuildId: 'UNKNOWN',
        loadedGitHead: 'UNKNOWN',
      },
    });
    expect(await fileManifest(root)).toEqual({});
  });

  it('reads only package version and disk build ID, leaving loaded identity unknown', async () => {
    const root = await createRoot();
    await mkdir(path.join(root, '.next'));
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'synthetic', version: '7.8.9' }));
    await writeFile(path.join(root, '.next', 'BUILD_ID'), 'synthetic-build-42\n');

    expect(await runAndCheckReadOnly(root)).toEqual({
      packageVersion: '7.8.9',
      diskBuildId: 'synthetic-build-42',
      running: {
        pid: 'UNKNOWN',
        pidStatus: 'UNKNOWN',
        loadedBuildId: 'UNKNOWN',
        loadedGitHead: 'UNKNOWN',
      },
    });
  });

  it('reports a live PID without inferring its loaded build or Git identity', async () => {
    const root = await createRoot();
    await mkdir(path.join(root, '.next'));
    await writeFile(path.join(root, '.next', 'BUILD_ID'), 'synthetic-live-build');
    await writeFile(path.join(root, '.jc-local.pid'), `${process.pid}\n`);

    const status = await runAndCheckReadOnly(root);
    expect(status.diskBuildId).toBe('synthetic-live-build');
    expect(status.running).toEqual({
      pid: process.pid,
      pidStatus: 'ALIVE',
      loadedBuildId: 'UNKNOWN',
      loadedGitHead: 'UNKNOWN',
    });
  });

  it('rejects a root below an ancestor junction without reading or changing either tree', async () => {
    const parent = await createRoot();
    const targetParent = path.join(parent, 'target-parent');
    const targetRoot = path.join(targetParent, 'child');
    const junction = path.join(parent, 'ancestor-junction');
    const rootThroughJunction = path.join(junction, 'child');
    await mkdir(path.join(targetRoot, '.next'), { recursive: true });
    await writeFile(path.join(targetRoot, 'package.json'), JSON.stringify({ version: 'target-version' }));
    await writeFile(path.join(targetRoot, '.next', 'BUILD_ID'), 'target-build');
    await symlink(targetParent, junction, 'junction');

    const before = await fileManifest(parent);
    expect(await runAndCheckReadOnly(rootThroughJunction)).toEqual({
      packageVersion: 'UNKNOWN',
      diskBuildId: 'UNKNOWN',
      running: {
        pid: 'UNKNOWN',
        pidStatus: 'UNKNOWN',
        loadedBuildId: 'UNKNOWN',
        loadedGitHead: 'UNKNOWN',
      },
    });
    expect(await fileManifest(parent)).toEqual(before);
  });

  it('does not follow a descendant junction to read a disk build ID', async () => {
    const root = await createRoot();
    const buildTarget = path.join(root, 'build-target');
    await mkdir(buildTarget);
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ version: 'synthetic-version' }));
    await writeFile(path.join(buildTarget, 'BUILD_ID'), 'linked-build');
    await symlink(buildTarget, path.join(root, '.next'), 'junction');

    const before = await fileManifest(root);
    const status = await runAndCheckReadOnly(root);
    expect(status.packageVersion).toBe('synthetic-version');
    expect(status.diskBuildId).toBe('UNKNOWN');
    expect(await fileManifest(root)).toEqual(before);
  });

  it('rejects a root junction without reading from or changing its target', async (context) => {
    const parent = await createRoot();
    const target = path.join(parent, 'target');
    const junction = path.join(parent, 'junction-root');
    await mkdir(path.join(target, '.next'), { recursive: true });
    await writeFile(path.join(target, 'package.json'), JSON.stringify({ version: 'target-version' }));
    await writeFile(path.join(target, '.next', 'BUILD_ID'), 'target-build');

    try {
      await symlink(target, junction, 'junction');
    } catch (error) {
      if (isExplicitJunctionInability(error)) {
        context.skip();
        return;
      }
      throw error;
    }

    const before = await fileManifest(parent);
    expect(await runAndCheckReadOnly(junction)).toEqual({
      packageVersion: 'UNKNOWN',
      diskBuildId: 'UNKNOWN',
      running: {
        pid: 'UNKNOWN',
        pidStatus: 'UNKNOWN',
        loadedBuildId: 'UNKNOWN',
        loadedGitHead: 'UNKNOWN',
      },
    });
    expect(await fileManifest(parent)).toEqual(before);
  });

  it('treats a missing process as dead only when the OS returns ESRCH', async () => {
    const root = await createRoot();
    await writeFile(path.join(root, '.jc-local.pid'), '2147483647');

    const status = await runAndCheckReadOnly(root);
    expect(status.running.pid).toBe(2147483647);
    expect(status.running.pidStatus).toBe('DEAD');
  });

  it.each(['not-a-pid', '0', '-7', '9007199254740992'])('keeps malformed PID metadata unknown (%s)', async (rawPid) => {
    const root = await createRoot();
    await writeFile(path.join(root, '.jc-local.pid'), rawPid);

    const status = await runAndCheckReadOnly(root);
    expect(status.running.pid).toBe('UNKNOWN');
    expect(status.running.pidStatus).toBe('UNKNOWN');
  });

  it('imports only Node standard-library modules and has no dynamic or CommonJS imports', async () => {
    const source = await readFile(scriptPath, 'utf8');
    const importSources = [...source.matchAll(/^\s*import\s+.+?\s+from\s+['"]([^'"]+)['"]\s*;?\s*$/gm)]
      .map((match) => match[1]);

    expect(importSources).toEqual(['node:fs/promises', 'node:path', 'node:url']);
    expect(source).not.toMatch(/\brequire\s*\(|\bimport\s*\(/);
    expect(source).not.toMatch(/(?:startup|database|backup|cleanup|large-job-process|logger|lib\/paths|app\/api)/i);
  });
});
