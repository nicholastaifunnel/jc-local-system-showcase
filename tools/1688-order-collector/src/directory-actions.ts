import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export type OpenedCollectorDirectory =
  | 'SYSTEM_ORDER_ROOT'
  | 'SYSTEM_ORDER_DIRECTORY'
  | 'STAGING_DIRECTORY'
  | 'FAILURE_DIRECTORY';

export interface DirectoryOpenResult {
  ok: true;
  opened: OpenedCollectorDirectory;
  message: string;
  fallbackReason?: 'SYSTEM_ORDER_FOLDER_MOVED';
}

export interface OrderDirectoryInput {
  kind: 'ORDER';
  systemOrderRoot: string;
  stagingRoot: string;
  failuresRoot: string;
  orderNumber: string;
  systemOrderNumber: number | null;
  systemOrderFolder: string | null;
}

export interface RootDirectoryInput {
  kind: 'SYSTEM_ORDER_ROOT';
  systemOrderRoot: string;
}

export type CollectorDirectoryInput = OrderDirectoryInput | RootDirectoryInput;
export type DirectoryLauncher = (targetDirectory: string) => Promise<void>;

export class DirectoryActionError extends Error {
  constructor(
    readonly code:
      | 'SYSTEM_ORDER_ROOT_NOT_FOUND'
      | 'LOCAL_DIRECTORY_NOT_FOUND'
      | 'LOCAL_DIRECTORY_NOT_ALLOWED'
      | 'WINDOWS_EXPLORER_START_FAILED',
    readonly userMessage: string
  ) {
    super(code);
    this.name = 'DirectoryActionError';
  }
}

function notAllowed(): never {
  throw new DirectoryActionError(
    'LOCAL_DIRECTORY_NOT_ALLOWED',
    '该本地路径不在允许范围内。'
  );
}

function isUnc(target: string): boolean {
  return target.startsWith('\\\\') || target.startsWith('//');
}

function validateConfiguredRoot(root: string): string | null {
  if (!path.isAbsolute(root) || isUnc(root)) notAllowed();
  const resolved = path.resolve(root);
  if (!fs.existsSync(resolved)) return null;
  const stat = fs.lstatSync(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink()) notAllowed();
  return fs.realpathSync.native(resolved);
}

function existingDirectChild(root: string, child: string): string | null {
  const realRoot = validateConfiguredRoot(root);
  if (!realRoot) return null;
  if (!child || child === '.' || child === '..' || path.isAbsolute(child) || isUnc(child)) {
    notAllowed();
  }
  const lexicalTarget = path.resolve(root, child);
  const lexicalRelative = path.relative(path.resolve(root), lexicalTarget);
  if (
    !lexicalRelative ||
    lexicalRelative.startsWith('..') ||
    path.isAbsolute(lexicalRelative) ||
    path.dirname(lexicalRelative) !== '.'
  ) {
    notAllowed();
  }
  if (!fs.existsSync(lexicalTarget)) return null;
  const stat = fs.statSync(lexicalTarget);
  if (!stat.isDirectory()) notAllowed();
  const realTarget = fs.realpathSync.native(lexicalTarget);
  const realRelative = path.relative(realRoot, realTarget);
  if (
    !realRelative ||
    realRelative.startsWith('..') ||
    path.isAbsolute(realRelative) ||
    path.dirname(realRelative) !== '.'
  ) {
    notAllowed();
  }
  return realTarget;
}

function systemOrderAllocation(input: OrderDirectoryInput): {
  allocated: boolean;
  folder: string | null;
} {
  const allocated = input.systemOrderNumber !== null || input.systemOrderFolder !== null;
  if (!allocated) return { allocated: false, folder: null };
  if (
    !Number.isInteger(input.systemOrderNumber) ||
    Number(input.systemOrderNumber) <= 0 ||
    input.systemOrderFolder !== `系统订单 ${input.systemOrderNumber}`
  ) {
    notAllowed();
  }
  return { allocated: true, folder: input.systemOrderFolder };
}

function resolveSystemOrderRoot(root: string): string {
  const resolved = validateConfiguredRoot(root);
  if (!resolved) {
    throw new DirectoryActionError(
      'SYSTEM_ORDER_ROOT_NOT_FOUND',
      `系统订单根目录不存在：\n${root}`
    );
  }
  return resolved;
}

function resolveOrderDirectory(input: OrderDirectoryInput): {
  path: string;
  result: DirectoryOpenResult;
} {
  if (!/^\d{8,30}$/.test(input.orderNumber)) notAllowed();
  const allocation = systemOrderAllocation(input);
  if (allocation.folder) {
    const published = existingDirectChild(input.systemOrderRoot, allocation.folder);
    if (published) {
      return {
        path: published,
        result: {
          ok: true,
          opened: 'SYSTEM_ORDER_DIRECTORY',
          message: `已打开${allocation.folder} 文件夹。`
        }
      };
    }
  }
  const staging = existingDirectChild(input.stagingRoot, input.orderNumber);
  if (staging) {
    return {
      path: staging,
      result: {
        ok: true,
        opened: 'STAGING_DIRECTORY',
        message: '已打开这笔订单的 staging 文件夹。'
      }
    };
  }
  const failure = existingDirectChild(input.failuresRoot, input.orderNumber);
  if (failure) {
    return {
      path: failure,
      result: {
        ok: true,
        opened: 'FAILURE_DIRECTORY',
        message: '已打开这笔订单的失败证据文件夹。'
      }
    };
  }
  if (allocation.allocated) {
    const root = resolveSystemOrderRoot(input.systemOrderRoot);
    return {
      path: root,
      result: {
        ok: true,
        opened: 'SYSTEM_ORDER_ROOT',
        fallbackReason: 'SYSTEM_ORDER_FOLDER_MOVED',
        message: '该订单的系统订单文件夹已经移动，已打开系统订单根目录。'
      }
    };
  }
  throw new DirectoryActionError(
    'LOCAL_DIRECTORY_NOT_FOUND',
    '当前订单没有可打开的本地资料文件夹。'
  );
}

export function createWindowsExplorerLauncher(
  spawnProcess: typeof spawn = spawn
): DirectoryLauncher {
  return async (targetDirectory: string) => await new Promise<void>((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawnProcess('explorer.exe', [targetDirectory], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        shell: false
      });
    } catch {
      reject(new DirectoryActionError(
        'WINDOWS_EXPLORER_START_FAILED',
        '无法打开Windows文件资源管理器，请稍后重试。'
      ));
      return;
    }
    let settled = false;
    child.once('error', () => {
      if (settled) return;
      settled = true;
      reject(new DirectoryActionError(
        'WINDOWS_EXPLORER_START_FAILED',
        '无法打开Windows文件资源管理器，请稍后重试。'
      ));
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve();
    });
  });
}

export async function openAllowedCollectorDirectory(
  input: CollectorDirectoryInput,
  launcher: DirectoryLauncher
): Promise<DirectoryOpenResult> {
  if (input.kind === 'SYSTEM_ORDER_ROOT') {
    const root = resolveSystemOrderRoot(input.systemOrderRoot);
    await launcher(root);
    return {
      ok: true,
      opened: 'SYSTEM_ORDER_ROOT',
      message: '已打开系统订单文件夹。'
    };
  }
  const target = resolveOrderDirectory(input);
  await launcher(target.path);
  return target.result;
}
