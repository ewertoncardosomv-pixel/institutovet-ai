import { loadConfig } from '../config.js';
import { createDb } from '../lib/db.js';
import { runMigrations } from '../lib/migrator.js';

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
try {
  await runMigrations(db);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
