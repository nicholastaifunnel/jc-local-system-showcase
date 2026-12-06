import { spawn } from 'node:child_process';
process.stdin.resume();
process.stdin.once('end', () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
  process.stdout.write(JSON.stringify({ parent: process.pid, child: child.pid }) + '\n');
  setInterval(() => {}, 1000);
});
