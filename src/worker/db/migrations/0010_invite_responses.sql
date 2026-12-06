-- Answers to calendar invites (Accept / Maybe / Decline), so the invite card shows what you said.
-- One row per invite message and user; answering again replaces it.
CREATE TABLE invite_responses (
  message_id INTEGER NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  response TEXT NOT NULL CHECK (response IN ('ACCEPTED', 'TENTATIVE', 'DECLINED')),
  responded_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id)
);
