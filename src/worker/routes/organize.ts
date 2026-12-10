// Organizing conversations beyond labels: linked conversations (several threads tied together as one
// case) and custom fields per inbox (e.g. Status, Reference number) with values on each conversation.
import { Hono, type Context } from 'hono';
import type { AppBindings } from '../types';
import { body, intParam } from '../lib/validate';
import { all, first, placeholders } from '../db/db';
import { accessibleMailboxes, assertMailbox, assertThread } from '../auth/access';
import { currentUser } from '../auth/middleware';
import { badRequest, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import { parseJson } from '../lib/json';
import { bumpState } from '../services/mailboxes';
import { eventStatements } from '../services/team';
import { customFieldSchema, fieldValueSchema, threadLinkSchema } from '../../shared/schemas';

export const organize = new Hono<AppBindings>();

const MAX_LINKS = 50;

const MAX_FIELDS = 20;

// Linked conversations ------------------------------------------------------------------------------

// The conversations linked to this one that this person can open (links to mail in inboxes they
// can't see stay hidden, so a link never reveals another inbox's mail).
organize.get('/threads/:id/links', async (c) => {
  const user = currentUser(c);
  const t = await assertThread(c.env.DB, user, intParam(c, 'id'));
  const ids = (await accessibleMailboxes(c.env.DB, user)).map((a) => a.mailboxId);
  const rows = await all<{ id: number; subject: string; mailbox_id: number; folder: string; last_message_at: number; message_count: number }>(
    c.env.DB,
    `SELECT t.id, t.subject, t.mailbox_id, t.folder, t.last_message_at, t.message_count FROM thread_links l
      JOIN threads t ON t.id = CASE WHEN l.thread_a = ? THEN l.thread_b ELSE l.thread_a END
      WHERE (l.thread_a = ? OR l.thread_b = ?) AND t.mailbox_id IN (${placeholders(ids.length)})
      ORDER BY t.last_message_at DESC LIMIT ${MAX_LINKS}`,
    t.threadId,
    t.threadId,
    t.threadId,
    ...ids,
  );
  return c.json(rows.map((r) => ({ id: r.id, subject: r.subject, mailboxId: r.mailbox_id, folder: r.folder, lastMessageAt: r.last_message_at, messageCount: r.message_count })));
});

organize.post('/threads/:id/links', async (c) => {
  const user = currentUser(c);
  const a = await assertThread(c.env.DB, user, intParam(c, 'id'));
  const { threadId } = await body(c, threadLinkSchema);
  const b = await assertThread(c.env.DB, user, threadId);
  if (a.threadId === b.threadId) throw badRequest("A conversation can't be linked to itself.");
  const count = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) AS n FROM thread_links WHERE thread_a = ? OR thread_b = ?', a.threadId, a.threadId);
  if ((count?.n ?? 0) >= MAX_LINKS) throw badRequest(`A conversation can have up to ${MAX_LINKS} links.`);
  const [lo, hi] = a.threadId < b.threadId ? [a.threadId, b.threadId] : [b.threadId, a.threadId];
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT OR IGNORE INTO thread_links (thread_a, thread_b, created_by, created_at) VALUES (?, ?, ?, ?)').bind(lo, hi, user.id, Date.now()),
    // The history keeps the other conversation's id, not its subject: someone who can open one of the
    // two but not the other must not learn the other's subject (team.ts shows it only to people who can).
    ...eventStatements(c.env.DB, [
      { threadId: a.threadId, userId: user.id, action: 'linked', details: String(b.threadId) },
      { threadId: b.threadId, userId: user.id, action: 'linked', details: String(a.threadId) },
    ]),
    bumpState(c.env.DB, a.mailboxId),
    ...(b.mailboxId !== a.mailboxId ? [bumpState(c.env.DB, b.mailboxId)] : []),
  ]);
  return c.json({ ok: true });
});

organize.delete('/threads/:id/links/:other', async (c) => {
  const user = currentUser(c);
  const a = await assertThread(c.env.DB, user, intParam(c, 'id'));
  // Both sides must be openable, and the link must exist (the same rules as linking).
  const b = await assertThread(c.env.DB, user, intParam(c, 'other'));
  const [lo, hi] = a.threadId < b.threadId ? [a.threadId, b.threadId] : [b.threadId, a.threadId];
  const link = await first(c.env.DB, 'SELECT 1 FROM thread_links WHERE thread_a = ? AND thread_b = ?', lo, hi);
  if (!link) throw notFound('Link not found.');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM thread_links WHERE thread_a = ? AND thread_b = ?').bind(lo, hi),
    bumpState(c.env.DB, a.mailboxId),
    // Like linking: the other inbox refreshes too, so its link list doesn't go stale.
    ...(b.mailboxId !== a.mailboxId ? [bumpState(c.env.DB, b.mailboxId)] : []),
    ...eventStatements(c.env.DB, [
      { threadId: a.threadId, userId: user.id, action: 'unlinked', details: String(b.threadId) },
      { threadId: b.threadId, userId: user.id, action: 'unlinked', details: String(a.threadId) },
    ]),
  ]);
  return c.json({ ok: true });
});

