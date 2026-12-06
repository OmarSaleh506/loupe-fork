-- Fixtures for the Activity monitor. Safe to run again: it replaces everything it creates.
-- Apply as admin: docker exec -i -e PGPASSWORD=postgres-dev loupe-dev-postgres psql -v ON_ERROR_STOP=1 -U postgres -d assessments < dev/seed/activity.pg.sql
--   playground.activity_lab   two rows that test sessions lock against each other
--   loupe_monitor             member of pg_monitor: every session's details, as a monitoring account sees them
-- The ordinary `loupe` account is not: Activity lists every session but other users' details stay hidden, and says so.
DROP TABLE IF EXISTS playground.activity_lab;
CREATE TABLE playground.activity_lab (id int PRIMARY KEY, n int NOT NULL);
COMMENT ON TABLE playground.activity_lab IS 'Activity monitor: rows to contend on.';
INSERT INTO playground.activity_lab VALUES (1, 0), (2, 0);
GRANT SELECT, UPDATE ON playground.activity_lab TO loupe;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'loupe_monitor') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA playground FROM loupe_monitor;
    REVOKE ALL ON SCHEMA playground FROM loupe_monitor;
    REVOKE ALL ON DATABASE assessments FROM loupe_monitor;
    DROP ROLE loupe_monitor;
  END IF;
END $$;
CREATE ROLE loupe_monitor LOGIN PASSWORD 'loupe-dev' IN ROLE pg_monitor;
GRANT CONNECT ON DATABASE assessments TO loupe_monitor;
GRANT USAGE ON SCHEMA playground TO loupe_monitor;
GRANT SELECT ON playground.activity_lab TO loupe_monitor;
