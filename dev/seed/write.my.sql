-- Fixtures for Write Mode. Safe to run again: it replaces everything it creates.
-- Apply as admin: docker exec -i loupe-dev-mysql mysql -uroot -proot-dev storefront < dev/seed/write.my.sql
--   tx_lab       a small ledger loupe may change (InnoDB, TRIGGER privilege so Loupe can see it has no triggers)
--   tx_myisam    MyISAM: no transactions, so Write Mode must refuse to change it (reading it is fine)
--   tx_trig      InnoDB, but a trigger writes to tx_myisam on UPDATE: a Roll Back would not undo that
--   tx_quiet     InnoDB without the TRIGGER privilege for loupe: its triggers are invisible, so Loupe must refuse
--   tx_lab_view  an updatable view over tx_lab: Write Mode refuses writes through views
--   tx_fn        a stored function: Write Mode refuses statements that call one
DROP VIEW IF EXISTS tx_lab_view;
DROP TABLE IF EXISTS tx_lab, tx_myisam, tx_trig, tx_quiet;
DROP FUNCTION IF EXISTS tx_fn;
CREATE TABLE tx_lab (
  id      INT PRIMARY KEY,
  owner   VARCHAR(40) NOT NULL,
  balance DECIMAL(12, 2) NOT NULL CHECK (balance >= 0),
  status  VARCHAR(12) NOT NULL DEFAULT 'active'
) ENGINE=InnoDB COMMENT='Write Mode playground: balances to move between accounts.';
INSERT INTO tx_lab VALUES (1, 'Noura', 500.00, 'active'), (2, 'Omar', 250.00, 'active'), (3, 'Lina', 90.00, 'frozen');
CREATE TABLE tx_myisam (
  id   INT PRIMARY KEY,
  note VARCHAR(40) NOT NULL
) ENGINE=MyISAM COMMENT='No transactions: a Roll Back could not undo a change here.';
INSERT INTO tx_myisam VALUES (1, 'kept forever');
CREATE TABLE tx_trig (id INT PRIMARY KEY, n INT NOT NULL) ENGINE=InnoDB;
INSERT INTO tx_trig VALUES (1, 0);
CREATE TRIGGER tx_trig_audit AFTER UPDATE ON tx_trig FOR EACH ROW INSERT INTO tx_myisam (id, note) VALUES (1000 + NEW.n, 'written by a trigger') ON DUPLICATE KEY UPDATE note = 'written by a trigger';
CREATE TABLE tx_quiet (id INT PRIMARY KEY, n INT NOT NULL) ENGINE=InnoDB;
INSERT INTO tx_quiet VALUES (1, 0);
CREATE VIEW tx_lab_view AS SELECT id, owner, balance FROM tx_lab;
CREATE FUNCTION tx_fn(x INT) RETURNS INT DETERMINISTIC NO SQL RETURN x + 1;
GRANT SELECT, INSERT, UPDATE, DELETE, TRIGGER ON storefront.tx_lab TO 'loupe'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON storefront.tx_myisam TO 'loupe'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, TRIGGER ON storefront.tx_trig TO 'loupe'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON storefront.tx_quiet TO 'loupe'@'%';
GRANT SELECT, UPDATE ON storefront.tx_lab_view TO 'loupe'@'%';
GRANT EXECUTE ON FUNCTION storefront.tx_fn TO 'loupe'@'%';
