-- Hand-written part of the PostgreSQL seed. build.ts splices the generated INSERTs in at the
-- "@@" markers and writes postgres.sql; edit this file, not postgres.sql.
-- Runs once, on an empty data directory, as the postgres superuser.

CREATE ROLE loupe LOGIN PASSWORD 'loupe-dev';
-- Read access to every table, view and materialized view in every schema, no write, not superuser.
GRANT pg_read_all_data TO loupe;
CREATE DATABASE identity;

\connect assessments
ALTER DATABASE assessments SET timezone TO 'Asia/Riyadh';
CREATE EXTENSION citext;
CREATE SCHEMA billing;
CREATE SCHEMA audit;

/* enums ------------------------------------------------------------------- */
CREATE TYPE attempt_status AS ENUM ('in_progress', 'submitted', 'graded', 'flagged', 'voided');
CREATE TYPE exam_status AS ENUM ('draft', 'published', 'archived');
CREATE TYPE plan_tier AS ENUM ('free', 'team', 'enterprise');
CREATE TYPE reviewer_role AS ENUM ('lead', 'proctor', 'auditor');
CREATE TYPE proctor_verdict AS ENUM ('clear', 'suspicious', 'violation');
CREATE TYPE invoice_status AS ENUM ('draft', 'open', 'paid', 'void');
CREATE TYPE payment_method AS ENUM ('card', 'mada', 'apple_pay', 'bank_transfer');
CREATE TYPE payment_status AS ENUM ('pending', 'succeeded', 'failed', 'refunded');
CREATE TYPE audit_action AS ENUM ('insert', 'update', 'delete');

/* public ------------------------------------------------------------------ */
CREATE TABLE public.organizations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  slug       text NOT NULL UNIQUE,
  country    char(2) NOT NULL,
  plan       plan_tier NOT NULL DEFAULT 'free',
  settings   jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.reviewers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name  text NOT NULL,
  email      citext NOT NULL UNIQUE,
  role       reviewer_role NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.candidates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  full_name       text NOT NULL,
  email           citext NOT NULL UNIQUE,
  locale          text NOT NULL DEFAULT 'ar-SA' CONSTRAINT candidates_locale_check CHECK (locale ~ '^[a-z]{2}-[A-Z]{2}$'),
  tags            text[] NOT NULL DEFAULT '{}',
  profile         jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz
);
CREATE INDEX candidates_tags_gin ON public.candidates USING gin (tags);
CREATE INDEX candidates_org_idx ON public.candidates (organization_id);

CREATE TABLE public.exams (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  title            text NOT NULL,
  code             varchar(12) NOT NULL,
  duration_minutes smallint NOT NULL CONSTRAINT exams_duration_check CHECK (duration_minutes > 0),
  passing_score    numeric(5,1) NOT NULL CONSTRAINT exams_passing_score_check CHECK (passing_score BETWEEN 0 AND 100),
  status           exam_status NOT NULL DEFAULT 'draft',
  config           jsonb NOT NULL DEFAULT '{}',
  published_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT exams_org_code_key UNIQUE (organization_id, code),
  CONSTRAINT exams_published_check CHECK (status = 'draft' OR published_at IS NOT NULL)
);

CREATE TABLE public.attempts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id      uuid NOT NULL REFERENCES public.exams (id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL REFERENCES public.candidates (id) ON DELETE CASCADE,
  status       attempt_status NOT NULL DEFAULT 'in_progress',
  score        numeric(5,1),
  started_at   timestamptz NOT NULL,
  submitted_at timestamptz,
  duration_s   integer,
  integrity    jsonb NOT NULL DEFAULT '{}',
  client       jsonb NOT NULL DEFAULT '{}',
  reviewed_by  uuid REFERENCES public.reviewers (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attempts_score_check CHECK (score >= 0 AND score <= 100),
  CONSTRAINT attempts_submitted_after_start CHECK (submitted_at IS NULL OR submitted_at >= started_at)
);
CREATE INDEX attempts_candidate_exam_idx ON public.attempts (candidate_id, exam_id);
CREATE INDEX attempts_status_started_idx ON public.attempts (status, started_at DESC);
CREATE INDEX attempts_integrity_flags_gin ON public.attempts USING gin ((integrity -> 'flags')) WHERE status = 'flagged';

CREATE TABLE public.proctor_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id    uuid NOT NULL REFERENCES public.attempts (id) ON DELETE CASCADE,
  reviewer_id   uuid REFERENCES public.reviewers (id) ON DELETE SET NULL,
  verdict       proctor_verdict,
  recording_url text NOT NULL,
  notes         text,
  started_at    timestamptz NOT NULL,
  ended_at      timestamptz
);
CREATE INDEX proctor_sessions_attempt_idx ON public.proctor_sessions (attempt_id);

