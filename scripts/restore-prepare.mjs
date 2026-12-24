// Makes a backup fit the schema it is restored into. A backup holds the data of the live database,
// and the live database can have a column or table that no migration in this repo creates (added
// by hand, or by another tool). Importing such a backup into a fresh database stopped with
// "table messages has no column named …", so a restore was impossible. This adds what is missing
// (as plain columns or tables, no data is dropped) at the top of the SQL, and says what it added.
//
//   node scripts/restore-prepare.mjs openinbox-YYYY-MM-DD.sql
//     writes openinbox-YYYY-MM-DD.ready.sql, to import in place of the original (see BACKUP.md).
//   scripts/restore-test.mjs uses prepareRestore() before every test import.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const quote = (name) => `"${name.replace(/"/g, '""')}"`;
const unquote = (name) => name.trim().replace(/^"(.*)"$/s, '$1').replace(/""/g, '"');

// The columns of every table that `wrangler d1 export` statements fill: INSERT INTO "t" ("a","b") VALUES …
export function backupColumns(sql) {
  const tables = new Map();
  for (const m of sql.matchAll(/^INSERT INTO ("(?:[^"]|"")+"|\w+) \(([^)]*)\) VALUES/gm)) {
    const table = unquote(m[1]);
    const cols = tables.get(table) ?? new Set();
    for (const c of m[2].match(/"(?:[^"]|"")+"|[^,\s]+/g) ?? []) cols.add(unquote(c));
    tables.set(table, cols);
  }
  return tables;
}

// schema: Map of table name → Set of column names in the database the backup goes into.
// Returns the SQL with the missing tables and columns created first, and what was added.
export function prepareRestore(sql, schema) {
  const statements = [];
  const added = [];
  for (const [table, cols] of backupColumns(sql)) {
    const known = schema.get(table);
    if (!known) {
      statements.push(`CREATE TABLE ${quote(table)} (${[...cols].map(quote).join(', ')});`);
      added.push(`table ${table}`);
      continue;
    }
    for (const c of cols)
      if (!known.has(c)) {
        statements.push(`ALTER TABLE ${quote(table)} ADD COLUMN ${quote(c)};`);
        added.push(`${table}.${c}`);
      }
  }
  return { sql: statements.length ? `${statements.join('\n')}\n${sql}` : sql, added };
}

// The schema of a D1 database through wrangler (args pick it: --local --persist-to …, or --remote).
export function schemaOf(wranglerArgs) {
  const out = execFileSync(
    'npx',
    [
      'wrangler',
      'd1',
      'execute',
      'DB',
      ...wranglerArgs,
      '--json',
      '--command',
      "SELECT m.name AS t, p.name AS c FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type = 'table'",
      '--config',
      'wrangler.jsonc',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const schema = new Map();
  for (const { t, c } of JSON.parse(out)[0].results) schema.set(t, (schema.get(t) ?? new Set()).add(c));
  return schema;
}

// CLI: compare against the schema the migrations in this repo create (in a throwaway local database).
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = process.argv[2];
  if (!file || !file.endsWith('.sql')) {
    console.error('Usage: node scripts/restore-prepare.mjs openinbox-YYYY-MM-DD.sql');
    process.exit(1);
  }
  const state = '.wrangler/restore-prepare';
  rmSync(state, { recursive: true, force: true });
  try {
    execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state, '--config', 'wrangler.jsonc'], { stdio: ['ignore', 'ignore', 'inherit'] });
    const { sql, added } = prepareRestore(readFileSync(file, 'utf8'), schemaOf(['--local', '--persist-to', state]));
    const out = file.replace(/\.sql$/, '.ready.sql');
    writeFileSync(out, sql);
    console.log(added.length ? `Added for the import (not created by any migration): ${added.join(', ')}` : 'The backup matches the schema: nothing to add.');
    console.log(`Wrote ${out}. Import that file.`);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
}
