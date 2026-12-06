-- =====================================================================================
-- Synthetic fixture: a hand-written MySQL 8.0 migration script for an invented online bookshop (database `bookshop`).
-- It replaces the flat customer discount with loyalty tiers, moves book tags out of a JSON column into a table,
-- gives gift cards a currency, and adds the order_lines foreign keys, recording each step in EF Core's
-- __EFMigrationsHistory as `dotnet ef` would.
--
-- What it exercises in Loupe's Run Script: read-only pre- and post-checks, four START TRANSACTION … COMMIT blocks
-- that MySQL commits implicitly at their first ALTER TABLE, a JSON_TABLE conversion, SELECT ROW_COUNT() checks, and
-- foreign keys added to a table that may hold orphan rows.
--
-- MySQL NOTE: DDL auto-commits, so START TRANSACTION/COMMIT below does NOT make a block atomic. If a block fails
-- midway, do not re-run it blindly: use the POST-CHECK to see which columns exist, then run the rest.
-- =====================================================================================
USE `bookshop`;

-- ===================================== PRE-CHECK (run first; read-only) =====================================
-- P1. Last applied migration. EXPECT: 20261015080000_AddGiftCards
SELECT
  MigrationId
FROM
  `__EFMigrationsHistory`
ORDER BY
  MigrationId DESC
LIMIT
  1;

-- P2. None of the four new migrations is recorded. EXPECT: 0 rows
SELECT
  MigrationId
FROM
  `__EFMigrationsHistory`
WHERE
  MigrationId IN (
    '20261101090000_AddLoyaltyTiers',
    '20261102090000_AddBookTags',
    '20261103090000_AddGiftCardCurrency',
    '20261104090000_AddOrderLineForeignKeys'
  );

-- P3. The new columns are absent. EXPECT: 0 rows
SELECT
  TABLE_NAME,
  COLUMN_NAME
FROM
  information_schema.COLUMNS
WHERE
  TABLE_SCHEMA = DATABASE()
  AND (
    (TABLE_NAME = 'customers' AND COLUMN_NAME IN ('loyalty_tier', 'tier_since'))
    OR (TABLE_NAME = 'books' AND COLUMN_NAME = 'tag_count')
    OR (TABLE_NAME = 'gift_cards' AND COLUMN_NAME = 'currency')
  );

-- P4. Order lines whose order or book is missing would make block 4 fail. EXPECT: 0 and 0
SELECT
  COUNT(*) AS orphan_orders
FROM
  `order_lines` l
WHERE
  NOT EXISTS (SELECT 1 FROM `orders` o WHERE o.`id` = l.`order_id`);

SELECT
  COUNT(*) AS orphan_books
FROM
  `order_lines` l
WHERE
  NOT EXISTS (SELECT 1 FROM `books` b WHERE b.`id` = l.`book_id`);

-- P5. Baseline for the tier conversion (compare in POST-CHECK Q3).
SELECT
  `discount_pct`,
  COUNT(*)
FROM
  `customers`
GROUP BY
  `discount_pct`
ORDER BY
  `discount_pct`;

-- ===================================== SCHEMA + DATA, in order =====================================
-- [NEW] 20261101090000_AddLoyaltyTiers
--   Tier 2 for a discount of 10% or more, tier 1 for any other discount, 0 otherwise; the founding member gets tier 3.
START TRANSACTION;

ALTER TABLE `customers`
ADD `loyalty_tier` int NOT NULL DEFAULT 0;

ALTER TABLE `customers`
ADD `tier_since` datetime(6) NULL;

UPDATE `customers`
SET
  `loyalty_tier` = CASE
    WHEN `discount_pct` >= 10 THEN 2
    ELSE 1
  END,
  `tier_since` = '2026-11-01 00:00:00'
WHERE
  `discount_pct` > 0;

SELECT
  ROW_COUNT();

UPDATE `customers`
SET
  `loyalty_tier` = 3
WHERE
  `email` = 'founder@bookshop.test';

SELECT
  ROW_COUNT();

INSERT INTO
  `__EFMigrationsHistory` (`MigrationId`, `ProductVersion`)
VALUES
  ('20261101090000_AddLoyaltyTiers', '9.0.8');

COMMIT;

-- [NEW] 20261102090000_AddBookTags
--   One row per tag, lower-cased, from the JSON array in books.tags; books.tag_count keeps the count for listings.
START TRANSACTION;

ALTER TABLE `books`
ADD `tag_count` int NOT NULL DEFAULT 0;

CREATE TABLE `book_tags` (
  `book_id` int NOT NULL,
  `tag` varchar(50) NOT NULL,
  PRIMARY KEY (`book_id`, `tag`)
);

