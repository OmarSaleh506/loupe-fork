-- Hand-written part of the MySQL seed. build.ts splices the generated INSERTs in at the
-- "@@" marker and writes mysql.sql; edit this file, not mysql.sql.
-- Runs once, on an empty data directory, as root.

SET NAMES utf8mb4;

CREATE USER 'loupe'@'%' IDENTIFIED BY 'loupe-dev';

CREATE DATABASE storefront CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE storefront;

CREATE TABLE customers (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid             CHAR(36) NOT NULL,
  email            VARCHAR(190) NOT NULL,
  name             VARCHAR(120) NOT NULL,
  country          CHAR(2) NOT NULL,
  marketing_opt_in TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Consent to marketing messages.',
  preferences      JSON NOT NULL,
  external_ref     BIGINT UNSIGNED NULL COMMENT 'Id in the loyalty system. Values exceed 2^53.',
  created_at       DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_email (email),
  UNIQUE KEY uq_uuid (uuid)
) ENGINE=InnoDB COMMENT='People who have ordered or registered.';

CREATE TABLE products (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  sku         VARCHAR(24) NOT NULL,
  title       VARCHAR(160) NOT NULL,
  brand       VARCHAR(64) NOT NULL,
  price       DECIMAL(10,2) NOT NULL,
  stock       INT NOT NULL DEFAULT 0,
  status      ENUM('active', 'draft', 'discontinued') NOT NULL DEFAULT 'draft',
  attributes  JSON NOT NULL,
  markets     SET('SA', 'AE', 'KW', 'BH', 'QA') NOT NULL COMMENT 'Countries the product ships to.',
  is_featured BIT(1) NOT NULL DEFAULT b'0' COMMENT 'Shown on the home page.',
  in_stock    TINYINT(1) GENERATED ALWAYS AS (stock > 0) VIRTUAL COMMENT 'Derived from stock.',
  material    VARCHAR(64) GENERATED ALWAYS AS (attributes ->> '$.material') STORED COMMENT 'Copied out of attributes so it can be indexed.',
  updated_at  DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sku (sku),
  KEY idx_material (material),
  KEY idx_tags ((CAST(attributes -> '$.tags' AS CHAR(32) ARRAY))),
  CONSTRAINT chk_price CHECK (price >= 0)
) ENGINE=InnoDB COMMENT='Catalogue. attributes is free-form JSON; idx_tags is a multi-valued index over attributes.tags.';

CREATE TABLE orders (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  customer_id BIGINT UNSIGNED NOT NULL,
  number      VARCHAR(16) NOT NULL,
  status      ENUM('pending', 'paid', 'shipped', 'delivered', 'cancelled', 'returned') NOT NULL DEFAULT 'pending',
  subtotal    DECIMAL(10,2) NOT NULL,
  tax         DECIMAL(10,2) NOT NULL,
  total       DECIMAL(10,2) NOT NULL,
  currency    CHAR(3) NOT NULL,
  shipping    JSON NOT NULL COMMENT 'Carrier, address and tracking checkpoints.',
  meta        JSON NULL,
  carrier     VARCHAR(12) GENERATED ALWAYS AS (shipping ->> '$.carrier') STORED COMMENT 'Copied out of shipping.',
  placed_at   DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_number (number),
  KEY idx_customer_placed (customer_id, placed_at),
  KEY idx_carrier (carrier),
  CONSTRAINT fk_orders_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE RESTRICT
) ENGINE=InnoDB COMMENT='Customer orders.';

CREATE TABLE order_items (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id   BIGINT UNSIGNED NOT NULL,
  product_id INT UNSIGNED NOT NULL,
  quantity   SMALLINT UNSIGNED NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL,
  options    JSON NULL,
  line_total DECIMAL(12,2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
  PRIMARY KEY (id),
  KEY idx_order (order_id),
  KEY idx_product (product_id),
  CONSTRAINT fk_items_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_items_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT chk_quantity CHECK (quantity > 0)
) ENGINE=InnoDB COMMENT='Lines of an order. line_total is computed.';

-- @@storefront-data

UPDATE customers SET external_ref = 18446744073709551615 WHERE id = 10401;
UPDATE products SET title = 'قميص ميرينو للسفر' WHERE id = 7001;

-- The large table: 320,000 rows built server-side with a recursive CTE.
CREATE TABLE page_views (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  viewed_at   DATETIME(6) NOT NULL,
  customer_id BIGINT UNSIGNED NULL,
  session_key CHAR(32) NOT NULL,
  path        VARCHAR(190) NOT NULL,
  device      ENUM('desktop', 'mobile', 'tablet') NOT NULL,
  duration_ms INT UNSIGNED NOT NULL,
  context     JSON NOT NULL,
  PRIMARY KEY (id),
  KEY idx_viewed_at (viewed_at),
  KEY idx_customer_viewed (customer_id, viewed_at),
  KEY idx_path (path),
  CONSTRAINT fk_views_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE SET NULL
) ENGINE=InnoDB COMMENT='Storefront page views, 320,000 rows. For pagination, sorting and timeout testing.';

SET SESSION cte_max_recursion_depth = 400000;
INSERT INTO page_views (viewed_at, customer_id, session_key, path, device, duration_ms, context)
WITH RECURSIVE seq (n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM seq WHERE n < 320000
)
SELECT DATE_SUB('2026-10-28 14:42:00.000000', INTERVAL n * 9 SECOND) + INTERVAL (n * 7919) % 1000000 MICROSECOND,
       IF(n % 7 = 0, NULL, 10401 + n % 64),
       MD5(CONCAT('session-', n DIV 5)),
       CONCAT(ELT(1 + n % 6, '/', '/products', '/products/', '/cart', '/checkout', '/account/orders'), IF(n % 6 = 2, 7001 + n % 36, '')),
       ELT(1 + n % 3, 'mobile', 'desktop', 'tablet'),
       50 + (n * 104729) % 90000,
       JSON_OBJECT(
         'request_id', MD5(n),
         'referrer', IF(n % 4 = 0, NULL, ELT(1 + n % 4, 'direct', 'instagram', 'google', 'newsletter')),
         'scroll', JSON_OBJECT('max_pct', n % 101, 'events', n % 13),
         'experiments', JSON_ARRAY('hero-2026', CONCAT('cta-', n % 3))
       )
FROM seq;

-- @@playground

ANALYZE TABLE customers, products, orders, order_items, page_views;

GRANT SELECT, SHOW VIEW ON storefront.* TO 'loupe'@'%';
