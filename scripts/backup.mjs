// Weekly backup of the mail database (run by .github/workflows/backup.yml; see BACKUP.md).
// `wrangler d1 export` refuses databases with an FTS5 virtual table, so every real table is exported
// by name (data only) and the search index (messages_fts*) is skipped: it is rebuilt from
// message_bodies by its triggers when a backup is imported. Sessions, login attempts and caches are
// left out too. The .sql.gz goes to the private R2 bucket under backups/.
//
//   node scripts/backup.mjs            remote database → R2 (needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID)
//   BACKUP_LOCAL=1 node scripts/backup.mjs   local dev database → ./backup-local.sql.gz (no upload)
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const DB = 'openinbox';
const BUCKET = process.env.BACKUP_BUCKET || 'openinbox-mail';
const LOCAL = process.env.BACKUP_LOCAL === '1';
// Cloudflare's own _cf_* tables (_cf_METADATA, _cf_KV) are internal: D1 refuses writes to them, so a
// backup that contained them could not be imported.
const SKIP = new Set(['sqlite_sequence', 'd1_migrations', 'sessions', 'auth_attempts', 'cache']);
const where = LOCAL ? '--local' : '--remote';

if (!LOCAL && (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID)) {
  console.error('Missing CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID (add the CLOUDFLARE_BACKUP_TOKEN secret: BACKUP.md).');
  process.exit(1);
}

const wrangler = (args) => execFileSync('npx', ['wrangler', ...args, '--config', 'wrangler.jsonc'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

const listed = JSON.parse(wrangler(['d1', 'execute', DB, where, '--json', '--command', "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"]));
const tables = listed[0].results.map((r) => r.name).filter((n) => !SKIP.has(n) && !n.startsWith('_cf_') && !n.startsWith('messages_fts'));
console.log(`Exporting ${tables.length} tables: ${tables.join(', ')}`);

const sqlFile = 'backup.sql';
wrangler(['d1', 'export', DB, where, '--no-schema', '--output', sqlFile, ...tables.flatMap((t) => ['--table', t])]);
const gz = gzipSync(readFileSync(sqlFile), { level: 9 });
const day = new Date().toISOString().slice(0, 10);

if (LOCAL) {
  writeFileSync('backup-local.sql.gz', gz);
  console.log(`Wrote backup-local.sql.gz (${gz.length} bytes, from ${statSync(sqlFile).size} bytes of SQL)`);
} else {
  const gzFile = `openinbox-${day}.sql.gz`;
  writeFileSync(gzFile, gz);
  wrangler(['r2', 'object', 'put', `${BUCKET}/backups/${gzFile}`, '--file', gzFile, '--content-type', 'application/gzip', '--remote']);
  console.log(`Uploaded backups/${gzFile} to R2 bucket ${BUCKET} (${gz.length} bytes)`);
}
