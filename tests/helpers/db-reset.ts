import fs from 'fs';
import { closeDb } from '@/lib/db';
import { DB_PATH } from '@/lib/paths';

export function resetTestDatabase(): void {
  closeDb();
  // Allow WAL handles to release on Windows before unlink.
  const pause = (ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* spin */
    }
  };
  pause(50);
  if (fs.existsSync(DB_PATH)) {
    try {
      fs.unlinkSync(DB_PATH);
    } catch {
      pause(200);
      if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH);
    }
  }
  const wal = `${DB_PATH}-wal`;
  const shm = `${DB_PATH}-shm`;
  if (fs.existsSync(wal)) fs.unlinkSync(wal);
  if (fs.existsSync(shm)) fs.unlinkSync(shm);
}
