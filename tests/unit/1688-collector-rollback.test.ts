import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

describe('JC collector integration rollback', () => {
  it('removes the JC collector page, APIs, and adapters', () => {
    const removed = [
      'app/1688-collector/page.tsx',
      'app/1688-collector/CollectorClient.tsx',
      'app/api/1688-collector/status/route.ts',
      'app/api/1688-collector/import/preview/route.ts',
      'app/api/1688-collector/import/confirm/route.ts',
      'lib/1688-collector/import-bridge.ts',
      'lib/1688-collector/process-manager.ts',
      '1688_ORDER_COLLECTOR_JC_INTEGRATION_REPORT.md',
    ];
    for (const rel of removed) {
      expect(fs.existsSync(path.join(root, rel)), rel).toBe(false);
    }
  });

  it('keeps the original manual subfolder import route and importSubfolderAsync export', async () => {
    expect(fs.existsSync(path.join(root, 'app/api/import/subfolder/route.ts'))).toBe(true);
    const route = fs.readFileSync(path.join(root, 'app/api/import/subfolder/route.ts'), 'utf8');
    expect(route).toContain('importSubfolderAsync');
    expect(route).not.toContain('previewSubfolderImport');
    expect(route).not.toContain('1688-collector');

    const mod = await import('../../lib/import-service');
    expect(typeof mod.importSubfolderAsync).toBe('function');
    expect('previewSubfolderImport' in mod).toBe(false);
  });

  it('restores navigation without the collector entry', () => {
    const shell = fs.readFileSync(path.join(root, 'components/AppShell.tsx'), 'utf8');
    expect(shell).not.toContain('1688订单收集');
    expect(shell).not.toContain('/1688-collector');
    expect(shell).not.toContain('NavIconCollector');
    expect(shell).toContain("href: '/import'");
    expect(shell).toContain("label: '商品导入'");
  });

  it('leaves the standalone collector package intact', () => {
    expect(fs.existsSync(path.join(root, 'tools/1688-order-collector/package.json'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'tools/1688-order-collector/start-1688-collector.bat'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'tools/1688-order-collector/src/collector.ts'))).toBe(true);
  });
});
