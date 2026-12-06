-- Intercom: internal mail between users of this instance (like WinguSuite's Intercom). It never
-- leaves the server: no sending provider, no DNS, no spam checks. A thread or message with
-- intercom = 1 belongs to the Intercom view instead of the Inbox.
ALTER TABLE threads ADD COLUMN intercom INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN intercom INTEGER NOT NULL DEFAULT 0;
CREATE INDEX threads_intercom ON threads (mailbox_id, intercom, folder, last_message_at DESC);
