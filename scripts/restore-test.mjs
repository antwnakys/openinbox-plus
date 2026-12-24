// Weekly restore test (run by .github/workflows/restore-test.yml; see BACKUP.md). It downloads the
// newest backup from R2, imports it into a fresh throwaway local database, and checks that the mail is
// all there and that search works. It prints counts only, never any mail content.
//
//   node scripts/restore-test.mjs                                newest backup in R2 (needs
//                                                                CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID)
//   RESTORE_FILE=backup-local.sql.gz node scripts/restore-test.mjs   a local backup file instead
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { prepareRestore, schemaOf } from './restore-prepare.mjs';

const BUCKET = process.env.BACKUP_BUCKET || 'openinbox-mail';
const STATE = '.wrangler/restore-test';
const SQL = 'restore-test.sql';

const wrangler = (args) => execFileSync('npx', ['wrangler', ...args, '--config', 'wrangler.jsonc'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const local = (args) => wrangler([...args, '--local', '--persist-to', STATE]);
const query = (sql) => JSON.parse(local(['d1', 'execute', 'DB', '--json', '--command', sql]))[0].results;
// Wrangler's own error line, without colors and log noise.
const why = (e) =>
  String(e.stderr || e.message)
    // eslint-disable-next-line no-control-regex -- strips terminal color codes
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .filter((l) => /ERROR|error:/i.test(l))
    .map((l) => l.replace(/^.*\[ERROR\]\s*/, '').trim())
    .slice(-2)
    .join(' ') || 'unknown error';
const fail = (msg) => {
  console.error(`::error::${msg}`);
  process.exit(1);
};

// 1. Find the backup.
let gzFile = process.env.RESTORE_FILE;
let downloaded = false;
if (!gzFile) {
  if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) fail('Missing CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID (the CLOUDFLARE_BACKUP_TOKEN secret).');
  for (let back = 0; back <= 9 && !gzFile; back++) {
    const name = `openinbox-${new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10)}.sql.gz`;
    try {
      wrangler(['r2', 'object', 'get', `${BUCKET}/backups/${name}`, '--file', name, '--remote']);
      if (existsSync(name) && readFileSync(name).length > 0) gzFile = name;
    } catch {
      // not there; try the day before
    }
  }
  if (!gzFile) fail('No backup from the last 10 days found in R2 (backups/openinbox-YYYY-MM-DD.sql.gz). Did the weekly backup run?');
  downloaded = true;
}
console.log(`Backup: ${gzFile} (${readFileSync(gzFile).length} bytes)`);

try {
  // 2. A fresh, empty database with the current schema, then the backup's data.
  rmSync(STATE, { recursive: true, force: true });
  local(['d1', 'migrations', 'apply', 'DB']);
  // Columns or tables the live database has but no migration creates would stop the import, so
  // they are added first (like scripts/restore-prepare.mjs does for a real restore), with a warning.
  const prepared = prepareRestore(gunzipSync(readFileSync(gzFile)).toString('utf8'), schemaOf(['--local', '--persist-to', STATE]));
  if (prepared.added.length)
    console.log(`::warning::The live database has columns or tables that no migration creates: ${prepared.added.join(', ')}. A restore keeps them (scripts/restore-prepare.mjs); add a migration if the app needs them.`);
  writeFileSync(SQL, prepared.sql);
  try {
    local(['d1', 'execute', 'DB', '--file', SQL]);
  } catch (e) {
    fail(`The backup did not import into a fresh database: ${why(e)}`);
  }

  // 3. Is everything there?
  const [c] = query(
    'SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM mailboxes) AS inboxes, (SELECT COUNT(*) FROM domains) AS domains, (SELECT COUNT(*) FROM threads) AS threads, (SELECT COUNT(*) FROM messages) AS messages, (SELECT COUNT(*) FROM message_bodies) AS bodies',
  );
  console.log(`Restored: ${c.users} users, ${c.inboxes} inboxes, ${c.domains} domains, ${c.threads} conversations, ${c.messages} messages, ${c.bodies} message bodies`);
  if (!c.users || !c.inboxes || !c.domains) fail('The restored database has no users, inboxes or domains.');

  // 4. Does search work? The index refills from message_bodies on import; check it is consistent and
  //    finds a real word (picked from the data, not printed).
  try {
    local(['d1', 'execute', 'DB', '--command', "INSERT INTO messages_fts (messages_fts) VALUES ('integrity-check')"]);
  } catch (e) {
    fail(`The search index failed its integrity check after the restore: ${why(e)}`);
  }
  if (c.bodies > 0) {
    const sample = query("SELECT subject FROM message_bodies WHERE subject <> '' ORDER BY message_id DESC LIMIT 20")
      .map((r) => (String(r.subject).match(/[A-Za-z]{4,}/) || [])[0])
      .find(Boolean);
    if (sample) {
      const [{ n }] = query(`SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH '"${sample}"'`);
      if (!n) fail('Search found nothing for a word that is in the restored mail.');
      console.log('Search: works');
    }
  }
  console.log('Restore test passed.');
} finally {
  rmSync(SQL, { force: true });
  rmSync(STATE, { recursive: true, force: true });
  if (downloaded) rmSync(gzFile, { force: true });
}
