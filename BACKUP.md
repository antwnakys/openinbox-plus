# Mail backups

Every Sunday at 03:17 UTC, the **Weekly mail backup** workflow exports the D1 database `openinbox`
and uploads it to the private R2 bucket `openinbox-mail` as `backups/openinbox-YYYY-MM-DD.sql.gz`.
Run it any time from **Actions → Weekly mail backup → Run workflow**.

What's in it: every table (users, inboxes, threads, messages, message bodies, attachments' metadata,
labels, settings…) as data-only SQL. Left out: login sessions, login attempts, caches, and the
search index (rebuilt automatically on restore). Large attachments kept in R2 (`raw/…`) stay in the
bucket; they are not in the .sql. Stored credentials stay encrypted with the Worker's ENCRYPTION_KEY
(the recovery key), which is **not** in the backup: keep the recovery key safe, a restore needs it.

Cloudflare D1 also keeps its own short point-in-time history ("Time Travel") for recent mistakes.

## One-time setup
1. Cloudflare → **Manage account → Account API tokens → Create token → Custom token**:
   - Account → **D1** → **Edit**
   - Account → **Workers R2 Storage** → **Edit**
   - Account resources: your account. Create it and copy the token.
2. GitHub → this repo → **Settings → Secrets and variables → Actions → New repository secret**:
   name `CLOUDFLARE_BACKUP_TOKEN`, value: the token. (Never paste it anywhere else.)
3. Optional: Cloudflare → **R2 → openinbox-mail → Settings → Object lifecycle rules**: delete
   objects with prefix `backups/` after 90 days, so old backups clean themselves up.
4. Actions → **Weekly mail backup → Run workflow** once, and check that the file appears in R2.

## Weekly restore test
Every Sunday at 04:17 UTC, an hour after the backup, the **Weekly restore test** workflow runs
`scripts/restore-test.mjs`. It downloads the newest backup, imports it into a fresh throwaway database
on GitHub's runner, and checks that users, inboxes and messages are there and that search works. It
prints counts only, never mail content. If it fails, GitHub emails you, which means the backups need a
look before you ever need one. Run it any time from **Actions → Weekly restore test → Run workflow**.
To test a file locally: `RESTORE_FILE=openinbox-YYYY-MM-DD.sql.gz node scripts/restore-test.mjs`.
If the live database has columns or tables that no migration creates, the test still passes but
shows a warning naming them: a restore keeps them, and a migration should be added if the app needs them.

## Restore (into a new database)
1. Download the backup from R2 and unzip it: `gunzip openinbox-YYYY-MM-DD.sql.gz`.
2. `npx wrangler d1 create openinbox-restore`, put its `database_id` in `wrangler.jsonc`, then
   `npx wrangler d1 migrations apply DB --remote` to create the empty schema.
3. `node scripts/restore-prepare.mjs openinbox-YYYY-MM-DD.sql`. The live database can have a column
   or table that no migration creates (added by hand or by another tool), and the import would stop
   at it. This writes `openinbox-YYYY-MM-DD.ready.sql`, which adds those first, and lists them.
4. `npx wrangler d1 execute openinbox-restore --remote --file openinbox-YYYY-MM-DD.ready.sql`
5. Deploy (push to `main`). The Worker keeps its ENCRYPTION_KEY, so stored credentials keep working.

Tested locally: export of a populated database → import into a fresh one gave the same messages,
threads and users, and search worked (the FTS index refilled from message_bodies).

## More ways to back up and restore
[UPSTREAM-BACKUP.md](UPSTREAM-BACKUP.md) is the original project's guide. It covers D1 **Time Travel**
(point-in-time restore of the last 7 or 30 days, always on and the quickest way back from a mistake),
manual exports, the R2 bucket and the encryption key.
