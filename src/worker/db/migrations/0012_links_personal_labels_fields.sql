-- Linked conversations, personal labels and custom fields (WinguMail ideas, batch 2).

-- Two conversations tied together as one case. Stored once per pair, smaller id first.
CREATE TABLE thread_links (
  thread_a INTEGER NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
  thread_b INTEGER NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (thread_a, thread_b),
  CHECK (thread_a < thread_b)
);
CREATE INDEX thread_links_b ON thread_links (thread_b);

-- A label with a user_id is personal: only that person sees and uses it. NULL = shared with the inbox.
ALTER TABLE labels ADD COLUMN user_id INTEGER REFERENCES users (id) ON DELETE CASCADE;

-- Custom fields per inbox (e.g. Status, Reference number) and their values on conversations.
CREATE TABLE custom_fields (
  id INTEGER PRIMARY KEY,
  mailbox_id INTEGER NOT NULL REFERENCES mailboxes (id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'select')),
  options TEXT NOT NULL DEFAULT '[]',
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (mailbox_id, name)
);
CREATE TABLE thread_fields (
  thread_id INTEGER NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
  field_id INTEGER NOT NULL REFERENCES custom_fields (id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  updated_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, field_id)
);
CREATE INDEX thread_fields_field ON thread_fields (field_id, value);
