import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const scriptPath = path.resolve(process.cwd(), 'install-desktop-shortcut.ps1');

describe('desktop shortcut installer', () => {
  it('uses only the approved desktop shortcut contract', () => {
    const script = fs.readFileSync(scriptPath, 'utf8');

    expect(script).toContain(
      "$title = '\"1688 \\u5df2\\u53d1\\u8d27\\u8ba2\\u5355\\u6536\\u96c6\\u5668\"' | ConvertFrom-Json"
    );
    expect(script).toContain(
      "$shortcutPath = Join-Path 'C:\\Users\\HP\\Desktop' ($title + '.lnk')"
    );
    expect(script).toContain(
      "$targetPath = 'C:\\jc-local-system\\tools\\1688-order-collector\\start-1688-collector.bat'"
    );
    expect(script).toContain(
      "$workingDirectory = 'C:\\jc-local-system\\tools\\1688-order-collector'"
    );
    expect(script).toContain('$description = $title');
    expect(script).toContain('link.SetPath(targetPath)');
    expect(script).toContain('link.SetWorkingDirectory(workingDirectory)');
    expect(script).toContain('link.SetDescription(description)');
    expect(script).toContain('((IPersistFile)link).Save(shortcutPath, true)');
    expect(script).toContain('$saved = $item.GetLink');
  });

  it('rejects attempts to supply arbitrary shortcut paths', () => {
    const unexpected = path.join(
      os.tmpdir(),
      `collector-unexpected-shortcut-${process.pid}.lnk`
    );
    expect(fs.existsSync(unexpected)).toBe(false);
    const result = spawnSync(
      'PowerShell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        unexpected
      ],
      { encoding: 'utf8' }
    );

    expect(result.status).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toMatch(
      /SHORTCUT_ARGUMENTS_NOT_ALLOWED|positional parameter cannot be found/i
    );
    expect(fs.existsSync(unexpected)).toBe(false);
  });
});
