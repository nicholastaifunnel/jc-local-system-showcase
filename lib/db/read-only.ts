import Database from 'better-sqlite3';
import { DB_PATH } from '../paths';

/** No startup, migrations, directory creation, WAL setup, or maintenance. */
export function withReadOnlyDb<T>(read: (db: Database.Database) => T): T {
  const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
  try {
    db.pragma('query_only = ON');
    return db.transaction(() => read(db))();
  } finally {
    db.close();
  }
}
