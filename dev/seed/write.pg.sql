-- Fixtures for Write Mode: a small ledger loupe may SELECT, INSERT, UPDATE and DELETE, the only table it may insert
-- into or delete from. Safe to run again: it replaces the table.
-- Apply as admin: docker exec -i -e PGPASSWORD=postgres-dev loupe-dev-postgres psql -v ON_ERROR_STOP=1 -1 -U postgres -d assessments < dev/seed/write.pg.sql
DROP TABLE IF EXISTS playground.tx_lab;
CREATE TABLE playground.tx_lab (
  id      int PRIMARY KEY,
  owner   text NOT NULL,
  balance numeric(12, 2) NOT NULL CHECK (balance >= 0),
  status  text NOT NULL DEFAULT 'active'
);
COMMENT ON TABLE playground.tx_lab IS 'Write Mode playground: balances to move between accounts. balance >= 0 makes an overdraft fail mid-transaction.';
INSERT INTO playground.tx_lab VALUES (1, 'Noura', 500.00, 'active'), (2, 'Omar', 250.00, 'active'), (3, 'Lina', 90.00, 'frozen');
GRANT SELECT, INSERT, UPDATE, DELETE ON playground.tx_lab TO loupe;
-- Checked only at COMMIT: two accounts may share an owner mid-transaction, and the commit itself then fails.
ALTER TABLE playground.tx_lab ADD CONSTRAINT tx_lab_owner_unique UNIQUE (owner) DEFERRABLE INITIALLY DEFERRED;
