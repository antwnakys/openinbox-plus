// Team features for shared inboxes: read state per person, the history of each conversation, and
// who is looking at or replying to it.
import { all, placeholders } from '../db/db';
import { newId } from '../lib/ids';

// Which of these mailboxes are shared (several people). Personal inboxes keep the single read flag.
export async function sharedMailboxes(db: D1Database, mailboxIds: number[]): Promise<Set<number>> {
  const ids = [...new Set(mailboxIds)];
  if (!ids.length) return new Set();
  const rows = await all<{ id: number }>(db, `SELECT id FROM mailboxes WHERE kind = 'shared' AND id IN (${placeholders(ids.length)})`, ...ids);
  return new Set(rows.map((r) => r.id));
}

// Unread incoming messages per conversation for one person (only conversations given here).
export async function unreadFor(db: D1Database, threadIds: number[], userId: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!threadIds.length) return out;
  const rows = await all<{ thread_id: number; n: number }>(
    db,
    `SELECT m.thread_id, COUNT(*) AS n FROM messages m
      WHERE m.thread_id IN (${placeholders(threadIds.length)}) AND m.direction = 'in'
        AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = ?)
      GROUP BY m.thread_id`,
    ...threadIds,
    userId,
  );
  for (const r of rows) out.set(r.thread_id, r.n);
  return out;
}

// The read flags of one person for these messages.
export async function readBy(db: D1Database, messageIds: number[], userId: number): Promise<Set<number>> {
  if (!messageIds.length) return new Set();
  const rows = await all<{ message_id: number }>(db, `SELECT message_id FROM message_reads WHERE user_id = ? AND message_id IN (${placeholders(messageIds.length)})`, userId, ...messageIds);
  return new Set(rows.map((r) => r.message_id));
}

// Marks conversations read (every incoming message) or unread (the latest incoming one) for one person.
export function markFor(db: D1Database, threadIds: number[], userId: number, read: boolean, now = Date.now()): D1PreparedStatement[] {
  if (!threadIds.length) return [];
  return read
    ? [
        db
          .prepare(`INSERT OR IGNORE INTO message_reads (message_id, user_id, read_at) SELECT id, ?, ? FROM messages WHERE thread_id IN (${placeholders(threadIds.length)}) AND direction = 'in'`)
          .bind(userId, now, ...threadIds),
      ]
    : threadIds.map((t) =>
        db
          .prepare("DELETE FROM message_reads WHERE user_id = ? AND message_id = (SELECT id FROM messages WHERE thread_id = ? AND direction = 'in' ORDER BY created_at DESC, id DESC LIMIT 1)")
          .bind(userId, t),
      );
}

export interface ThreadEvent {
  threadId: number;
  userId: number | null;
  action: string;
  details?: string;
  messageId?: number | null;
}

export function eventStatements(db: D1Database, events: ThreadEvent[], now = Date.now()): D1PreparedStatement[] {
  return events.map((e) =>
    db
      .prepare('INSERT INTO thread_events (id, thread_id, message_id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(newId(), e.threadId, e.messageId ?? null, e.userId, e.action, (e.details ?? '').slice(0, 200), now),
  );
}

export async function logEvents(db: D1Database, events: ThreadEvent[]): Promise<void> {
  const stmts = eventStatements(db, events);
  if (stmts.length) await db.batch(stmts);
}

// "Opened" once per person per conversation per 30 minutes, so the history stays readable.
export async function logOpened(db: D1Database, threadIds: number[], userId: number, now = Date.now()): Promise<void> {
  if (!threadIds.length) return;
  const recent = await all<{ thread_id: number }>(
    db,
    `SELECT DISTINCT thread_id FROM thread_events WHERE action = 'opened' AND user_id = ? AND created_at > ? AND thread_id IN (${placeholders(threadIds.length)})`,
    userId,
    now - 30 * 60_000,
    ...threadIds,
  );
  const skip = new Set(recent.map((r) => r.thread_id));
  await logEvents(
    db,
    threadIds.filter((t) => !skip.has(t)).map((t) => ({ threadId: t, userId, action: 'opened' })),
  );
}

export const PRESENCE_TTL_MS = 45_000;

// When an inbox becomes shared, or someone joins a shared inbox, mail that is already read counts as
// read for them (as the 0013 migration did), so nobody starts with a wall of "new" mail. Only for
// the people given: existing members keep their own read state.
export function seedReads(db: D1Database, mailboxId: number, userIds: number[], now = Date.now()): D1PreparedStatement[] {
  if (!userIds.length) return [];
  return [
    db
      .prepare(
        `INSERT OR IGNORE INTO message_reads (message_id, user_id, read_at)
          SELECT m.id, u.value, ? FROM messages m, json_each(?) u
          WHERE m.mailbox_id = ? AND m.direction = 'in' AND m.is_read = 1`,
      )
      .bind(now, JSON.stringify(userIds), mailboxId),
  ];
}
