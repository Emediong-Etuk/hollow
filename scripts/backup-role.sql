-- Read-only role that the nightly job uses to back up Hollow's state database.
-- Run it once, as the user in STATE_DATABASE_URL, because default privileges belong to the user that creates tables.
-- Replace CHANGE_ME with a long random password of your own, and keep it out of the repo.
CREATE ROLE hollow_backup LOGIN PASSWORD 'CHANGE_ME';
ALTER ROLE hollow_backup SET default_transaction_read_only = on;
GRANT USAGE ON SCHEMA public TO hollow_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO hollow_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO hollow_backup;
-- Covers the tables Hollow creates later.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO hollow_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO hollow_backup;
