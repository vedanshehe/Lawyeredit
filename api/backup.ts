import { chmodSync, linkSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

export async function snapshot(source: string, destination: string) {
  const output = resolve(destination);
  const temp = mkdtempSync(join(dirname(output), '.lawyeredit-backup-'));
  const partial = join(temp, 'snapshot.sqlite');
  try {
    const db = new DatabaseSync(source, { readOnly: true });
    try { await backup(db, partial); }
    finally { db.close(); }

    const copy = new DatabaseSync(partial, { readOnly: true });
    try {
      if (copy.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') {
        throw new Error('Backup failed SQLite integrity verification.');
      }
    } finally { copy.close(); }

    // Publish the completed file without replacing any existing backup.
    if (process.platform !== 'win32') chmodSync(partial, 0o600);
    linkSync(partial, output);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const target = process.argv[2];
  if (!target) throw new Error('Pass an unused destination path in an existing directory.');
  const source = process.env.DB_PATH ?? 'data/lawyeredit.sqlite';
  if (source === ':memory:') throw new Error('Backups require a persistent database file.');
  await snapshot(resolve(source), target);
  console.log('Backup saved to ' + resolve(target));
}