// Custom fields --------------------------------------------------------------------------------------

async function fieldOwner(c: Context<AppBindings>, id: number) {
  const f = await first<{ mailbox_id: number; kind: string; options: string }>(c.env.DB, 'SELECT mailbox_id, kind, options FROM custom_fields WHERE id = ?', id);
  if (!f) throw notFound('Field not found.');
  await assertMailbox(c.env.DB, currentUser(c), f.mailbox_id);
  return f;
}

organize.post('/mailboxes/:id/fields', async (c) => {
  const mailboxId = intParam(c, 'id');
  await assertMailbox(c.env.DB, currentUser(c), mailboxId);
  const input = await body(c, customFieldSchema);
  const count = await first<{ n: number; p: number | null }>(c.env.DB, 'SELECT COUNT(*) AS n, MAX(position) AS p FROM custom_fields WHERE mailbox_id = ?', mailboxId);
  if ((count?.n ?? 0) >= MAX_FIELDS) throw badRequest(`An inbox can have up to ${MAX_FIELDS} fields.`);
  const id = newId();
  try {
    await c.env.DB.batch([
      c.env.DB
        .prepare('INSERT INTO custom_fields (id, mailbox_id, name, kind, options, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(id, mailboxId, input.name, input.kind, JSON.stringify(input.kind === 'select' ? [...new Set(input.options)] : []), (count?.p ?? 0) + 1, Date.now()),
      bumpState(c.env.DB, mailboxId),
    ]);
  } catch {
    throw badRequest(`A field named "${input.name}" already exists.`);
  }
  return c.json({ id });
});

organize.put('/fields/:id', async (c) => {
  const id = intParam(c, 'id');
  const f = await fieldOwner(c, id);
  const input = await body(c, customFieldSchema);
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE custom_fields SET name = ?, kind = ?, options = ? WHERE id = ?').bind(input.name, input.kind, JSON.stringify(input.kind === 'select' ? [...new Set(input.options)] : []), id),
      bumpState(c.env.DB, f.mailbox_id),
    ]);
  } catch {
    throw badRequest(`A field named "${input.name}" already exists.`);
  }
  return c.json({ ok: true });
});

organize.delete('/fields/:id', async (c) => {
  const id = intParam(c, 'id');
  const f = await fieldOwner(c, id);
  await c.env.DB.batch([c.env.DB.prepare('DELETE FROM custom_fields WHERE id = ?').bind(id), bumpState(c.env.DB, f.mailbox_id)]);
  return c.json({ ok: true });
});

organize.get('/threads/:id/fields', async (c) => {
  const t = await assertThread(c.env.DB, currentUser(c), intParam(c, 'id'));
  const rows = await all<{ field_id: number; value: string }>(c.env.DB, 'SELECT field_id, value FROM thread_fields WHERE thread_id = ?', t.threadId);
  return c.json(rows.map((r) => ({ fieldId: r.field_id, value: r.value })));
});

// Sets (or, with an empty value, clears) one field on a conversation. A list field only takes one of
// its choices.
organize.put('/threads/:id/fields/:fieldId', async (c) => {
  const user = currentUser(c);
  const t = await assertThread(c.env.DB, user, intParam(c, 'id'));
  const fieldId = intParam(c, 'fieldId');
  const f = await first<{ mailbox_id: number; kind: string; options: string; name: string }>(c.env.DB, 'SELECT mailbox_id, kind, options, name FROM custom_fields WHERE id = ?', fieldId);
  if (!f || f.mailbox_id !== t.mailboxId) throw notFound('Field not found.');
  const { value } = await body(c, fieldValueSchema);
  if (value && f.kind === 'select' && !parseJson<string[]>(f.options, []).includes(value)) throw badRequest('Pick one of the choices.');
  await c.env.DB.batch([
    value
      ? c.env.DB
          .prepare('INSERT INTO thread_fields (thread_id, field_id, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (thread_id, field_id) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
          .bind(t.threadId, fieldId, value, user.id, Date.now())
      : c.env.DB.prepare('DELETE FROM thread_fields WHERE thread_id = ? AND field_id = ?').bind(t.threadId, fieldId),
    bumpState(c.env.DB, t.mailboxId),
    ...eventStatements(c.env.DB, [{ threadId: t.threadId, userId: user.id, action: 'field', details: `${f.name}: ${value || '(cleared)'}` }]),
  ]);
  return c.json({ ok: true });
});

