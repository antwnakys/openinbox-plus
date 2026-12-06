-- Batch 8: "waiting too long" alerts per inbox, folders inside folders.
ALTER TABLE mailboxes ADD COLUMN alert_after_hours INTEGER;
ALTER TABLE labels ADD COLUMN parent_id INTEGER REFERENCES labels (id) ON DELETE SET NULL;
-- One alert per waiting message, so a conversation isn't announced again every 15 minutes.
CREATE TABLE wait_alerts (
  thread_id INTEGER NOT NULL REFERENCES threads (id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, message_id)
);
