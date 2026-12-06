-- Fixtures for Entity Timeline: one user's journey (timeline.users 10482, Ada) through applications, payments, exams,
-- attendance and a cohort, next to other users who share her organization, program and cohort and must never leak in.
-- Also: composite keys, a junction table, a self reference, a quoted PascalCase table, a table with no foreign key,
-- one loupe may not read, an unindexed high-volume table, and a schema loupe cannot see. Safe to run again.
-- Apply as admin: docker exec -i -e PGPASSWORD=postgres-dev loupe-dev-postgres psql -v ON_ERROR_STOP=1 -1 -U postgres -d assessments < dev/seed/timeline.pg.sql
DROP SCHEMA IF EXISTS timeline CASCADE;
DROP SCHEMA IF EXISTS timeline_private CASCADE;
CREATE SCHEMA timeline;
CREATE SCHEMA timeline_private;
SET LOCAL search_path = timeline;

CREATE TABLE timeline_private.regions (id int PRIMARY KEY, name text NOT NULL);
CREATE TABLE organizations (id int PRIMARY KEY, name text NOT NULL, created_at timestamptz NOT NULL);
CREATE TABLE users (
  id              bigint PRIMARY KEY,
  organization_id int REFERENCES organizations,
  referred_by     bigint REFERENCES users,
  region_id       int REFERENCES timeline_private.regions,
  full_name       text NOT NULL,
  email           text NOT NULL UNIQUE,
  status          text NOT NULL,
  birth_date      date,
  created_at      timestamptz NOT NULL,
  updated_at      timestamptz,
  last_seen_local timestamp,
  deleted_at      timestamptz
);
CREATE INDEX ON users (organization_id);
CREATE INDEX ON users (referred_by);
CREATE TYPE application_status AS ENUM ('draft', 'submitted', 'approved', 'rejected');
CREATE TABLE programs (id int PRIMARY KEY, title text NOT NULL, created_at timestamptz NOT NULL);
CREATE TABLE applications (
  id           bigint PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users,
  program_id   int NOT NULL REFERENCES programs,
  status       application_status NOT NULL,
  created_at   timestamptz NOT NULL,
  submitted_at timestamptz,
  approved_at  timestamptz,
  rejected_at  timestamptz,
  updated_at   timestamptz
);
CREATE INDEX ON applications (user_id);
CREATE INDEX ON applications (program_id);
CREATE TABLE payments (
  id             bigint PRIMARY KEY,
  application_id bigint REFERENCES applications,
  user_id        bigint REFERENCES users,
  amount         numeric(12, 2) NOT NULL,
  currency       char(3) NOT NULL,
  method         text,
  status         text NOT NULL,
  created_at     timestamptz NOT NULL,
  paid_at        timestamptz(6),
  refunded_at    timestamptz
);
CREATE INDEX ON payments (application_id);
CREATE INDEX ON payments (user_id);
CREATE TABLE refunds (id bigint PRIMARY KEY, payment_id bigint NOT NULL REFERENCES payments, amount numeric(12, 2) NOT NULL, created_at timestamptz NOT NULL);
CREATE INDEX ON refunds (payment_id);
CREATE TABLE exams (id int PRIMARY KEY, title text NOT NULL, opens_on date NOT NULL);
CREATE TABLE exam_attempts (
  exam_id     int NOT NULL REFERENCES exams,
  attempt_no  int NOT NULL,
  user_id     bigint NOT NULL REFERENCES users,
  started_at  timestamptz NOT NULL,
  finished_at timestamptz,
  PRIMARY KEY (exam_id, attempt_no)
);
CREATE INDEX ON exam_attempts (user_id);
CREATE TABLE exam_submissions (
  id           bigint PRIMARY KEY,
  exam_id      int NOT NULL,
  attempt_no   int NOT NULL,
  score        numeric(5, 2),
  submitted_at timestamptz NOT NULL,
  graded_at    timestamptz,
  FOREIGN KEY (exam_id, attempt_no) REFERENCES exam_attempts (exam_id, attempt_no)
);
CREATE INDEX ON exam_submissions (exam_id, attempt_no);
CREATE TABLE submission_reviews (id bigint PRIMARY KEY, submission_id bigint NOT NULL REFERENCES exam_submissions, reviewer text NOT NULL, created_at timestamptz NOT NULL);
CREATE INDEX ON submission_reviews (submission_id);
CREATE TABLE attendance (id bigserial PRIMARY KEY, user_id bigint NOT NULL REFERENCES users, session_date date NOT NULL, checked_in_at timestamp);
CREATE INDEX ON attendance (user_id);
CREATE TABLE cohorts (id int PRIMARY KEY, name text NOT NULL, starts_on date NOT NULL, created_at timestamptz NOT NULL);
CREATE TABLE cohort_members (cohort_id int NOT NULL REFERENCES cohorts, user_id bigint NOT NULL REFERENCES users, joined_at timestamptz NOT NULL, PRIMARY KEY (cohort_id, user_id));
CREATE INDEX ON cohort_members (user_id);
-- No foreign key: the link exists only in the application.
CREATE TABLE notes (id bigint PRIMARY KEY, user_id bigint NOT NULL, body text NOT NULL, created_at timestamptz NOT NULL);
-- loupe may not read it.
CREATE TABLE payment_cards (id bigint PRIMARY KEY, user_id bigint NOT NULL REFERENCES users, last4 char(4) NOT NULL, created_at timestamptz NOT NULL);
CREATE INDEX ON payment_cards (user_id);
-- High volume and no index on user_id: finding one user's rows reads the whole table.
CREATE TABLE audit_events (id bigserial PRIMARY KEY, user_id bigint REFERENCES users, action text NOT NULL, occurred_at timestamptz NOT NULL);
CREATE TABLE "Certificates" ("Id" bigint PRIMARY KEY, "UserId" bigint NOT NULL REFERENCES users, "Title" text NOT NULL, "IssuedAt" timestamptz NOT NULL, "CreatedOn" timestamptz NOT NULL);
CREATE INDEX ON "Certificates" ("UserId");
-- Invisible to loupe: no USAGE on the schema.
CREATE TABLE timeline_private.risk_flags (id int PRIMARY KEY, user_id bigint REFERENCES timeline.users, created_at timestamptz NOT NULL);

