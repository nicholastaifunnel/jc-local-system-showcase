// hrtime uses the OS monotonic clock, shared by this supervisor and its worker.
export const snapshotClock = () => Number(process.hrtime.bigint() / 1000000n);
export const SNAPSHOT_MAX_AGE_MS = 60000;

export async function readReadinessSnapshot(read, setStage) {
  // Keep TUNNEL_READINESS while pending so its hard deadline remains correctly
  // classified. Only an actual preflight rejection changes the failure phase.
  try {
    const snapshot = await read({ running: true });
    return { ...snapshot, tunnelConnected:snapshot.access.tunnelConnected };
  } catch (error) { setStage('CLOUDFLARE_PREFLIGHT'); throw error; }
}

export function createSnapshotSource({ read, now = Date.now, monotonic = snapshotClock }) {
  let issued = 0;
  return async options => {
    const snapshotSequence = ++issued;
    const checkedAt = now(), checkedMono = monotonic();
    const value = await read(options);
    if (snapshotSequence !== issued) throw Error('STALE_ACCESS_SNAPSHOT');
    return { snapshotSequence, checkedAt, checkedMono, access: {
      jwks: structuredClone(value.jwks), serviceTokenExpiresAt: value.serviceTokenExpiresAt,
      tunnelConnected: value.tunnelConnected,
    } };
  };
}

export function createSnapshotReceiver({ apply, now = Date.now, monotonic = snapshotClock }) {
  let sequence = 0, previousMono = -Infinity, previousUtc = -Infinity;
  return {
    receive(snapshot) {
      const { snapshotSequence, checkedAt, checkedMono, access } = snapshot ?? {};
      if (!Number.isSafeInteger(snapshotSequence) || snapshotSequence <= 0
          || !Number.isFinite(checkedAt) || !Number.isFinite(checkedMono) || !access
          || typeof access.tunnelConnected !== 'boolean') throw Error('INVALID_ACCESS_SNAPSHOT');
      if (snapshotSequence <= sequence || checkedMono < previousMono || checkedAt < previousUtc) throw Error('STALE_ACCESS_SNAPSHOT');
      const wallAge = now() - checkedAt, monoAge = monotonic() - checkedMono;
      const ageMs = Math.max(wallAge, monoAge);
      if (wallAge < 0 || monoAge < 0 || ageMs >= SNAPSHOT_MAX_AGE_MS) throw Error('EXPIRED_ACCESS_SNAPSHOT');
      // Whole snapshot, one atomic application; failed application never advances sequence.
      apply(access, ageMs);
      sequence = snapshotSequence; previousMono = checkedMono; previousUtc = checkedAt;
      return { snapshotSequence: sequence, snapshotApplied: true };
    },
    sequence: () => sequence,
  };
}

// Exactly one full preflight per round, then an acknowledged application, then probe.
export async function refreshAndProbe({ read, apply, probe, setStage, cloudStage, probeStage, initialSnapshot }) {
  setStage(cloudStage);
  const snapshot = initialSnapshot ?? await read({ running: true });
  setStage('SNAPSHOT_APPLY');
  if (!snapshot.access.tunnelConnected) throw Error('TUNNEL_NOT_READY');
  const ack = await apply(snapshot);
  if (ack?.snapshotSequence !== snapshot.snapshotSequence || ack.snapshotApplied !== true) throw Error('SNAPSHOT_ACK_INVALID');
  setStage(probeStage);
  return probe(snapshot);
}