INSERT INTO
  `book_tags` (`book_id`, `tag`)
SELECT
  b.`id`,
  LOWER(j.`tag`)
FROM
  `books` b,
  JSON_TABLE(b.`tags`, '$[*]' COLUMNS (`tag` varchar(50) PATH '$')) j
WHERE
  b.`tags` IS NOT NULL;

SELECT
  ROW_COUNT();

UPDATE `books` b
SET
  b.`tag_count` = (
    SELECT
      COUNT(*)
    FROM
      `book_tags` t
    WHERE
      t.`book_id` = b.`id`
  )
WHERE
  b.`tags` IS NOT NULL;

SELECT
  ROW_COUNT();

INSERT INTO
  `__EFMigrationsHistory` (`MigrationId`, `ProductVersion`)
VALUES
  ('20261102090000_AddBookTags', '9.0.8');

COMMIT;

-- [NEW] 20261103090000_AddGiftCardCurrency
--   The currency a card was sold in, from its metadata; cards without one keep the default. The second UPDATE fixes a
--   card that may not exist in every copy of the database (ROW_COUNT 0 is fine).
START TRANSACTION;

ALTER TABLE `gift_cards`
ADD `currency` char(3) NOT NULL DEFAULT 'USD';

UPDATE `gift_cards`
SET
  `currency` = JSON_UNQUOTE(JSON_EXTRACT(`meta`, '$.currency'))
WHERE
  JSON_EXTRACT(`meta`, '$.currency') IS NOT NULL;

SELECT
  ROW_COUNT();

UPDATE `gift_cards`
SET
  `currency` = 'EUR'
WHERE
  `id` = 'gc-legacy-001';

SELECT
  ROW_COUNT();

INSERT INTO
  `__EFMigrationsHistory` (`MigrationId`, `ProductVersion`)
VALUES
  ('20261103090000_AddGiftCardCurrency', '9.0.8');

COMMIT;

-- [NEW] 20261104090000_AddOrderLineForeignKeys
START TRANSACTION;

ALTER TABLE `order_lines`
ADD CONSTRAINT `FK_order_lines_orders_order_id` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE RESTRICT;

ALTER TABLE `order_lines`
ADD CONSTRAINT `FK_order_lines_books_book_id` FOREIGN KEY (`book_id`) REFERENCES `books` (`id`) ON DELETE RESTRICT;

INSERT INTO
  `__EFMigrationsHistory` (`MigrationId`, `ProductVersion`)
VALUES
  ('20261104090000_AddOrderLineForeignKeys', '9.0.8');

COMMIT;

-- ===================================== POST-CHECK (run last; read-only) =====================================
-- Q1. History now ends with the four new rows. EXPECT: 4 rows
SELECT
  MigrationId
FROM
  `__EFMigrationsHistory`
WHERE
  MigrationId >= '20261101'
ORDER BY
  MigrationId;

-- Q2. Four new columns. EXPECT: 4 rows
SELECT
  TABLE_NAME,
  COLUMN_NAME,
  COLUMN_TYPE
FROM
  information_schema.COLUMNS
WHERE
  TABLE_SCHEMA = DATABASE()
  AND COLUMN_NAME IN ('loyalty_tier', 'tier_since', 'tag_count', 'currency');

-- Q3. Tier conversion. EXPECT: one row per tier; tier 0 = customers without a discount (minus the founder).
SELECT
  `loyalty_tier`,
  COUNT(*)
FROM
  `customers`
GROUP BY
  `loyalty_tier`
ORDER BY
  `loyalty_tier`;

-- Q4. Every tagged book counts its tags. EXPECT: 0
SELECT
  COUNT(*)
FROM
  `books`
WHERE
  `tags` IS NOT NULL
  AND `tag_count` <> JSON_LENGTH(`tags`);

-- Q5. Tags are lower case. EXPECT: 0
SELECT
  COUNT(*)
FROM
  `book_tags`
WHERE
  BINARY `tag` <> LOWER(`tag`);

-- Q6. Every gift card has a known currency. EXPECT: 0
SELECT
  COUNT(*)
FROM
  `gift_cards`
WHERE
  `currency` NOT IN ('USD', 'EUR', 'GBP');

-- Q7. Two foreign keys on order_lines. EXPECT: 2 rows
SELECT
  CONSTRAINT_NAME
FROM
  information_schema.REFERENTIAL_CONSTRAINTS
WHERE
  CONSTRAINT_SCHEMA = DATABASE()
  AND TABLE_NAME = 'order_lines';
