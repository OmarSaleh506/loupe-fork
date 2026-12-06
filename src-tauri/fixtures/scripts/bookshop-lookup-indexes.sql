-- Synthetic fixture: an invented bookshop's index migration 20261110080000_AddLookupIndexes, as a guarded MySQL script.
-- Each index is created only when no index already leads with its column, so the script is safe to run on a database
-- that has some or all of them already: those blocks run `DO 0`, and the history row is written once.
USE `bookshop`;

SET
  @needed := (
    SELECT
      COUNT(*) = 0
    FROM
      information_schema.statistics
    WHERE
      table_schema = DATABASE()
      AND table_name = 'order_lines'
      AND column_name = 'book_id'
      AND seq_in_index = 1
  );

SET
  @sql := IF(
    @needed,
    'CREATE INDEX `IX_order_lines_book_id_Lookup` ON `order_lines` (`book_id`)',
    'DO 0'
  );

PREPARE stmt
FROM
  @sql;

EXECUTE stmt;

DEALLOCATE PREPARE stmt;

SET
  @needed := (
    SELECT
      COUNT(*) = 0
    FROM
      information_schema.statistics
    WHERE
      table_schema = DATABASE()
      AND table_name = 'reviews'
      AND column_name = 'customer_id'
      AND seq_in_index = 1
  );

SET
  @sql := IF(
    @needed,
    'CREATE INDEX `IX_reviews_customer_id_Lookup` ON `reviews` (`customer_id`)',
    'DO 0'
  );

PREPARE stmt
FROM
  @sql;

EXECUTE stmt;

DEALLOCATE PREPARE stmt;

SET
  @needed := (
    SELECT
      COUNT(*) = 0
    FROM
      information_schema.statistics
    WHERE
      table_schema = DATABASE()
      AND table_name = 'shipments'
      AND column_name = 'order_id'
      AND seq_in_index = 1
  );

SET
  @sql := IF(
    @needed,
    'CREATE INDEX `IX_shipments_order_id_Lookup` ON `shipments` (`order_id`)',
    'DO 0'
  );

PREPARE stmt
FROM
  @sql;

EXECUTE stmt;

DEALLOCATE PREPARE stmt;

INSERT IGNORE INTO
  `__EFMigrationsHistory` (`MigrationId`, `ProductVersion`)
VALUES
  ('20261110080000_AddLookupIndexes', '9.0.8');

-- Verify: expect 1 row
SELECT
  *
FROM
  `__EFMigrationsHistory`
WHERE
  `MigrationId` = '20261110080000_AddLookupIndexes';
