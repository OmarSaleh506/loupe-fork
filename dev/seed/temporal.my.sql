-- Fixtures for editing dates and times: every temporal type, nullable and NOT NULL, with fractional precision and
-- range limits. loupe may UPDATE this table. Safe to run again: it replaces the table.
-- Apply as admin: docker exec -i loupe-dev-mysql mysql -uroot -proot-dev storefront < dev/seed/temporal.my.sql
-- The server's time zone is UTC. TIMESTAMP values are written and read in the session's zone, with no offset in the text.
SET NAMES utf8mb4;
DROP TABLE IF EXISTS temporal_lab;
CREATE TABLE temporal_lab (
  id     INT NOT NULL,
  label  VARCHAR(80) NOT NULL,
  d      DATE NULL,
  d_req  DATE NOT NULL,
  t      TIME(6) NULL,
  t3     TIME(3) NULL,
  t_req  TIME NOT NULL,
  dt     DATETIME(6) NULL,
  dt3    DATETIME(3) NULL,
  dt0    DATETIME NULL,
  dt_req DATETIME(6) NOT NULL,
  ts     TIMESTAMP(6) NULL,
  ts3    TIMESTAMP(3) NULL,
  ts_req TIMESTAMP NOT NULL,
  y      YEAR NULL,
  y_req  YEAR NOT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB COMMENT='Editing playground: every date and time type, nullable (d, t, ...) and NOT NULL (*_req), with precision and range limits. loupe can UPDATE it.';

INSERT INTO temporal_lab VALUES
  (1, 'typical, with microseconds',
   '2026-10-28', '2026-10-28',
   '14:42:03.482117', '14:42:03.482', '14:42:03',
   '2026-10-28 14:42:03.482117', '2026-10-28 14:42:03.482', '2026-10-28 14:42:03', '2026-10-28 14:42:03.482117',
   '2026-10-28 14:42:03.482117', '2026-10-28 14:42:03.482', '2026-10-28 14:42:03',
   2026, 2026),
  (2, 'whole seconds, midnight',
   '2026-01-01', '2026-01-01',
   '00:00:00', '00:00:00', '00:00:00',
   '2026-01-01 00:00:00', '2026-01-01 00:00:00', '2026-01-01 00:00:00', '2026-01-01 00:00:00',
   '2026-01-01 00:00:00', '2026-01-01 00:00:00', '2026-01-01 00:00:01',
   2026, 2026),
  (3, 'every nullable column is NULL',
   NULL, '2026-06-15',
   NULL, NULL, '09:00:00',
   NULL, NULL, NULL, '2026-06-15 09:00:00',
   NULL, NULL, '2026-06-15 09:00:00',
   NULL, 2026),
  (4, 'upper limits',
   '9999-12-31', '9999-12-31',
   '838:59:59.000000', '838:59:59.000', '838:59:59',
   '9999-12-31 23:59:59.999999', '9999-12-31 23:59:59.999', '9999-12-31 23:59:59', '9999-12-31 23:59:59.999999',
   '2038-01-19 03:14:07.999999', '2038-01-19 03:14:07.999', '2038-01-19 03:14:07',
   2155, 2155),
  (5, 'lower limits, negative time',
   '1000-01-01', '0001-01-01',
   '-838:59:59.000000', '-838:59:59.000', '-838:59:59',
   '1000-01-01 00:00:00.000000', '1000-01-01 00:00:00.000', '1000-01-01 00:00:00', '0001-01-01 00:00:00.000000',
   '1970-01-01 00:00:01.000000', '1970-01-01 00:00:01.000', '1970-01-01 00:00:01',
   1901, 1901),
  (6, 'year 0000',
   '2026-02-28', '2026-02-28',
   '-00:00:01.500000', '-00:00:01.500', '00:00:00',
   '2026-02-28 00:00:00.000001', '2026-02-28 00:00:00.001', '2026-02-28 00:00:00', '2026-02-28 00:00:00.000001',
   '2026-02-28 00:00:00.000001', '2026-02-28 00:00:00.001', '2026-02-28 00:00:01',
   0, 0),
  (7, 'fractions, leap day',
   '2028-02-29', '2028-02-29',
   '12:34:56.789012', '12:34:56.789', '23:59:59',
   '2028-02-29 23:59:59.999999', '2028-02-29 23:59:59.999', '2028-02-29 23:59:59', '2028-02-29 12:34:56.789012',
   '2028-02-29 12:34:56.789012', '2028-02-29 12:34:56.789', '2028-02-29 12:34:56',
   1999, 2000);

GRANT UPDATE ON storefront.temporal_lab TO 'loupe'@'%';
