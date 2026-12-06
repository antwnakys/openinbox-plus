-- Push notifications were removed (he declined them in the iPhone app), so the token table from
-- 0004_push_tokens.sql goes too. 0004 stays so the migration history is unchanged.
DROP INDEX IF EXISTS push_tokens_user;
DROP TABLE IF EXISTS push_tokens;
