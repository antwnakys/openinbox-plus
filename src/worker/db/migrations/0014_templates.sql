-- Reply templates (WinguSuite-style "custom response templates"). Personal (mailbox_id NULL, only the
-- person who made it) or shared with everyone in one inbox (mailbox_id set).
CREATE TABLE templates (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users (id) ON DELETE CASCADE,
  mailbox_id INTEGER REFERENCES mailboxes (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  html TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX templates_user ON templates (user_id);
CREATE INDEX templates_mailbox ON templates (mailbox_id);
