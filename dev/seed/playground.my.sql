-- Fixtures for editing and copy/export tests. loupe may UPDATE only the edit_* tables.
-- The rows hold Arabic and CJK text: the client must send UTF-8 whatever its default.
SET NAMES utf8mb4;

-- One column of every editable kind. Several are nullable.
CREATE TABLE edit_lab (
  id           INT NOT NULL AUTO_INCREMENT,
  title        TEXT NOT NULL,
  code         VARCHAR(40) NOT NULL,
  qty          INT NOT NULL DEFAULT 0,
  views        BIGINT UNSIGNED NULL,
  price        DECIMAL(20,6) NULL,
  active       TINYINT(1) NOT NULL DEFAULT 1,
  due_date     DATE NULL,
  scheduled_at DATETIME(6) NULL,
  state        ENUM('draft', 'active', 'paused', 'archived') NULL,
  profile      JSON NULL,
  ref          CHAR(36) NULL,
  note         TEXT NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB COMMENT='Editing playground: every editable type, nullable columns, nested JSON. loupe can UPDATE it.';

INSERT INTO edit_lab (title, code, qty, views, price, active, due_date, scheduled_at, state, profile, ref, note)
WITH RECURSIVE seq (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 20)
SELECT IF(n % 5 = 0, CONCAT('عنوان تجريبي ', n), CONCAT('Lab row ', n)),
       CONCAT('LAB-', LPAD(n, 4, '0')),
       n * 3 - 20,
       IF(n % 4 = 0, NULL, 18446744073709551000 + n),
       IF(n % 6 = 0, NULL, ROUND(n * 1234.567891, 6)),
       n % 3 <> 0,
       IF(n % 7 = 0, NULL, DATE_ADD('2026-10-01', INTERVAL n DAY)),
       IF(n % 5 = 0, NULL, TIMESTAMPADD(MICROSECOND, n * 250000, TIMESTAMPADD(HOUR, n * 5, '2026-10-28 09:30:00.000000'))),
       IF(n % 8 = 0, NULL, ELT(1 + n % 4, 'active', 'paused', 'archived', 'draft')),
       IF(n % 9 = 0, NULL, JSON_OBJECT(
         'name', CONCAT('user-', n),
         'prefs', JSON_OBJECT('theme', IF(n % 2 = 0, 'dark', 'light'), 'langs', JSON_ARRAY('en', 'ar')),
         'scores', JSON_ARRAY(n, n * 2, JSON_OBJECT('round', n % 3, 'passed', n % 2 = 0)),
         'deleted_at', NULL)),
       IF(n % 10 = 0, NULL, LOWER(CONCAT(SUBSTR(MD5(CONCAT('lab-', n)), 1, 8), '-', SUBSTR(MD5(CONCAT('lab-', n)), 9, 4), '-', SUBSTR(MD5(CONCAT('lab-', n)), 13, 4), '-', SUBSTR(MD5(CONCAT('lab-', n)), 17, 4), '-', SUBSTR(MD5(CONCAT('lab-', n)), 21, 12)))),
       CASE n % 3 WHEN 0 THEN NULL WHEN 1 THEN '' ELSE CONCAT('note ', n) END
FROM seq;

-- Composite primary key.
CREATE TABLE edit_composite (
  tenant VARCHAR(40) NOT NULL,
  seq    INT NOT NULL,
  label  VARCHAR(120) NOT NULL,
  weight DECIMAL(8,3) NULL,
  flags  JSON NULL,
  PRIMARY KEY (tenant, seq)
) ENGINE=InnoDB COMMENT='Editing playground: composite primary key (tenant, seq).';
INSERT INTO edit_composite (tenant, seq, label, weight, flags)
WITH RECURSIVE seq (s) AS (SELECT 1 UNION ALL SELECT s + 1 FROM seq WHERE s < 4)
SELECT t.tenant, seq.s, CONCAT(t.tenant, ' item ', seq.s), IF(seq.s = 3, NULL, seq.s * 1.5), IF(seq.s % 2 = 0, JSON_OBJECT('pinned', TRUE, 'tags', JSON_ARRAY(t.tenant)), NULL)
FROM (SELECT 'acme' AS tenant UNION ALL SELECT 'globex' UNION ALL SELECT 'initech') AS t, seq
WHERE NOT (t.tenant = 'initech' AND seq.s > 2);

-- No primary key: must not be editable.
CREATE TABLE edit_nopk (
  label VARCHAR(40) NOT NULL,
  qty   INT NULL,
  at    DATETIME(6) NULL
) ENGINE=InnoDB COMMENT='Editing playground: no primary key, so no editing.';
INSERT INTO edit_nopk VALUES
  ('alpha', 1, '2026-10-01 10:00:00.000000'),
  ('alpha', 1, '2026-10-01 10:00:00.000000'),
  ('beta', NULL, NULL),
  ('gamma', 3, '2026-10-03 12:30:00.123456'),
  ('delta', 4, NULL);

-- Values that break naive copy and export.
CREATE TABLE copy_lab (
  id     INT NOT NULL,
  label  VARCHAR(40) NOT NULL,
  body   TEXT NULL,
  big    BIGINT UNSIGNED NULL,
  amount DECIMAL(38,9) NULL,
  doc    JSON NULL,
  at     DATETIME(6) NULL,
  PRIMARY KEY (id)
) ENGINE=InnoDB COMMENT='Copy and export edge cases: quotes, separators, newlines, wide text, exact numbers. Read only.';
-- Backslashes in strings are doubled because MySQL reads them as escapes.
INSERT INTO copy_lab (id, label, body, big, amount, doc, at) VALUES
  (1,  'quotes',        'She said "hello" and left',          1,                    1.5,                            '{"say": "\\"hi\\""}',                        '2026-10-28 10:00:00.000001'),
  (2,  'commas',        'one, two, three',                    2,                    -0.000001,                      '["a,b", "c"]',                              '2026-10-28 10:00:00.123456'),
  (3,  'tabs',          'col1\tcol2\tcol3',                   3,                    0,                              '{"tab": "a\\tb"}',                          '2026-10-28 10:00:00.500000'),
  (4,  'newline',       'line one\nline two\nline three',     4,                    10,                             '{"lines": ["a", "b"]}',                     '2026-10-28 10:00:01.000000'),
  (5,  'crlf',          'windows\r\nline ending',             5,                    100,                            NULL,                                        '2026-10-28 10:00:02.000000'),
  (6,  'arabic',        'مرحبا بالعالم، هذا اختبار للنسخ',    6,                    1000.25,                        '{"اسم": "علي", "مدينة": "الرياض"}',         '2026-10-28 10:00:03.000000'),
  (7,  'cjk',           '你好，世界。日本語のテキスト。한국어',  7,                    0.1,                            '{"言語": ["中文", "日本語", "한국어"]}',       '2026-10-28 10:00:04.000000'),
  (8,  'spaces',        '  leading and trailing  ',           8,                    2,                              '{"s": " padded "}',                         '2026-10-28 10:00:05.000000'),
  (9,  'empty vs null', '',                                    9,                    3,                              '{}',                                        '2026-10-28 10:00:06.000000'),
  (10, 'null body',     NULL,                                  NULL,                 NULL,                           NULL,                                        NULL),
  (11, 'big numbers',   'exact digits',                        18446744073709551615, 12345678901234567890.123456789, '{"big": 9007199254740993, "dec": 12345678901234567890.123456789}', '2026-10-28 10:00:07.999999'),
  (12, 'nested json',   'deep',                                9007199254740993,     -12345678901234567890.123456789, '{"a": {"b": {"c": [1, {"d": null}, [true, false]]}}, "empty_obj": {}, "empty_arr": [], "s": "x,\\"y\\"\\n"}', '2026-10-28 10:00:08.000001');

GRANT UPDATE ON storefront.edit_lab TO 'loupe'@'%';
GRANT UPDATE ON storefront.edit_composite TO 'loupe'@'%';
GRANT UPDATE ON storefront.edit_nopk TO 'loupe'@'%';
