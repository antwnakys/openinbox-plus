// Team reports for the admin dashboard: mail volume, response times and backlog per inbox and per
// person, over the last N days. A "response" is the first message sent in a conversation after the
// first incoming message of that period; its time is the gap between the two.
import { all } from '../db/db';

export interface InboxReport {
  mailboxId: number;
  address: string;
  kind: string;
  received: number;
  sent: number;
  conversations: number; // conversations with incoming mail in the period
  answered: number;
  medianResponseMs: number | null;
  averageResponseMs: number | null;
  unansweredNow: number; // in the inbox, last message incoming, older than a day
  unreadNow: number; // inbox conversations with unread mail (anyone's, for shared inboxes)
}

export interface PersonReport {
  userId: number;
  name: string;
  email: string;
  sent: number;
  replies: number; // first responses (see above) they sent
  medianResponseMs: number | null;
}

const OUT_SENT = "('sending', 'sent', 'delivered')";

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

export async function teamReport(db: D1Database, days: number, now = Date.now()): Promise<{ days: number; since: number; inboxes: InboxReport[]; people: PersonReport[] }> {
  const since = now - days * 86_400_000;
  const [boxes, received, sent, firsts, unanswered, unread, users, sentBy] = await Promise.all([
    all<{ id: number; address: string; kind: string }>(db, 'SELECT id, address, kind FROM mailboxes ORDER BY address'),
    all<{ mailbox_id: number; n: number }>(db, "SELECT mailbox_id, COUNT(*) AS n FROM messages WHERE direction = 'in' AND sent_at >= ? GROUP BY mailbox_id", since),
    all<{ mailbox_id: number; n: number }>(db, `SELECT mailbox_id, COUNT(*) AS n FROM messages WHERE direction = 'out' AND status IN ${OUT_SENT} AND sent_at >= ? AND intercom = 0 GROUP BY mailbox_id`, since),
    // Per conversation: the first incoming message of the period, and the first message sent after it.
    all<{ thread_id: number; mailbox_id: number; first_in: number; reply_at: number | null; reply_by: number | null }>(
      db,
      `SELECT f.thread_id, f.mailbox_id, f.first_in,
          (SELECT o.sent_at FROM messages o WHERE o.thread_id = f.thread_id AND o.direction = 'out' AND o.status IN ${OUT_SENT} AND o.sent_at > f.first_in ORDER BY o.sent_at LIMIT 1) AS reply_at,
          (SELECT o.sent_by FROM messages o WHERE o.thread_id = f.thread_id AND o.direction = 'out' AND o.status IN ${OUT_SENT} AND o.sent_at > f.first_in ORDER BY o.sent_at LIMIT 1) AS reply_by
        FROM (SELECT thread_id, mailbox_id, MIN(sent_at) AS first_in FROM messages WHERE direction = 'in' AND sent_at >= ? AND intercom = 0 GROUP BY thread_id) f`,
      since,
    ),
    all<{ mailbox_id: number; n: number }>(
      db,
      `SELECT t.mailbox_id, COUNT(*) AS n FROM threads t
        WHERE t.folder = 'inbox' AND t.message_count > 0 AND t.intercom = 0 AND t.last_message_at < ?
          AND (SELECT m.direction FROM messages m WHERE m.thread_id = t.id AND m.status NOT IN ('draft', 'scheduled') ORDER BY m.sent_at DESC LIMIT 1) = 'in'
        GROUP BY t.mailbox_id`,
      now - 86_400_000,
    ),
    all<{ mailbox_id: number; n: number }>(db, "SELECT mailbox_id, COUNT(*) AS n FROM threads WHERE folder = 'inbox' AND unread_count > 0 GROUP BY mailbox_id"),
    all<{ id: number; name: string; email: string }>(db, "SELECT id, name, email FROM users WHERE status = 'active' ORDER BY name"),
    all<{ sent_by: number; n: number }>(db, `SELECT sent_by, COUNT(*) AS n FROM messages WHERE direction = 'out' AND status IN ${OUT_SENT} AND sent_at >= ? AND sent_by IS NOT NULL AND intercom = 0 GROUP BY sent_by`, since),
  ]);
  const count = (rows: { mailbox_id: number; n: number }[], id: number) => rows.find((r) => r.mailbox_id === id)?.n ?? 0;
  const inboxes = boxes.map((b) => {
    const mine = firsts.filter((f) => f.mailbox_id === b.id);
    const times = mine.filter((f) => f.reply_at !== null).map((f) => f.reply_at! - f.first_in);
    return {
      mailboxId: b.id,
      address: b.address,
      kind: b.kind,
      received: count(received, b.id),
      sent: count(sent, b.id),
      conversations: mine.length,
      answered: times.length,
      medianResponseMs: median(times),
      averageResponseMs: times.length ? Math.round(times.reduce((a, x) => a + x, 0) / times.length) : null,
      unansweredNow: count(unanswered, b.id),
      unreadNow: count(unread, b.id),
    };
  });
  const people = users.map((u) => {
    const times = firsts.filter((f) => f.reply_by === u.id && f.reply_at !== null).map((f) => f.reply_at! - f.first_in);
    return { userId: u.id, name: u.name, email: u.email, sent: sentBy.find((s) => s.sent_by === u.id)?.n ?? 0, replies: times.length, medianResponseMs: median(times) };
  });
  return { days, since, inboxes, people };
}
