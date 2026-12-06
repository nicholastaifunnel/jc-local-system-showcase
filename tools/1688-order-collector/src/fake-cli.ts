import { startFake1688 } from './fake-server.js';

const port = Number(process.env.FAKE_1688_PORT ?? '3868');
startFake1688(port)
  .then(() => console.log(`Fake 1688 listening on http://127.0.0.1:${port}`))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
