import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true
}).trim();
if (!/^[0-9a-f]{7,40}$/i.test(commit)) throw new Error('COLLECTOR_BUILD_COMMIT_INVALID');
const target = path.join(root, 'dist', 'build-info.json');
fs.mkdirSync(path.dirname(target), { recursive: true });
const temporary = `${target}.${process.pid}.tmp`;
fs.writeFileSync(temporary, `${JSON.stringify({
  commit,
  builtAt: new Date().toISOString()
}, null, 2)}\n`, 'utf8');
fs.renameSync(temporary, target);
console.log(`Collector build commit: ${commit}`);