INSERT INTO timeline_private.regions VALUES (7, 'Riyadh');
INSERT INTO organizations VALUES (1, 'Analytical Engines Ltd', '2019-03-01 10:00:00+00'), (2, 'Harvard Mark', '2020-01-01 00:00:00+00');
INSERT INTO users VALUES
  (10483, 1, NULL, 7, 'Charles Babbage', 'charles@example.test', 'active', NULL, '2025-09-01 08:00:00+00', '2025-09-02 08:00:00+00', NULL, NULL),
  (10482, 1, 10483, 7, 'Ada Lovelace', 'ada@example.test', 'active', '1990-12-10', '2025-10-12 09:30:00+00', '2025-11-02 08:00:00+00', '2025-10-20 21:15:00', NULL),
  (10490, 2, 10482, NULL, 'Grace Hopper', 'grace@example.test', 'invited', NULL, '2025-11-05 12:00:00+00', NULL, NULL, NULL),
  (10491, 1, NULL, NULL, 'Mary Somerville', 'mary@example.test', 'deleted', NULL, '2025-08-01 08:00:00+00', NULL, NULL, '2025-08-30 08:00:00+00'),
  (20001, 2, NULL, NULL, 'Busy Bee', 'busy@example.test', 'active', NULL, '2024-01-01 06:00:00+00', '2024-01-01 06:00:00+00', NULL, NULL);
