-- Custom folders (public, or private with labels.user_id). A folder is a label that moves: putting a
-- conversation in a folder takes it out of the Inbox and out of any other folder.
ALTER TABLE labels ADD COLUMN kind TEXT NOT NULL DEFAULT 'label' CHECK (kind IN ('label', 'folder'));
