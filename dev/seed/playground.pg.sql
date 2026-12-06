/* playground: fixtures for editing, copy/export and autocomplete tests ------- */
-- loupe may UPDATE only the edit_* tables. Everything else is read only.
CREATE SCHEMA playground;
GRANT USAGE ON SCHEMA playground TO loupe;
CREATE TYPE playground.lab_state AS ENUM ('draft', 'active', 'paused', 'archived');

-- One column of every editable kind. Several are nullable.
CREATE TABLE playground.edit_lab (
  id           serial PRIMARY KEY,
  title        text NOT NULL,
  code         varchar(40) NOT NULL,
  qty          integer NOT NULL DEFAULT 0,
  views        bigint,
  price        numeric(20,6),
  active       boolean NOT NULL DEFAULT true,
  due_date     date,
  scheduled_at timestamptz,
  local_at     timestamp without time zone,
  state        playground.lab_state,
  profile      jsonb,
  legacy       json,
  ref          uuid,
  note         text
);
COMMENT ON TABLE playground.edit_lab IS 'Editing playground: every editable type, nullable columns, nested JSON. loupe can UPDATE it.';

INSERT INTO playground.edit_lab (title, code, qty, views, price, active, due_date, scheduled_at, local_at, state, profile, legacy, ref, note)
SELECT CASE WHEN n % 5 = 0 THEN 'عنوان تجريبي ' || n ELSE 'Lab row ' || n END,
       'LAB-' || lpad(n::text, 4, '0'),
       n * 3 - 20,
       CASE WHEN n % 4 = 0 THEN NULL ELSE 9007199254740000 + n END,
       CASE WHEN n % 6 = 0 THEN NULL ELSE round((n * 1234.567891)::numeric, 6) END,
       n % 3 <> 0,
       CASE WHEN n % 7 = 0 THEN NULL ELSE date '2026-10-01' + n END,
       CASE WHEN n % 5 = 0 THEN NULL ELSE timestamptz '2026-10-28 09:30:00+03' + make_interval(hours => n * 5, secs => n * 0.25) END,
       timestamp '2026-10-28 09:30:00' + make_interval(mins => n * 97),
       CASE WHEN n % 8 = 0 THEN NULL ELSE (enum_range(NULL::playground.lab_state))[1 + n % 4] END,
       CASE WHEN n % 9 = 0 THEN NULL ELSE jsonb_build_object(
         'name', 'user-' || n,
         'prefs', jsonb_build_object('theme', CASE WHEN n % 2 = 0 THEN 'dark' ELSE 'light' END, 'langs', jsonb_build_array('en', 'ar')),
         'scores', jsonb_build_array(n, n * 2, jsonb_build_object('round', n % 3, 'passed', n % 2 = 0)),
         'deleted_at', NULL) END,
       CASE WHEN n % 4 = 1 THEN NULL ELSE json_build_object('v', 1, 'items', json_build_array(n, 'x' || n)) END,
       CASE WHEN n % 10 = 0 THEN NULL ELSE md5('lab-' || n)::uuid END,
       CASE WHEN n % 3 = 0 THEN NULL WHEN n % 3 = 1 THEN '' ELSE 'note ' || n END
FROM generate_series(1, 20) AS n;

-- Composite primary key.
CREATE TABLE playground.edit_composite (
  tenant text NOT NULL,
  seq    integer NOT NULL,
  label  text NOT NULL,
  weight numeric(8,3),
  flags  jsonb,
  PRIMARY KEY (tenant, seq)
);
COMMENT ON TABLE playground.edit_composite IS 'Editing playground: composite primary key (tenant, seq).';
INSERT INTO playground.edit_composite (tenant, seq, label, weight, flags)
SELECT t, s, t || ' item ' || s, CASE WHEN s = 3 THEN NULL ELSE s * 1.5 END, CASE WHEN s % 2 = 0 THEN jsonb_build_object('pinned', true, 'tags', jsonb_build_array(t)) END
FROM unnest(ARRAY['acme', 'globex', 'initech']) AS t, generate_series(1, 4) AS s
WHERE NOT (t = 'initech' AND s > 2);

-- No primary key: must not be editable.
CREATE TABLE playground.edit_nopk (
  label text NOT NULL,
  qty   integer,
  at    timestamptz
);
COMMENT ON TABLE playground.edit_nopk IS 'Editing playground: no primary key, so no editing.';
INSERT INTO playground.edit_nopk VALUES
  ('alpha', 1, '2026-10-01 10:00:00+03'),
  ('alpha', 1, '2026-10-01 10:00:00+03'),
  ('beta', NULL, NULL),
  ('gamma', 3, '2026-10-03 12:30:00.123456+03'),
  ('delta', 4, NULL);

