#!/usr/bin/env node
/* Safe SQLite backup for Khadimi.
 * Usage:
 *   node scripts/backup.mjs [destination-file]
 * Environment:
 *   KHADIMI_DB_PATH  source database (default: ./data/khadimi.sqlite)
 * The backup contains user data and encrypted keys: store it privately,
 * never commit it, and keep KHADIMI_SECRET backed up separately.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const source = path.resolve(process.env.KHADIMI_DB_PATH || './data/khadimi.sqlite');
if (!fs.existsSync(source)) {
  console.error(`Database not found: ${source}`);
  process.exit(1);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const destination = path.resolve(process.argv[2] || `./backups/khadimi-${stamp}.sqlite`);
if (destination === source) {
  console.error('Backup destination must differ from the live database.');
  process.exit(1);
}
fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
try { fs.chmodSync(path.dirname(destination), 0o700); } catch {}
if (fs.existsSync(destination)) {
  console.error(`Refusing to overwrite existing backup: ${destination}`);
  process.exit(1);
}

const db = new DatabaseSync(source, { readOnly: true });
try {
  const escaped = destination.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);
} finally {
  db.close();
}
try { fs.chmodSync(destination, 0o600); } catch {}
const check = new DatabaseSync(destination, { readOnly: true });
try {
  const row = check.prepare('PRAGMA integrity_check').get();
  const result = row?.integrity_check || Object.values(row || {})[0];
  if (result !== 'ok') throw new Error(`integrity_check: ${result}`);
} finally {
  check.close();
}
console.log(`Backup written and verified: ${destination}`);
