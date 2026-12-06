-- Expo push tokens for the companion iPhone app (openinbox-app). One row per device; a user can
-- have several. Deleted when Expo reports the device as no longer registered.
CREATE TABLE push_tokens (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  platform TEXT NOT NULL DEFAULT 'ios',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX push_tokens_user ON push_tokens (user_id);
