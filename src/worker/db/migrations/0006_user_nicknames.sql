-- Nicknames (like WinguSuite): a short, unique name per user, e.g. "asigalas". People type it in
-- the Intercom "To" field instead of an address, and it works as a login name next to the email.
-- Stored lower-case; NULL until an admin sets one.
ALTER TABLE users ADD COLUMN nickname TEXT;
CREATE UNIQUE INDEX users_nickname ON users (nickname) WHERE nickname IS NOT NULL;
