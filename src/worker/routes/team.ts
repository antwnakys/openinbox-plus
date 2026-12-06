// A conversation's history (who opened, replied, moved, labeled… it) and who is looking at or
// replying to it right now, for shared inboxes.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppBindings } from '../types';
import { body, intParam } from '../lib/validate';
import { all, first, placeholders, run } from '../db/db';
import { accessibleMailboxes, assertMessage, assertThread } from '../auth/access';
import { currentUser } from '../auth/middleware';
import { logEvents, PRESENCE_TTL_MS } from '../services/team';

export const team = new Hono<AppBindings>();

team.get('/threads/:id/history', async (c) => {
  const user = currentUser(c);
  const t = await assertThread(c.env.DB, user, intParam(c, 'id'));
  const events = await all<{ id: number; user_id: number | null; name: string | null; action: string; details: string; message_id: number | null; created_at: number }>(
    c.env.DB,
    `SELECT e.id, e.user_id, u.name, e.action, e.details, e.message_id, e.created_at FROM thread_events e LEFT JOIN users u ON u.id = e.user_id
      WHERE e.thread_id = ? ORDER BY e.created_at DESC, e.id DESC LIMIT 200`,
    t.threadId,
  );
  // Earlier correspondence with the people who wrote to this conversation, in the inboxes this person can see.
  const ids = (await accessibleMailboxes(c.env.DB, user)).map((a) => a.mailboxId);
  const senders = await all<{ from_addr: string; from_name: string | null }>(
    c.env.DB,
    "SELECT from_addr, MAX(from_name) AS from_name FROM messages WHERE thread_id = ? AND direction = 'in' GROUP BY from_addr LIMIT 5",
    t.threadId,
  );
  const correspondence = [];
  for (const s of senders) {
    const r = await first<{ n: number; last: number | null }>(
      c.env.DB,
      `SELECT COUNT(DISTINCT thread_id) AS n, MAX(sent_at) AS last FROM messages WHERE from_addr = ? COLLATE NOCASE AND thread_id != ? AND mailbox_id IN (${placeholders(ids.length)})`,
      s.from_addr,
      t.threadId,
      ...ids,
    );
    correspondence.push({ address: s.from_addr, name: s.from_name, conversations: r?.n ?? 0, lastAt: r?.last ?? null });
  }
  // Links keep the other conversation's id; show its subject only if this person can open it.
  const linkedIds = [...new Set(events.filter((e) => (e.action === 'linked' || e.action === 'unlinked') && /^\d+$/.test(e.details)).map((e) => Number(e.details)))];
  const visible = linkedIds.length
    ? await all<{ id: number; subject: string }>(
        c.env.DB,
        `SELECT id, subject FROM threads WHERE id IN (${placeholders(linkedIds.length)}) AND mailbox_id IN (${placeholders(ids.length)})`,
        ...linkedIds,
        ...ids,
      )
    : [];
  const detailsOf = (e: { action: string; details: string }) => {
    if (e.action !== 'linked' && e.action !== 'unlinked') return e.details;
    if (!/^\d+$/.test(e.details)) return 'a conversation';
    const t2 = visible.find((v) => v.id === Number(e.details));
    return t2 ? t2.subject || '(no subject)' : "a conversation you can't open";
  };
  // The earlier emails themselves, to and from those people, newest first.
  const addresses = senders.map((s) => s.from_addr.toLowerCase());
  const earlier = addresses.length
    ? await all<{ id: number; thread_id: number; subject: string; sent_at: number; direction: string; from_addr: string; from_name: string | null; mailbox_id: number }>(
        c.env.DB,
        `SELECT id, thread_id, subject, sent_at, direction, from_addr, from_name, mailbox_id FROM messages
          WHERE thread_id != ? AND mailbox_id IN (${placeholders(ids.length)}) AND status NOT IN ('draft', 'scheduled')
            AND (LOWER(from_addr) IN (${placeholders(addresses.length)}) OR (direction = 'out' AND (${addresses.map(() => 'LOWER(to_addrs) LIKE ?').join(' OR ')})))
          ORDER BY sent_at DESC LIMIT 15`,
        t.threadId,
        ...ids,
        ...addresses,
        ...addresses.map((a) => `%"${a.replace(/[%_]/g, '')}"%`),
      )
    : [];
  return c.json({
    events: events.map((e) => ({ id: e.id, userId: e.user_id, name: e.name ?? (e.user_id ? 'Deleted user' : 'OpenInbox'), action: e.action, details: detailsOf(e), messageId: e.message_id, at: e.created_at })),
    correspondence,
    earlier: earlier.map((m) => ({ messageId: m.id, threadId: m.thread_id, subject: m.subject, at: m.sent_at, direction: m.direction, from: m.from_name || m.from_addr, mailboxId: m.mailbox_id })),
  });
});

const presenceSchema = z.object({ kind: z.enum(['viewing', 'replying']) });

team.post('/threads/:id/presence', async (c) => {
  const user = currentUser(c);
  const t = await assertThread(c.env.DB, user, intParam(c, 'id'));
  const { kind } = await body(c, presenceSchema);
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB
      .prepare('INSERT INTO presence (thread_id, user_id, kind, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (thread_id, user_id) DO UPDATE SET kind = excluded.kind, updated_at = excluded.updated_at')
      .bind(t.threadId, user.id, kind, now),
    // Old rows from closed tabs.
    c.env.DB.prepare('DELETE FROM presence WHERE updated_at < ?').bind(now - 3_600_000),
  ]);
  return c.json({ ok: true });
});

team.delete('/threads/:id/presence', async (c) => {
  const user = currentUser(c);
  const t = await assertThread(c.env.DB, user, intParam(c, 'id'));
  await run(c.env.DB, 'DELETE FROM presence WHERE thread_id = ? AND user_id = ?', t.threadId, user.id);
  return c.json({ ok: true });
});

// The other people on this conversation in the last 45 seconds.
team.get('/threads/:id/presence', async (c) => {
  const user = currentUser(c);
  const t = await assertThread(c.env.DB, user, intParam(c, 'id'));
  const rows = await all<{ user_id: number; name: string; kind: string; updated_at: number }>(
    c.env.DB,
    'SELECT p.user_id, u.name, p.kind, p.updated_at FROM presence p JOIN users u ON u.id = p.user_id WHERE p.thread_id = ? AND p.user_id != ? AND p.updated_at > ? ORDER BY p.kind DESC, u.name',
    t.threadId,
    user.id,
    Date.now() - PRESENCE_TTL_MS,
  );
  return c.json(rows.map((r) => ({ userId: r.user_id, name: r.name, kind: r.kind, at: r.updated_at })));
});

// "Printed" in the history and on the message (shared inboxes show who printed it).
team.post('/messages/:id/printed', async (c) => {
  const user = currentUser(c);
  const m = await assertMessage(c.env.DB, user, intParam(c, 'id'));
  await logEvents(c.env.DB, [{ threadId: m.threadId, userId: user.id, action: 'printed', messageId: m.messageId }]);
  return c.json({ ok: true });
});
