-- Team features (WinguMail ideas, batch 3): read state per person on shared inboxes, who is looking at
-- or replying to a conversation, and a history of what happened to each conversation.

CREATE TABLE message_reads (
  message_id INTEGER NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  read_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX message_reads_user ON message_reads (user_id);

-- On shared inboxes, mail that is already read counts as read for every member, so nobody starts
-- with a wall of "new" mail.
INSERT OR IGNORE INTO message_reads (message_id, user_id, read_at)
  SELECT m.id, mm.user_id, m.created_at FROM messages m
    JOIN mailboxes b ON b.id = m.mailbox_id AND b.kind = 'shared'
    JOIN mailbox_members mm ON mm.mailbox_id = m.mailbox_id
  WHERE m.is_read = 1 AND m.direction = 'in';

CREATE TABLE presence (
  thread_id INTEGER NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('viewing', 'replying')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, user_id)
);

CREATE TABLE thread_events (
  id INTEGER PRIMARY KEY,
  thread_id INTEGER NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
  message_id INTEGER REFERENCES messages (id) ON DELETE SET NULL,
  user_id INTEGER REFERENCES users (id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX thread_events_thread ON thread_events (thread_id, created_at);
