-- Fixtures for the Activity monitor. Safe to run again: it replaces everything it creates.
-- Apply as admin: docker exec -i loupe-dev-mysql mysql -uroot -proot-dev storefront < dev/seed/activity.my.sql
--   activity_lab     two InnoDB rows that test sessions lock against each other (row locks, metadata locks)
--   loupe_monitor    what a monitoring account usually holds: PROCESS and SELECT on performance_schema
--   loupe_ps         SELECT on performance_schema but no PROCESS: other users' threads must not be claimed as seen
-- The ordinary `loupe` account has neither: Activity falls back to its own sessions and says so.
DROP TABLE IF EXISTS activity_lab;
CREATE TABLE activity_lab (id INT PRIMARY KEY, n INT NOT NULL) ENGINE=InnoDB COMMENT='Activity monitor: rows to contend on.';
INSERT INTO activity_lab VALUES (1, 0), (2, 0);
DROP USER IF EXISTS 'loupe_monitor'@'%', 'loupe_ps'@'%';
CREATE USER 'loupe_monitor'@'%' IDENTIFIED BY 'loupe-dev';
GRANT PROCESS ON *.* TO 'loupe_monitor'@'%';
GRANT SELECT ON performance_schema.* TO 'loupe_monitor'@'%';
GRANT SELECT ON storefront.* TO 'loupe_monitor'@'%';
CREATE USER 'loupe_ps'@'%' IDENTIFIED BY 'loupe-dev';
GRANT SELECT ON performance_schema.* TO 'loupe_ps'@'%';
GRANT SELECT ON storefront.* TO 'loupe_ps'@'%';
GRANT SELECT, UPDATE ON storefront.activity_lab TO 'loupe'@'%';
