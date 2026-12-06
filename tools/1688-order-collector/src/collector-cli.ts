import { spawn } from 'node:child_process';
import { startCollectorServer } from './server.js';

function openUrl(url: string): void {
  const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(command, [url], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

startCollectorServer()
  .then(({ collector }) => {
    const url = `http://localhost:${collector.config.port}`;
    console.log(`1688 Collector: ${url}`);
    if (process.env.COLLECTOR_DISABLE_SHELL_OPEN !== '1') openUrl(url);
  })
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
