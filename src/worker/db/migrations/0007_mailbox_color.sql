-- A colour per inbox (one of the label colours), chosen by an admin when creating or editing it.
-- Shown as the inbox's dot in the menu and its tag in "All inboxes" lists. NULL = automatic.
ALTER TABLE mailboxes ADD COLUMN color TEXT;
