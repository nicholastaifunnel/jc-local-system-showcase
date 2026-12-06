import { createGateway } from './gateway.mjs';
import { createFixtureOrigin } from './fixture.mjs';
import { jwtDiagnostic } from './jwt-diagnostics.mjs';
import { createSnapshotReceiver } from './trust-snapshot.mjs';

let gateway, snapshots, failing = false;
const fail = error => {
  failing = true;
  gateway?.stop();
  if (['STALE_ACCESS_SNAPSHOT','INVALID_ACCESS_SNAPSHOT','EXPIRED_ACCESS_SNAPSHOT'].includes(error?.message)) {
    setTimeout(() => process.exit(1), 100);
    try { process.send({snapshotFailure:error.message}, () => process.exit(1)); return; } catch { process.exit(1); }
  }
  if (error?.jwtDiagnostic) {
    try {
      const detail = jwtDiagnostic(error.jwtDiagnostic);
      setTimeout(() => process.exit(1), 100);
      process.send({workerFailure:true,jwtDiagnostic:detail}, () => process.exit(1));
      return;
    } catch { /* Never forward raw errors. */ }
  }
  process.exit(1);
};
process.on('message', message => {
  if (message.probeCommand) {
    try {
      if (!gateway || !['arm','snapshot','listener'].includes(message.probeCommand)
          || !Number.isSafeInteger(message.probeSequence)) throw Error('INVALID_PROBE_DIAGNOSTIC');
      if (message.probeCommand === 'arm') gateway.armProbe(message.nonce);
      process.send({probeSequence:message.probeSequence,...gateway.probeSnapshot()});
    } catch { gateway?.stop(); process.exit(1); }
    return;
  }
  if (!message.accessSnapshot) return;
  try {
    if (!gateway || !snapshots) throw Error('NOT_READY');
    process.send(snapshots.receive(message.accessSnapshot));
  }
  catch (error) { fail(error); }
});
process.once('message', async config => {
  try {
    let options = {};
    if (config.mode === 'fixture') {
      const fixture = await createFixtureOrigin(config.internalToken);
      options = { origin: fixture.origin };
      snapshots = createSnapshotReceiver({ apply: (access, ageMs) => {
        if (gateway) gateway.updateAccess(access, ageMs);
        else { gateway = createGateway({ ...config, ...access }, { ...options, initialAccessAgeMs:ageMs });
          gateway.server.once('close', () => fixture.server.close()); }
      } });
    } else if (config.mode === 'production') snapshots = createSnapshotReceiver({ apply: (access, ageMs) => {
      if (gateway) gateway.updateAccess(access, ageMs);
      else gateway = createGateway({ ...config, ...access }, { initialAccessAgeMs:ageMs });
    } });
    else throw Error('INVALID_MODE');
    const ack = snapshots.receive(config.initialSnapshot);
    gateway.server.once('error', () => process.exit(1));
    gateway.server.listen(3851, '127.0.0.1', () => process.send({ ready: true, ...ack }));
    gateway.server.once('close', () => { if (!failing) process.exit(0); });
  } catch (error) { fail(error); }
});
process.on('disconnect', () => { gateway?.stop(); process.exit(0); });
process.on('SIGTERM', () => { gateway?.stop(); process.exit(0); });
setTimeout(() => { if (!gateway) process.exit(1); }, 10000).unref();
