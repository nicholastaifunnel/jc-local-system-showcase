import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

describe('main application launch policy', () => {
  it('pins development and production npm commands to IPv4 loopback', () => {
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(root, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts.dev).toBe(
      'next dev -p 3847 --hostname 127.0.0.1',
    );
    expect(packageJson.scripts.start).toBe(
      'next start -p 3847 --hostname 127.0.0.1',
    );
  });

  it('pins the desktop start command and keeps its existing port guard and localhost URL', () => {
    const script = fs.readFileSync(path.join(root, 'start-jc-local.bat'), 'utf8');

    expect(script).toContain('set PORT=3847');
    expect(script).toContain('set HOST=127.0.0.1');
    expect(script).toContain('set URL=http://localhost:%PORT%');
    expect(script).toContain(
      'node_modules\\.bin\\next.cmd start -p %PORT% --hostname %HOST%',
    );
    expect(script).toContain('findstr "LISTENING"');
    expect(script).toContain('exit /b 0');
    expect(script).not.toMatch(/taskkill/i);
  });

  it('pins the isolated Playwright server while retaining localhost browser coverage', () => {
    const config = fs.readFileSync(path.join(root, 'playwright.config.ts'), 'utf8');

    expect(config).toContain(
      'command: `npx next start -p ${PORT} --hostname 127.0.0.1`',
    );
    expect(config).toContain('const baseURL = `http://localhost:${PORT}`');
  });
});