CREATE VIEW public.attempt_summary AS
SELECT a.id AS attempt_id,
       c.full_name AS candidate,
       e.code AS exam_code,
       a.status,
       a.score,
       (a.integrity -> 'risk' ->> 'score')::numeric AS risk,
       ARRAY(SELECT f ->> 'code' FROM jsonb_array_elements(a.integrity -> 'flags') AS f) AS flags,
       a.started_at
FROM public.attempts a
JOIN public.candidates c ON c.id = a.candidate_id
JOIN public.exams e ON e.id = a.exam_id;

/* billing ----------------------------------------------------------------- */
CREATE TABLE billing.invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations (id) ON DELETE RESTRICT,
  number          text NOT NULL UNIQUE,
  status          invoice_status NOT NULL DEFAULT 'draft',
  currency        char(3) NOT NULL,
  total_cents     bigint NOT NULL CONSTRAINT invoices_total_check CHECK (total_cents >= 0),
  line_items      jsonb NOT NULL DEFAULT '[]',
  issued_at       timestamptz NOT NULL,
  due_at          timestamptz NOT NULL
);

CREATE TABLE billing.payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id       uuid NOT NULL REFERENCES billing.invoices (id) ON DELETE RESTRICT,
  amount_cents     bigint NOT NULL CONSTRAINT payments_amount_check CHECK (amount_cents > 0),
  method           payment_method NOT NULL,
  status           payment_status NOT NULL DEFAULT 'pending',
  gateway_ref      text NOT NULL UNIQUE,
  gateway_response jsonb NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_invoice_idx ON billing.payments (invoice_id);