INSERT INTO programs VALUES (1, 'Data Engineering', '2025-01-10 09:00:00+00'), (2, 'Security', '2025-02-10 09:00:00+00');
INSERT INTO applications VALUES
  (55, 10482, 1, 'approved', '2025-10-14 07:55:00+00', '2025-10-14 08:05:00+00', '2025-10-16 12:00:00+00', NULL, '2025-10-16 12:00:00+00'),
  (56, 10482, 2, 'draft', '2025-10-14 23:30:00+00', NULL, NULL, NULL, '2025-10-14 23:30:00+00'),
  -- Approved now, but nothing records when: the timeline must not invent an approval.
  (57, 10482, 2, 'approved', '2025-10-15 09:00:00+00', '2025-10-15 09:10:00+00', NULL, NULL, NULL),
  (900, 10483, 1, 'submitted', '2025-09-03 09:00:00+00', '2025-09-03 09:30:00+00', NULL, NULL, NULL),
  (901, 10491, 1, 'rejected', '2025-08-02 09:00:00+00', '2025-08-02 09:30:00+00', NULL, '2025-08-05 09:00:00+00', NULL);
-- 901 reaches Ada both through application 55 and directly through user_id.
INSERT INTO payments VALUES
  (901, 55, 10482, 1500.00, 'SAR', 'card', 'paid', '2025-10-15 10:00:00+00', '2025-10-15 10:02:31.482117+00', NULL),
  (902, 57, NULL, 250.00, 'SAR', NULL, 'pending', '2025-10-16 08:00:00+00', NULL, NULL),
  (990, 900, 10483, 1500.00, 'SAR', 'card', 'paid', '2025-09-04 10:00:00+00', '2025-09-04 10:01:00+00', NULL);
INSERT INTO refunds VALUES (1, 901, 100.00, '2025-10-20 10:00:00+00'), (2, 990, 1500.00, '2025-09-10 10:00:00+00');
INSERT INTO exams VALUES (1, 'SQL Fundamentals', '2025-10-17'), (2, 'Networks', '2025-09-01');
INSERT INTO exam_attempts VALUES
  (1, 1, 10482, '2025-10-18 09:00:00+00', '2025-10-18 10:28:00+00'),
  (1, 2, 10482, '2025-10-18 11:00:00+00', NULL),
  (1, 3, 10483, '2025-10-18 09:00:00+00', '2025-10-18 09:50:00+00'),
  (2, 1, 10483, '2025-09-02 09:00:00+00', '2025-09-02 09:40:00+00');
INSERT INTO exam_submissions VALUES
  (7001, 1, 1, 87.00, '2025-10-18 10:30:00+00', '2025-10-19 08:00:00+00'),
  (7002, 1, 3, 64.00, '2025-10-18 09:51:00+00', NULL),
  (7003, 2, 1, 71.00, '2025-09-02 09:41:00+00', NULL);
INSERT INTO submission_reviews VALUES (1, 7001, 'Dr. Menabrea', '2025-10-19 14:00:00+00'), (2, 7002, 'Dr. Menabrea', '2025-10-19 15:00:00+00');
-- 1,200 check-ins for Ada (more than a step returns by default), a few for Charles.
INSERT INTO attendance (user_id, session_date, checked_in_at)
  SELECT 10482, date '2025-10-13' + (g / 12), timestamp '2025-10-13 08:00' + (g / 12) * interval '1 day' + (g % 12) * interval '40 minutes' FROM generate_series(0, 1199) g;
INSERT INTO attendance (user_id, session_date, checked_in_at) VALUES (10483, '2025-10-13', '2025-10-13 08:05:00'), (10483, '2025-10-14', NULL);
INSERT INTO cohorts VALUES (1, 'Fall 2025', '2025-10-13', '2025-06-01 09:00:00+00'), (2, 'Spring 2025', '2025-03-01', '2024-12-01 09:00:00+00');
INSERT INTO cohort_members VALUES (1, 10482, '2025-10-13 06:00:00+00'), (1, 10483, '2025-09-05 06:00:00+00'), (2, 10483, '2025-03-01 06:00:00+00');
INSERT INTO notes VALUES (1, 10482, 'Called about her payment', '2025-10-15 12:00:00+00');
INSERT INTO payment_cards VALUES (1, 10482, '4242', '2025-10-15 09:58:00+00');
INSERT INTO audit_events (user_id, action, occurred_at)
  SELECT CASE WHEN g % 2400 = 0 THEN 10482 ELSE 10483 END, 'login', timestamptz '2025-06-01 00:00+00' + g * interval '3 minutes' FROM generate_series(1, 60000) g;