-- Values that break naive copy and export.
CREATE TABLE playground.copy_lab (
  id     integer PRIMARY KEY,
  label  text NOT NULL,
  body   text,
  big    bigint,
  amount numeric,
  doc    jsonb,
  at     timestamptz
);
COMMENT ON TABLE playground.copy_lab IS 'Copy and export edge cases: quotes, separators, newlines, wide text, exact numbers. Read only.';
INSERT INTO playground.copy_lab (id, label, body, big, amount, doc, at) VALUES
  (1,  'quotes',        'She said "hello" and left',         1,                    1.5,                           '{"say": "\"hi\""}',                          '2026-10-28 10:00:00.000001+03'),
  (2,  'commas',        'one, two, three',                   2,                    -0.000001,                     '["a,b", "c"]',                               '2026-10-28 10:00:00.123456+03'),
  (3,  'tabs',          E'col1\tcol2\tcol3',                 3,                    0,                             '{"tab": "a\tb"}',                            '2026-10-28 10:00:00.5+03'),
  (4,  'newline',       E'line one\nline two\nline three',   4,                    10,                            '{"lines": ["a", "b"]}',                      '2026-10-28 10:00:01+03'),
  (5,  'crlf',          E'windows\r\nline ending',           5,                    100,                           NULL,                                         '2026-10-28 10:00:02+03'),
  (6,  'arabic',        'مرحبا بالعالم، هذا اختبار للنسخ',   6,                    1000.25,                       '{"اسم": "علي", "مدينة": "الرياض"}',          '2026-10-28 10:00:03+03'),
  (7,  'cjk',           '你好，世界。日本語のテキスト。한국어', 7,                    0.1,                           '{"言語": ["中文", "日本語", "한국어"]}',        '2026-10-28 10:00:04+03'),
  (8,  'spaces',        '  leading and trailing  ',          8,                    2,                             '{"s": " padded "}',                          '2026-10-28 10:00:05+03'),
  (9,  'empty vs null', '',                                   9,                    3,                             '{}',                                         '2026-10-28 10:00:06+03'),
  (10, 'null body',     NULL,                                 NULL,                 NULL,                          NULL,                                         NULL),
  (11, 'big numbers',   'exact digits',                       9007199254740993,     12345678901234567890.123456789, '{"big": 9007199254740993, "dec": 12345678901234567890.123456789}', '2026-10-28 10:00:07.999999+03'),
  (12, 'nested json',   'deep',                               -9007199254740993,    -12345678901234567890.123456789, '{"a": {"b": {"c": [1, {"d": null}, [true, false]]}}, "empty_obj": {}, "empty_arr": [], "s": "x,\"y\"\n"}', '2026-10-28 10:00:08.000001+03');

-- Autocomplete: the same names in two schemas, with a foreign key to join on.
CREATE TABLE playground.owners (
  id    integer PRIMARY KEY,
  email text NOT NULL,
  name  text NOT NULL
);
CREATE TABLE playground.accounts (
  id         integer PRIMARY KEY,
  owner_id   integer NOT NULL REFERENCES playground.owners (id),
  name       text NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE TABLE public.owners (
  id    integer PRIMARY KEY,
  email text NOT NULL,
  name  text NOT NULL
);
CREATE TABLE public.accounts (
  id         integer PRIMARY KEY,
  owner_id   integer NOT NULL REFERENCES public.owners (id),
  name       text NOT NULL,
  created_at timestamptz NOT NULL,
  plan       text
);
COMMENT ON TABLE playground.accounts IS 'Completion fixture: same table and column names as public.accounts.';
COMMENT ON TABLE public.accounts IS 'Completion fixture: same table and column names as playground.accounts.';
INSERT INTO playground.owners VALUES (1, 'noura@example.test', 'Noura'), (2, 'omar@example.test', 'Omar'), (3, 'lina@example.test', 'Lina');
INSERT INTO playground.accounts VALUES (1, 1, 'Noura primary', '2026-01-05 09:00:00+03'), (2, 1, 'Noura savings', '2026-02-11 09:00:00+03'), (3, 2, 'Omar primary', '2026-03-02 09:00:00+03'), (4, 3, 'Lina primary', '2026-04-20 09:00:00+03');
INSERT INTO public.owners VALUES (1, 'sara@example.test', 'Sara'), (2, 'khalid@example.test', 'Khalid');
INSERT INTO public.accounts VALUES (1, 1, 'Sara team', '2026-05-01 09:00:00+03', 'pro'), (2, 2, 'Khalid team', '2026-06-01 09:00:00+03', NULL);

-- The only write access loupe has.
GRANT UPDATE ON playground.edit_lab, playground.edit_composite, playground.edit_nopk TO loupe;
