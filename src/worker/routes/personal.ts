// Per-person tools: saved searches (pinned in the menu), reminders with a note, and the list of
// attachments that can be added to a new message from other mail ("Attach from email").
import { Hono, type Context } from 'hono';
import type { AppBindings } from '../types';
import { body, intParam } from '../lib/validate';
import { all, first, placeholders, run } from '../db/db';
import { accessibleMailboxes, assertMailbox, assertThread } from '../auth/access';
import { currentUser } from '../auth/middleware';
import { badRequest, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import { reminderPatchSchema, reminderSchema, savedSearchRenameSchema, savedSearchSchema, templateSchema } from '../../shared/schemas';

export const personal = new Hono<AppBindings>();

const MAX_SAVED = 50;
const MAX_OPEN_REMINDERS = 500;

personal.get('/saved-searches', async (c) => {
  const user = currentUser(c);
  const rows = await all<{ id: number; name: string; query: string }>(c.env.DB, 'SELECT id, name, query FROM saved_searches WHERE user_id = ? ORDER BY position, id', user.id);
  return c.json(rows);
});

personal.post('/saved-searches', async (c) => {
  const user = currentUser(c);
  const input = await body(c, savedSearchSchema);
  const count = await first<{ n: number; p: number | null }>(c.env.DB, 'SELECT COUNT(*) AS n, MAX(position) AS p FROM saved_searches WHERE user_id = ?', user.id);
  if ((count?.n ?? 0) >= MAX_SAVED) throw badRequest(`You can save up to ${MAX_SAVED} searches.`);
  const id = newId();
  await run(c.env.DB, 'INSERT INTO saved_searches (id, user_id, name, query, position, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, user.id, input.name, input.query, (count?.p ?? 0) + 1, Date.now());
  return c.json({ id });
});

personal.patch('/saved-searches/:id', async (c) => {
  const user = currentUser(c);
  const input = await body(c, savedSearchRenameSchema);
  const r = await c.env.DB.prepare('UPDATE saved_searches SET name = ? WHERE id = ? AND user_id = ?').bind(input.name, intParam(c, 'id'), user.id).run();
  if (!r.meta.changes) throw notFound('Saved search not found.');
  return c.json({ ok: true });
});

personal.delete('/saved-searches/:id', async (c) => {
  const user = currentUser(c);
  await run(c.env.DB, 'DELETE FROM saved_searches WHERE id = ? AND user_id = ?', intParam(c, 'id'), user.id);
  return c.json({ ok: true });
});

// Open reminders in the inboxes this person can still see, soonest first.
personal.get('/reminders', async (c) => {
  const user = currentUser(c);
  const ids = (await accessibleMailboxes(c.env.DB, user)).map((a) => a.mailboxId);
  if (!ids.length) return c.json([]);
  const rows = await all<{ id: number; thread_id: number; message_id: number | null; remind_at: number; note: string; subject: string; mailbox_id: number }>(
    c.env.DB,
    `SELECT r.id, r.thread_id, r.message_id, r.remind_at, r.note, t.subject, t.mailbox_id FROM reminders r JOIN threads t ON t.id = r.thread_id
      WHERE r.user_id = ? AND r.done_at IS NULL AND t.mailbox_id IN (${placeholders(ids.length)}) ORDER BY r.remind_at LIMIT ${MAX_OPEN_REMINDERS}`,
    user.id,
    ...ids,
  );
  return c.json(rows.map((r) => ({ id: r.id, threadId: r.thread_id, messageId: r.message_id, at: r.remind_at, note: r.note, subject: r.subject, mailboxId: r.mailbox_id })));
});

personal.get('/threads/:id/reminders', async (c) => {
  const user = currentUser(c);
  const t = await assertThread(c.env.DB, user, intParam(c, 'id'));
  const rows = await all<{ id: number; message_id: number | null; remind_at: number; note: string }>(
    c.env.DB,
    'SELECT id, message_id, remind_at, note FROM reminders WHERE user_id = ? AND thread_id = ? AND done_at IS NULL ORDER BY remind_at',
    user.id,
    t.threadId,
  );
  return c.json(rows.map((r) => ({ id: r.id, threadId: t.threadId, messageId: r.message_id, at: r.remind_at, note: r.note })));
});

personal.post('/threads/:id/reminders', async (c) => {
  const user = currentUser(c);
  const t = await assertThread(c.env.DB, user, intParam(c, 'id'));
  const input = await body(c, reminderSchema);
  if (input.messageId) {
    const m = await first(c.env.DB, 'SELECT id FROM messages WHERE id = ? AND thread_id = ?', input.messageId, t.threadId);
    if (!m) throw badRequest('That message is not in this conversation.');
  }
  const open = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) AS n FROM reminders WHERE user_id = ? AND done_at IS NULL', user.id);
  if ((open?.n ?? 0) >= MAX_OPEN_REMINDERS) throw badRequest('You have too many open reminders. Mark some as done first.');
  const id = newId();
  await run(
    c.env.DB,
    'INSERT INTO reminders (id, user_id, thread_id, message_id, remind_at, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id,
    user.id,
    t.threadId,
    input.messageId ?? null,
    input.at,
    input.note,
    Date.now(),
  );
  return c.json({ id });
});

personal.patch('/reminders/:id', async (c) => {
  const user = currentUser(c);
  const input = await body(c, reminderPatchSchema);
  const r = await first<{ id: number }>(c.env.DB, 'SELECT id FROM reminders WHERE id = ? AND user_id = ?', intParam(c, 'id'), user.id);
  if (!r) throw notFound('Reminder not found.');
  const sets: string[] = [];
  const params: (number | string | null)[] = [];
  if (input.at !== undefined) {
    sets.push('remind_at = ?');
    params.push(input.at);
  }
  if (input.note !== undefined) {
    sets.push('note = ?');
    params.push(input.note);
  }
  if (input.done !== undefined) {
    sets.push('done_at = ?');
    params.push(input.done ? Date.now() : null);
  }
  if (sets.length) await run(c.env.DB, `UPDATE reminders SET ${sets.join(', ')} WHERE id = ?`, ...params, r.id);
  return c.json({ ok: true });
});

personal.delete('/reminders/:id', async (c) => {
  const user = currentUser(c);
  await run(c.env.DB, 'DELETE FROM reminders WHERE id = ? AND user_id = ?', intParam(c, 'id'), user.id);
  return c.json({ ok: true });
});

// Attachments of mail in this person's inboxes, newest first, for "Attach from email". Filtered by
// file name, subject or sender. Inline images (logos in signatures and newsletters) are left out.
personal.get('/attachments', async (c) => {
  const user = currentUser(c);
  const ids = (await accessibleMailboxes(c.env.DB, user)).map((a) => a.mailboxId);
  if (!ids.length) return c.json([]);
  const q = (c.req.query('q') ?? '').trim().toLowerCase().slice(0, 100);
  const like = `%${q.replace(/[%_\\]/g, '')}%`;
  const rows = await all<{ id: number; filename: string | null; content_type: string; size: number; message_id: number; subject: string; from_name: string | null; from_addr: string; sent_at: number; mailbox_id: number }>(
    c.env.DB,
    `SELECT a.id, a.filename, a.content_type, a.size, m.id AS message_id, m.subject, m.from_name, m.from_addr, m.sent_at, m.mailbox_id
      FROM attachments a JOIN messages m ON m.id = a.message_id
      WHERE m.mailbox_id IN (${placeholders(ids.length)}) AND m.status NOT IN ('draft', 'scheduled') AND a.inline = 0
        ${q ? 'AND (LOWER(a.filename) LIKE ? OR LOWER(m.subject) LIKE ? OR LOWER(m.from_addr) LIKE ? OR LOWER(COALESCE(m.from_name, \'\')) LIKE ?)' : ''}
      ORDER BY m.sent_at DESC LIMIT 40`,
    ...ids,
    ...(q ? [like, like, like, like] : []),
  );
  return c.json(
    rows.map((r) => ({ id: r.id, filename: r.filename, contentType: r.content_type, size: r.size, messageId: r.message_id, subject: r.subject, from: r.from_name || r.from_addr, sentAt: r.sent_at, mailboxId: r.mailbox_id })),
  );
});

// Reply templates ----------------------------------------------------------------------------------

const MAX_TEMPLATES = 200;

// This person's own templates and the ones shared with their inboxes.
personal.get('/templates', async (c) => {
  const user = currentUser(c);
  const ids = (await accessibleMailboxes(c.env.DB, user)).map((a) => a.mailboxId);
  const rows = await all<{ id: number; user_id: number | null; mailbox_id: number | null; name: string; subject: string; html: string; owner: string | null }>(
    c.env.DB,
    `SELECT t.id, t.user_id, t.mailbox_id, t.name, t.subject, t.html, u.name AS owner FROM templates t LEFT JOIN users u ON u.id = t.user_id
      WHERE (t.mailbox_id IS NULL AND t.user_id = ?)${ids.length ? ` OR t.mailbox_id IN (${placeholders(ids.length)})` : ''}
      ORDER BY t.name COLLATE NOCASE LIMIT ${MAX_TEMPLATES}`,
    user.id,
    ...ids,
  );
  return c.json(rows.map((r) => ({ id: r.id, name: r.name, subject: r.subject, html: r.html, mailboxId: r.mailbox_id, mine: r.user_id === user.id, owner: r.owner })));
});

// A template this person may change: their own, or one shared with an inbox they're in.
async function editableTemplate(c: Context<AppBindings>, id: number) {
  const user = currentUser(c);
  const t = await first<{ id: number; user_id: number | null; mailbox_id: number | null }>(c.env.DB, 'SELECT id, user_id, mailbox_id FROM templates WHERE id = ?', id);
  if (!t) throw notFound('Template not found.');
  if (t.mailbox_id) await assertMailbox(c.env.DB, user, t.mailbox_id).catch(() => {
    throw notFound('Template not found.');
  });
  else if (t.user_id !== user.id) throw notFound('Template not found.');
  return t;
}

personal.post('/templates', async (c) => {
  const user = currentUser(c);
  const input = await body(c, templateSchema);
  if (input.mailboxId) await assertMailbox(c.env.DB, user, input.mailboxId);
  const count = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) AS n FROM templates WHERE user_id = ?', user.id);
  if ((count?.n ?? 0) >= MAX_TEMPLATES) throw badRequest(`You can have up to ${MAX_TEMPLATES} templates.`);
  const id = newId();
  const now = Date.now();
  await run(
    c.env.DB,
    'INSERT INTO templates (id, user_id, mailbox_id, name, subject, html, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    user.id,
    input.mailboxId ?? null,
    input.name,
    input.subject,
    input.html,
    now,
    now,
  );
  return c.json({ id });
});

personal.put('/templates/:id', async (c) => {
  const user = currentUser(c);
  const t = await editableTemplate(c, intParam(c, 'id'));
  const input = await body(c, templateSchema);
  if (input.mailboxId) await assertMailbox(c.env.DB, user, input.mailboxId);
  await run(c.env.DB, 'UPDATE templates SET name = ?, subject = ?, html = ?, mailbox_id = ?, updated_at = ? WHERE id = ?', input.name, input.subject, input.html, input.mailboxId ?? null, Date.now(), t.id);
  return c.json({ ok: true });
});

personal.delete('/templates/:id', async (c) => {
  const t = await editableTemplate(c, intParam(c, 'id'));
  await run(c.env.DB, 'DELETE FROM templates WHERE id = ?', t.id);
  return c.json({ ok: true });
});