INSERT INTO "Certificates" VALUES (1, 10482, 'SQL Fundamentals', '2025-10-21 09:00:00+00', '2025-10-21 08:59:00+00'), (2, 10483, 'Networks', '2025-09-03 09:00:00+00', '2025-09-03 09:00:00+00');
INSERT INTO timeline_private.risk_flags VALUES (1, 10482, '2025-10-16 00:00:00+00');
-- A busy user for long timelines: 300 applications, each with a payment.
INSERT INTO applications SELECT 100000 + g, 20001, 1 + g % 2, 'submitted', timestamptz '2024-01-02 09:00+00' + g * interval '1 day', timestamptz '2024-01-02 10:00+00' + g * interval '1 day', NULL, NULL, timestamptz '2024-01-03 09:00+00' + g * interval '1 day' FROM generate_series(1, 300) g;
INSERT INTO payments SELECT 200000 + g, 100000 + g, NULL, 99.00, 'SAR', 'card', 'paid', timestamptz '2024-01-02 11:00+00' + g * interval '1 day', timestamptz '2024-01-02 11:05+00' + g * interval '1 day', NULL FROM generate_series(1, 300) g;

-- loupe reads everything (it is a member of pg_read_all_data). loupe_timeline is an account with ordinary grants:
-- no payment_cards, and no USAGE on timeline_private.
DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'loupe_timeline') THEN CREATE ROLE loupe_timeline LOGIN PASSWORD 'loupe-dev'; END IF; END $$;
GRANT CONNECT ON DATABASE assessments TO loupe_timeline;
GRANT USAGE ON SCHEMA timeline TO loupe, loupe_timeline;
GRANT SELECT ON ALL TABLES IN SCHEMA timeline TO loupe, loupe_timeline;
REVOKE SELECT ON timeline.payment_cards FROM loupe_timeline;
ANALYZE timeline.users, timeline.applications, timeline.payments, timeline.attendance, timeline.audit_events, timeline.cohort_members, timeline.exam_attempts, timeline.exam_submissions, timeline."Certificates", timeline.notes, timeline.refunds, timeline.submission_reviews, timeline.organizations, timeline.programs, timeline.exams, timeline.cohorts, timeline.payment_cards;

-- The Browse inspector's Lifecycle: long PascalCase names, many unset times, date-only attributes (DateOfBirth,
-- HireDate), a plan (ExpiresAt), a zoneless clock reading (KeycloakSyncAttemptedAt) and mixed precision. Row 1 has
-- some lifecycle times set, row 2 none.
CREATE TABLE timeline.guest_accounts (
  "Id" int PRIMARY KEY,
  "DisplayName" text NOT NULL,
  "DateOfBirth" date,
  "HireDate" date,
  "CreatedAt" timestamptz(6),
  "UpdatedAt" timestamptz(6),
  "LastLoginAt" timestamptz(3),
  "KeycloakSyncAttemptedAt" timestamp(6),
  "MicrosoftGuestAccountInvitationSentAt" timestamptz,
  "MicrosoftGuestAccountInvitationRedeemedAt" timestamptz,
  "EmailVerifiedAt" timestamptz,
  "PhoneNumberVerifiedAt" timestamptz,
  "PasswordLastChangedAt" timestamptz,
  "TermsOfServiceAcceptedAt" timestamptz,
  "AccountLockedOutAt" timestamptz,
  "DeactivatedAt" timestamptz,
  "ArchivedAt" timestamptz,
  "DeletedAt" timestamptz,
  "ExpiresAt" timestamptz,
  "ContractSignedOn" date
);
INSERT INTO timeline.guest_accounts VALUES
  (1, 'Ada Lovelace (guest)', '1990-12-10', '2024-03-01', '2026-08-09 08:41:44.482117+00', '2026-08-11 06:02:10.5+00', '2026-08-12 19:30:00.125+00', '2026-08-09 11:45:02.250001', '2026-08-09 08:42:00+00', '2026-08-10 07:00:00+00', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2027-08-09 00:00:00+00', '2026-08-08'),
  (2, 'Never Used (guest)', '1985-01-01', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
GRANT SELECT ON timeline.guest_accounts TO loupe, loupe_timeline;