CREATE TABLE billing.webhook_deliveries (
  id              bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  payment_id      uuid REFERENCES billing.payments (id) ON DELETE SET NULL,
  event           text NOT NULL,
  attempt         smallint NOT NULL CONSTRAINT webhook_attempt_check CHECK (attempt > 0),
  response_status smallint,
  payload         jsonb NOT NULL,
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_pending_idx ON billing.webhook_deliveries (created_at) WHERE delivered_at IS NULL;

/* audit ------------------------------------------------------------------- */
CREATE TABLE audit.events (
  id          bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  actor_id    uuid REFERENCES public.reviewers (id) ON DELETE SET NULL,
  entity      text NOT NULL,
  entity_id   uuid NOT NULL REFERENCES public.attempts (id) ON DELETE NO ACTION,
  action      audit_action NOT NULL,
  before      jsonb,
  after       jsonb,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX events_entity_idx ON audit.events (entity, entity_id, occurred_at DESC);

/* comments ---------------------------------------------------------------- */
COMMENT ON TABLE public.organizations IS 'Tenants. settings holds branding, SSO and proctoring defaults.';
COMMENT ON TABLE public.reviewers IS 'Staff who review proctored attempts.';
COMMENT ON TABLE public.candidates IS 'People who sit exams.';
COMMENT ON COLUMN public.candidates.tags IS 'Free-form labels set by the organization.';
COMMENT ON TABLE public.exams IS 'Exam definitions. config describes sections, proctoring and grading.';
COMMENT ON TABLE public.attempts IS 'One sitting of one exam by one candidate. integrity holds the proctoring event stream.';
COMMENT ON COLUMN public.attempts.integrity IS 'Proctoring events, flags and risk model output. Schema version 3.';
COMMENT ON COLUMN public.attempts.client IS 'Browser, operating system and network details captured at session start.';
COMMENT ON TABLE public.proctor_sessions IS 'Recorded review sessions. One attempt can have several.';
COMMENT ON VIEW public.attempt_summary IS 'Flattened attempts for the reviewer dashboard.';
COMMENT ON TABLE billing.invoices IS 'Invoices issued to organizations. Amounts are in minor units (cents).';
COMMENT ON COLUMN billing.invoices.total_cents IS 'Total including VAT, in cents of the invoice currency.';
COMMENT ON TABLE billing.payments IS 'Payment attempts against an invoice. gateway_response is the raw gateway document.';
COMMENT ON TABLE billing.webhook_deliveries IS 'Outbound webhook attempts. Undelivered rows are retried.';
COMMENT ON TABLE audit.events IS 'Row-level change capture. before and after are partial row images.';
COMMENT ON COLUMN audit.events.entity IS 'Schema-qualified table the change was made to.';

/* generated data ---------------------------------------------------------- */
-- @@assessments-data

SELECT setval(pg_get_serial_sequence('billing.webhook_deliveries', 'id'), (SELECT max(id) FROM billing.webhook_deliveries));
SELECT setval(pg_get_serial_sequence('audit.events', 'id'), (SELECT max(id) FROM audit.events));

/* coverage: shapes and types the UI has to cope with ---------------------- */

-- Composite primary key, and a composite foreign key pointing at it.
CREATE TABLE public.exam_questions (
  exam_id   uuid NOT NULL REFERENCES public.exams (id) ON DELETE CASCADE,
  position  smallint NOT NULL,
  prompt    text NOT NULL,
  points    numeric(4,1) NOT NULL DEFAULT 1,
  choices   jsonb,
  PRIMARY KEY (exam_id, position)
);
COMMENT ON TABLE public.exam_questions IS 'Questions of an exam, ordered by position. Composite primary key (exam_id, position).';

INSERT INTO public.exam_questions (exam_id, position, prompt, points, choices)
SELECT e.id, p,
       CASE p % 3
         WHEN 0 THEN 'اشرح الفرق بين الفهرس المركب والفهرس الجزئي، ومتى تستخدم كلا منهما؟'
         WHEN 1 THEN 'Which isolation level prevents non-repeatable reads but allows phantoms?'
         ELSE 'Write a query that returns the second highest score per exam. Explain its plan.'
       END,
       CASE WHEN p % 4 = 0 THEN 2.5 ELSE 1 END,
       CASE WHEN p % 3 = 1 THEN '["Read committed", "Repeatable read", "Serializable", "Read uncommitted"]'::jsonb END
FROM public.exams e, generate_series(1, 4 + length(e.code) % 4) AS p;

CREATE TABLE public.exam_answers (
  attempt_id uuid NOT NULL REFERENCES public.attempts (id) ON DELETE CASCADE,
  exam_id    uuid NOT NULL,
  position   smallint NOT NULL,
  answer     text,
  saved_at   timestamptz NOT NULL,
  PRIMARY KEY (attempt_id, exam_id, position),
  FOREIGN KEY (exam_id, position) REFERENCES public.exam_questions (exam_id, position) ON DELETE CASCADE
);
COMMENT ON TABLE public.exam_answers IS 'Saved answers. Composite foreign key (exam_id, position) to exam_questions.';

INSERT INTO public.exam_answers (attempt_id, exam_id, position, answer, saved_at)
SELECT a.id, a.exam_id, q.position,
       CASE WHEN q.position % 3 = 0 THEN 'يعتمد الاختيار على نمط الاستعلام وعدد الصفوف المتوقعة.' WHEN q.position = 2 THEN NULL ELSE 'Repeatable read.' END,
       a.started_at + make_interval(mins => q.position * 7)
FROM public.attempts a JOIN public.exam_questions q ON q.exam_id = a.exam_id
WHERE q.position <= 3 AND a.status <> 'in_progress';

-- No primary key, no unique index, duplicate rows, timestamp without time zone.
CREATE TABLE public.import_staging (
  batch     text NOT NULL,
  row_no    integer NOT NULL,
  raw_line  text,
  parsed    jsonb,
  error     text,
  loaded_at timestamp without time zone NOT NULL
);
COMMENT ON TABLE public.import_staging IS 'Landing area for CSV imports. Deliberately has no primary key.';

INSERT INTO public.import_staging (batch, row_no, raw_line, parsed, error, loaded_at)
SELECT 'import-2026-10-' || (20 + n / 12),
       n % 12 + 1,
       CASE WHEN n % 7 = 0 THEN NULL ELSE format('%s,candidate%s@mail.test,"Al-Harbi, Noura",%s', 1000 + n, n, n % 3) END,
       CASE WHEN n % 7 = 0 THEN NULL ELSE jsonb_build_object('id', 1000 + n, 'email', format('candidate%s@mail.test', n), 'name', 'Al-Harbi, Noura') END,
       CASE WHEN n % 7 = 0 THEN 'empty line' WHEN n % 11 = 0 THEN 'invalid email' END,
       timestamp '2026-10-20 08:00:00' + make_interval(mins => n * 41)
FROM generate_series(0, 29) AS n;
-- A fully duplicated row.
INSERT INTO public.import_staging SELECT * FROM public.import_staging WHERE batch = 'import-2026-10-20' AND row_no = 2;

-- One row per type that is awkward to display.
CREATE TABLE public.type_samples (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  label       text NOT NULL,
  uid         uuid,
  big_int     bigint,
  big_numeric numeric(30,10),
  ratio       double precision,
  small_real  real,
  price       money,
  local_ts    timestamp without time zone,
  local_date  date,
  local_time  time without time zone,
  wait        interval,
  blob        bytea,
  tags        text[],
  matrix      integer[][],
  network     cidr,
  mac         macaddr,
  bits        bit varying(16),
  name_i18n   text,
  long_text   text,
  doc         jsonb
);
COMMENT ON TABLE public.type_samples IS 'One row per awkward type: values beyond 2^53, extreme numerics, intervals, bytea, arrays with NULL and quotes, bidirectional text, long text.';
COMMENT ON COLUMN public.type_samples.big_int IS 'bigint, including values a JavaScript number cannot hold.';
COMMENT ON COLUMN public.type_samples.tags IS 'text[] with NULL, empty, quoted and brace-bearing elements.';

INSERT INTO public.type_samples (label, uid, big_int, big_numeric, ratio, small_real, price, local_ts, local_date, local_time, wait, blob, tags, matrix, network, mac, bits, name_i18n, long_text, doc) VALUES
('max values', '00000000-0000-4000-8000-000000000001', 9223372036854775807, 99999999999999999999.9999999999, 1.7976931348623157e308, 3.4028235e38, 92233720368547758.07,
 '2026-10-28 14:42:00.123456', '2026-10-28', '23:59:59.999999', interval '1 year 2 mons 3 days 04:05:06.789',
 '\xdeadbeef', ARRAY['plain', NULL, 'has "double quotes"', 'comma, inside', 'back\slash', '', '{braces}', 'NULL', ' padded '],
 ARRAY[[1, 2, 3], [4, 5, 6]], '192.168.100.128/25', '08:00:2b:01:02:03', B'1010101010101010',
 'نورة الحربي', NULL, '{"max": 9223372036854775807}'),
('beyond 2^53', '00000000-0000-4000-8000-000000000002', 9007199254740993, 12345678901234567890.1234567891, 0.1, 0.1, 1234567.89,
 '1999-12-31 23:59:59', '2000-02-29', '00:00:00', interval '-36 hours',
 '\x89504e470d0a1a0a', ARRAY[NULL, NULL]::text[], ARRAY[[1], [NULL::int]], '10.0.0.0/8', 'a1:b2:c3:d4:e5:f6', B'1',
 'Order رقم 4471 في الرياض: delivered ✓', NULL, '{"id": 9007199254740993, "ratio": 0.1000000000000000055511151231257827}'),
('minimum values', '00000000-0000-4000-8000-000000000003', -9223372036854775808, -0.0000000001, -1.7976931348623157e308, 1.4e-45, -92233720368547758.08,
 '1970-01-01 00:00:00', '0044-03-15', '12:00:00', interval '0',
 decode(repeat('00ff', 2048), 'hex'), ARRAY['one']::text[], ARRAY[[[1, 2], [3, 4]], [[5, 6], [7, 8]]], '::1/128', '00:00:00:00:00:00', B'',
 'Ünïcödé: 日本語, ภาษาไทย, Ελληνικά, עברית, 🙂', NULL, '[]'),
('nulls and specials', NULL, NULL, NULL, 'NaN', 'Infinity', NULL,
 'infinity', '-infinity', NULL, NULL,
 '\x', '{}', NULL, NULL, NULL, NULL,
 '', NULL, 'null');

-- A 25 KB single-line text and a 400-line text, both in the same row set.
UPDATE public.type_samples SET long_text = repeat('The quick brown fox jumps over the lazy dog. ', 560) WHERE label = 'max values';
UPDATE public.type_samples
SET long_text = (SELECT string_agg('Line ' || n || ': ' || repeat('lorem ipsum dolor sit amet ', 6) || CASE WHEN n % 40 = 0 THEN 'تم التسجيل' ELSE '' END, E'\n' ORDER BY n) FROM generate_series(1, 400) AS n)
WHERE label = 'beyond 2^53';

-- Arbitrary, deeply nested JSON that is not event-shaped.
CREATE TABLE public.app_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.app_settings IS 'Key-value configuration. value is an arbitrary JSON document of any shape and depth.';

INSERT INTO public.app_settings (key, value, updated_by, updated_at) VALUES
('platform.config', $json$
{
  "schema_version": 12,
  "release": {
    "channel": "stable",
    "rollout": {
      "strategy": "canary",
      "stages": [
        {
          "name": "internal",
          "percent": 1,
          "gates": {
            "error_rate": {"max": 0.01, "window": {"unit": "minutes", "size": 15}},
            "latency": {
              "p95_ms": {
                "max": 850,
                "by_region": {
                  "riyadh": {"max": 600, "overrides": [{"route": "/api/attempts", "max": 450, "notes": ["measured at the edge", "re-baseline after 2026-11-01"]}]},
                  "jeddah": {"max": 700, "overrides": []}
                }
              }
            }
          }
        },
        {"name": "beta", "percent": 10, "gates": {"error_rate": {"max": 0.02, "window": {"unit": "minutes", "size": 30}}}},
        {"name": "general", "percent": 100, "gates": null}
      ]
    }
  },
  "features": {
    "proctoring": {"enabled": true, "providers": {"faceguard": {"version": "2.3.1", "thresholds": {"multiple_faces": 0.82, "missing": 0.6}}, "manual": {"enabled": false}}},
    "grading": {"auto": {"enabled": true, "rubric": {"version": "2026.2", "weights": {"correctness": 0.7, "style": 0.2, "performance": 0.1}}}},
    "experiments": {"new_timer": {"enabled": false, "cohorts": [["a", 0.5], ["b", 0.5]]}}
  },
  "limits": {"max_upload_bytes": 9007199254740993, "max_attempts_per_candidate": 3, "rate": {"per_ip": {"burst": 40, "per_minute": 600}}},
  "matrix": [[1, 2, 3], [4, 5, 6], [[7, 8], [9, [10, [11, [12]]]]]],
  "precision": {"tiny": 1e-7, "huge": 1.7976931348623157e308, "decimal": 0.1000000000000000055511151231257827, "negative_zero": -0.0},
  "i18n": {
    "ar": {"app_name": "منصة التقييم", "greeting": "مرحباً، {name}", "errors": {"timeout": "انتهى الوقت المسموح به"}},
    "en": {"app_name": "Assessment Platform", "greeting": "Welcome, {name}", "errors": {"timeout": "Time is up"}}
  },
  "empty": {"object": {}, "array": [], "string": ""},
  "contact": {"support_email": "support@assess.test", "escalation": null},
  "quotes": "He said \"stop\" and left.\nNew line and a tab\there."
}
$json$::jsonb, 'platform-bot', '2026-10-27 09:15:00+03'),
('notification.rules', $json$
[
  {"id": "r1", "when": {"all": [{"field": "risk.score", "op": ">=", "value": 0.7}, {"any": [{"field": "flags", "op": "contains", "value": "MULTIPLE_FACES"}, {"field": "flags", "op": "contains", "value": "PASTE_EXTERNAL"}]}]}, "then": [{"channel": "slack", "target": "#integrity-high"}, {"channel": "email", "target": ["leads@assess.test"]}]},
  {"id": "r2", "when": {"field": "status", "op": "=", "value": "voided"}, "then": []}
]
$json$::jsonb, 'ops', '2026-10-20 12:00:00+03'),
('maintenance.banner', '"Scheduled maintenance on Friday from 02:00 to 03:00."'::jsonb, 'ops', '2026-10-25 18:30:00+03'),
('beta.enabled', 'true'::jsonb, 'ops', '2026-10-01 08:00:00+03'),
('ui.theme', '{"mode": "system", "accent": "#1D4ED8", "density": "comfortable", "fonts": {"ui": "Inter", "mono": "JetBrains Mono"}}'::jsonb, NULL, '2026-09-12 10:00:00+03');

-- Materialized view, refreshed after the data above is in.
CREATE MATERIALIZED VIEW public.exam_stats AS
SELECT e.id AS exam_id,
       e.code,
       e.title,
       count(a.id) AS attempts,
       count(a.id) FILTER (WHERE a.status = 'flagged') AS flagged,
       round(avg(a.score), 1) AS avg_score,
       max(a.started_at) AS last_attempt_at
FROM public.exams e
LEFT JOIN public.attempts a ON a.exam_id = e.id
GROUP BY e.id;
CREATE UNIQUE INDEX exam_stats_exam_id_idx ON public.exam_stats (exam_id);
COMMENT ON MATERIALIZED VIEW public.exam_stats IS 'Per-exam attempt counts and average score. Refreshed on demand.';

-- The large table: 320,000 rows built server-side, with indexes and a JSON column.
CREATE TABLE audit.request_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL,
  method      text NOT NULL,
  path        text NOT NULL,
  status      smallint NOT NULL,
  duration_ms integer NOT NULL,
  ip          inet,
  user_agent  text,
  actor_id    uuid REFERENCES public.reviewers (id) ON DELETE SET NULL,
  context     jsonb NOT NULL
);
COMMENT ON TABLE audit.request_log IS 'HTTP request log, 320,000 rows. For pagination, sorting and timeout testing.';
COMMENT ON COLUMN audit.request_log.duration_ms IS 'Server time to first byte.';

INSERT INTO audit.request_log (occurred_at, method, path, status, duration_ms, ip, user_agent, actor_id, context)
SELECT timestamptz '2026-10-28 11:42:00+00' - make_interval(secs => n * 11),
       (ARRAY['GET', 'GET', 'GET', 'POST', 'PUT', 'DELETE'])[1 + n % 6],
       (ARRAY['/api/attempts', '/api/exams', '/api/candidates', '/api/events', '/api/billing/invoices', '/healthz', '/api/sessions', '/api/reviews'])[1 + n % 8]
         || CASE WHEN n % 8 < 3 AND n % 5 = 0 THEN '/' || (n % 5000) ELSE '' END,
       CASE WHEN n % 97 = 0 THEN 500 WHEN n % 41 = 0 THEN 404 WHEN n % 29 = 0 THEN 401 WHEN n % 13 = 0 THEN 304 ELSE 200 END,
       (10 + (n::bigint * 7919) % 900 + CASE WHEN n % 997 = 0 THEN 12000 ELSE 0 END)::int,
       inet '10.16.0.0' + (n % 65000),
       (ARRAY['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0', 'assess-mobile/3.2.0 (iOS 18.1)', 'curl/8.7.1'])[1 + n % 4],
       rv.ids[1 + n % cardinality(rv.ids)],
       jsonb_build_object(
         'request_id', md5(n::text),
         'trace', jsonb_build_object('sampled', n % 10 = 0, 'span_count', 3 + n % 9),
         'cache', CASE WHEN n % 3 = 0 THEN 'hit' WHEN n % 3 = 1 THEN 'miss' ELSE NULL END,
         'tags', jsonb_build_array('prod', 'region-' || (1 + n % 3)),
         'query', jsonb_build_object('page', 1 + n % 40, 'limit', 50)
       )
FROM generate_series(1, 320000) AS n
CROSS JOIN (SELECT array_agg(id ORDER BY id) AS ids FROM public.reviewers) AS rv;

CREATE INDEX request_log_occurred_idx ON audit.request_log (occurred_at DESC);
CREATE INDEX request_log_path_status_idx ON audit.request_log (path, status);
CREATE INDEX request_log_context_gin ON audit.request_log USING gin (context jsonb_path_ops);

-- @@playground

ANALYZE;

/* identity ---------------------------------------------------------------- */
\connect identity
ALTER DATABASE identity SET timezone TO 'Asia/Riyadh';
CREATE EXTENSION citext;

CREATE TABLE public.users (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email        citext NOT NULL UNIQUE,
  display_name text NOT NULL,
  mfa_enabled  boolean NOT NULL DEFAULT false,
  roles        text[] NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.users IS 'Accounts across candidates, reviewers and administrators.';

CREATE TABLE public.sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  ip         inet NOT NULL,
  device     jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT sessions_expiry_check CHECK (expires_at > created_at)
);
CREATE INDEX sessions_active_idx ON public.sessions (user_id) WHERE revoked_at IS NULL;
COMMENT ON TABLE public.sessions IS 'Sign-in sessions. Revoked sessions keep their row.';

-- @@identity-data

ANALYZE;
