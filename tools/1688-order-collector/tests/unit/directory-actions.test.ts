import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import {
  createWindowsExplorerLauncher,
  DirectoryActionError,
  openAllowedCollectorDirectory,
  type DirectoryLauncher,
  type OrderDirectoryInput
} from '../../src/directory-actions.js';

function fixture(): {
  root: string;
  systemOrderRoot: string;
  stagingRoot: string;
  failuresRoot: string;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-directory-actions-'));
  const systemOrderRoot = path.join(root, 'system-orders');
  const stagingRoot = path.join(root, 'staging');
  const failuresRoot = path.join(root, 'failures');
  for (const directory of [systemOrderRoot, stagingRoot, failuresRoot]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  return { root, systemOrderRoot, stagingRoot, failuresRoot };
}

function orderInput(
  roots: ReturnType<typeof fixture>,
  overrides: Partial<OrderDirectoryInput> = {}
): OrderDirectoryInput {
  return {
    kind: 'ORDER',
    systemOrderRoot: roots.systemOrderRoot,
    stagingRoot: roots.stagingRoot,
    failuresRoot: roots.failuresRoot,
    orderNumber: '50000000000000000001',
    systemOrderNumber: null,
    systemOrderFolder: null,
    ...overrides
  };
}

function errorCode(error: unknown): string {
  return error instanceof DirectoryActionError ? error.code : String(error);
}

describe('allowed Collector directory actions', () => {
  it('opens the fixed system-order root even when it is empty', async () => {
    const roots = fixture();
    const opened: string[] = [];
    try {
      const result = await openAllowedCollectorDirectory({
        kind: 'SYSTEM_ORDER_ROOT',
        systemOrderRoot: roots.systemOrderRoot
      }, async (target) => { opened.push(target); });
      expect(result).toEqual({
        ok: true,
        opened: 'SYSTEM_ORDER_ROOT',
        message: '已打开系统订单文件夹。'
      });
      expect(opened).toEqual([fs.realpathSync.native(roots.systemOrderRoot)]);
    } finally {
      fs.rmSync(roots.root, { recursive: true, force: true });
    }
  });

  it('does not create a missing system-order root and returns the exact Chinese error', async () => {
    const roots = fixture();
    const missing = path.join(roots.root, 'missing-system-orders');
    const launcher = vi.fn<DirectoryLauncher>();
    try {
      await expect(openAllowedCollectorDirectory({
        kind: 'SYSTEM_ORDER_ROOT',
        systemOrderRoot: missing
      }, launcher)).rejects.toMatchObject({
        code: 'SYSTEM_ORDER_ROOT_NOT_FOUND',
        userMessage: `系统订单根目录不存在：\n${missing}`
      });
      expect(launcher).not.toHaveBeenCalled();
      expect(fs.existsSync(missing)).toBe(false);
    } finally {
      fs.rmSync(roots.root, { recursive: true, force: true });
    }
  });

  it('opens a canonical existing published system-order directory first', async () => {
    const roots = fixture();
    const published = path.join(roots.systemOrderRoot, '系统订单 7');
    const staging = path.join(roots.stagingRoot, '50000000000000000001');
    const opened: string[] = [];
    try {
      fs.mkdirSync(published);
      fs.mkdirSync(staging);
      const result = await openAllowedCollectorDirectory(orderInput(roots, {
        systemOrderNumber: 7,
        systemOrderFolder: '系统订单 7'
      }), async (target) => { opened.push(target); });
      expect(result).toMatchObject({
        opened: 'SYSTEM_ORDER_DIRECTORY',
        message: '已打开系统订单 7 文件夹。'
      });
      expect(opened).toEqual([fs.realpathSync.native(published)]);
    } finally {
      fs.rmSync(roots.root, { recursive: true, force: true });
    }
  });

  it('falls back from a moved allocation to staging, then failure, then the root', async () => {
    const roots = fixture();
    const staging = path.join(roots.stagingRoot, '50000000000000000001');
    const failure = path.join(roots.failuresRoot, '50000000000000000001');
    const opened: string[] = [];
    const input = orderInput(roots, {
      systemOrderNumber: 9,
      systemOrderFolder: '系统订单 9'
    });
    try {
      fs.mkdirSync(staging);
      fs.mkdirSync(failure);
      const expectedStaging = fs.realpathSync.native(staging);
      const expectedFailure = fs.realpathSync.native(failure);
      const expectedRoot = fs.realpathSync.native(roots.systemOrderRoot);
      expect(await openAllowedCollectorDirectory(input, async (target) => { opened.push(target); }))
        .toMatchObject({ opened: 'STAGING_DIRECTORY' });
      fs.rmSync(staging, { recursive: true });
      expect(await openAllowedCollectorDirectory(input, async (target) => { opened.push(target); }))
        .toMatchObject({ opened: 'FAILURE_DIRECTORY' });
      fs.rmSync(failure, { recursive: true });
      expect(await openAllowedCollectorDirectory(input, async (target) => { opened.push(target); }))
        .toEqual({
          ok: true,
          opened: 'SYSTEM_ORDER_ROOT',
          fallbackReason: 'SYSTEM_ORDER_FOLDER_MOVED',
          message: '该订单的系统订单文件夹已经移动，已打开系统订单根目录。'
      });
      expect(opened).toEqual([
        expectedStaging,
        expectedFailure,
        expectedRoot
      ]);
    } finally {
      fs.rmSync(roots.root, { recursive: true, force: true });
    }
  });

  it('opens staging or failure for an unallocated order and reports a missing local directory', async () => {
    const roots = fixture();
    const staging = path.join(roots.stagingRoot, '50000000000000000001');
    const failure = path.join(roots.failuresRoot, '50000000000000000001');
    const opened: string[] = [];
    try {
      fs.mkdirSync(staging);
      expect(await openAllowedCollectorDirectory(
        orderInput(roots),
        async (target) => { opened.push(target); }
      )).toMatchObject({ opened: 'STAGING_DIRECTORY' });
      fs.rmSync(staging, { recursive: true });
      fs.mkdirSync(failure);
      expect(await openAllowedCollectorDirectory(
        orderInput(roots),
        async (target) => { opened.push(target); }
      )).toMatchObject({ opened: 'FAILURE_DIRECTORY' });
      fs.rmSync(failure, { recursive: true });
      await expect(openAllowedCollectorDirectory(
        orderInput(roots),
        async (target) => { opened.push(target); }
      )).rejects.toMatchObject({
        code: 'LOCAL_DIRECTORY_NOT_FOUND',
        userMessage: '当前订单没有可打开的本地资料文件夹。'
      });
      expect(opened).toHaveLength(2);
    } finally {
      fs.rmSync(roots.root, { recursive: true, force: true });
    }
  });

  it.each([
    { label: 'arbitrary absolute path', folder: 'C:\\Windows', number: 3 },
    { label: 'traversal', folder: '..\\outside', number: 3 },
    { label: 'mismatched allocation', folder: '系统订单 4', number: 3 },
    { label: 'zero allocation', folder: '系统订单 0', number: 0 }
  ])('rejects $label from stored allocation facts', async ({ folder, number }) => {
    const roots = fixture();
    try {
      await expect(openAllowedCollectorDirectory(orderInput(roots, {
        systemOrderNumber: number,
        systemOrderFolder: folder
      }), async () => {})).rejects.toSatisfy(
        (error: unknown) => errorCode(error) === 'LOCAL_DIRECTORY_NOT_ALLOWED'
      );
    } finally {
      fs.rmSync(roots.root, { recursive: true, force: true });
    }
  });

  it('rejects UNC roots and non-directory targets', async () => {
    const roots = fixture();
    try {
      await expect(openAllowedCollectorDirectory({
        kind: 'SYSTEM_ORDER_ROOT',
        systemOrderRoot: '\\\\server\\share'
      }, async () => {})).rejects.toMatchObject({ code: 'LOCAL_DIRECTORY_NOT_ALLOWED' });
      const target = path.join(roots.systemOrderRoot, '系统订单 2');
      fs.writeFileSync(target, 'not a directory');
      await expect(openAllowedCollectorDirectory(orderInput(roots, {
        systemOrderNumber: 2,
        systemOrderFolder: '系统订单 2'
      }), async () => {})).rejects.toMatchObject({ code: 'LOCAL_DIRECTORY_NOT_ALLOWED' });
    } finally {
      fs.rmSync(roots.root, { recursive: true, force: true });
    }
  });

  it('rejects a directory symlink or junction that escapes the allowed root', async () => {
    const roots = fixture();
    const outside = path.join(roots.root, 'outside');
    const linked = path.join(roots.systemOrderRoot, '系统订单 6');
    try {
      fs.mkdirSync(outside);
      fs.symlinkSync(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
      await expect(openAllowedCollectorDirectory(orderInput(roots, {
        systemOrderNumber: 6,
        systemOrderFolder: '系统订单 6'
      }), async () => {})).rejects.toMatchObject({ code: 'LOCAL_DIRECTORY_NOT_ALLOWED' });
    } finally {
      fs.rmSync(roots.root, { recursive: true, force: true });
    }
  });
});

describe('Windows Explorer launcher', () => {
  it('spawns only explorer.exe with one path argument and shell:false', async () => {
    const child = new EventEmitter() as EventEmitter & { unref: ReturnType<typeof vi.fn> };
    child.unref = vi.fn();
    const spawnMock = vi.fn(() => {
      queueMicrotask(() => child.emit('spawn'));
      return child;
    }) as unknown as typeof spawn;
    const launcher = createWindowsExplorerLauncher(spawnMock);
    await launcher('C:\\Users\\HP\\Desktop\\JC SYSTEM 订单\\系统订单');
    expect(spawnMock).toHaveBeenCalledWith(
      'explorer.exe',
      ['C:\\Users\\HP\\Desktop\\JC SYSTEM 订单\\系统订单'],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        shell: false
      }
    );
    expect(child.unref).toHaveBeenCalledOnce();
  });

  it('returns a readable error when Explorer cannot start', async () => {
    const child = new EventEmitter() as EventEmitter & { unref: ReturnType<typeof vi.fn> };
    child.unref = vi.fn();
    const spawnMock = vi.fn(() => {
      queueMicrotask(() => child.emit('error', new Error('missing explorer')));
      return child;
    }) as unknown as typeof spawn;
    await expect(createWindowsExplorerLauncher(spawnMock)('C:\\allowed'))
      .rejects.toMatchObject({
        code: 'WINDOWS_EXPLORER_START_FAILED',
        userMessage: '无法打开Windows文件资源管理器，请稍后重试。'
      });
    expect(child.unref).not.toHaveBeenCalled();
  });
});
