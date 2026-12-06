import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const port = Number(process.env['1688_COLLECTOR_PORT'] || '3858');
const url = `http://localhost:${port}`;
let expectedCommit = null;
try {
  expectedCommit = JSON.parse(
    fs.readFileSync(path.resolve('dist', 'build-info.json'), 'utf8')
  ).commit;
} catch {
  expectedCommit = null;
}
const request = http.get(`${url}/api/health`, { timeout: 2000 }, (response) => {
  const chunks = [];
  response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
  response.on('end', () => {
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (response.statusCode !== 200 || body.service !== 'jc-1688-order-collector') process.exit(1);
      if (!expectedCommit || body.buildCommit !== expectedCommit) {
        console.error(
          `OUTDATED_COLLECTOR_RUNNING: expected=${expectedCommit ?? 'unknown'} actual=${body.buildCommit ?? 'legacy-build'}`
        );
        process.exit(2);
      }
      if (process.env.COLLECTOR_DISABLE_SHELL_OPEN !== '1') {
        const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
        const child = spawn(command, [url], { detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
      }
      process.exit(0);
    } catch {
      process.exit(1);
    }
  });
});
request.on('timeout', () => request.destroy());
request.on('error', () => process.exit(1));
