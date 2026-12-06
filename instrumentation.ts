export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { initOnStartup } = await import('./lib/startup');
    initOnStartup();
    // Controlled read-only runtime verification may opt out of scheduled
    // maintenance. Normal production startup behavior is unchanged.
    if (process.env.JC_SKIP_STARTUP_MAINTENANCE === '1') return;
    const { runDailyBackupIfNeeded } = await import('./lib/backup');
    const { runDailyImageCleanupIfNeeded } = await import('./lib/image-cleanup');
    void runDailyBackupIfNeeded();
    setImmediate(() => {
      try {
        runDailyImageCleanupIfNeeded();
      } catch {
        // non-blocking
      }
    });
  }
}
