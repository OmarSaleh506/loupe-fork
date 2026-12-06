-- Fixtures for Entity Timeline on MySQL: the database timeline_lab, with the same journey as timeline.pg.sql (Ada,
-- tl user 10482) and the same neighbours who must never leak in. TIMESTAMP columns hold instants, DATETIME and DATE
-- do not; exam_submissions uses PascalCase names. loupe gets SELECT table by table: payment_cards, regions and
-- risk_flags are not granted, so they are invisible, and users.region_id points at a table loupe cannot see.
-- Safe to run again. Apply as admin:
--   docker exec -i loupe-dev-mysql mysql -uroot -proot-dev --default-character-set=utf8mb4 < dev/seed/timeline.my.sql
SET NAMES utf8mb4;
SET time_zone = '+00:00';
DROP DATABASE IF EXISTS timeline_lab;
CREATE DATABASE timeline_lab CHARACTER SET utf8mb4;
USE timeline_lab;
SET SESSION cte_max_recursion_depth = 2000;

CREATE TABLE regions (id int PRIMARY KEY, name varchar(40) NOT NULL) ENGINE=InnoDB;
CREATE TABLE organizations (id int PRIMARY KEY, name varchar(80) NOT NULL, created_at timestamp NOT NULL) ENGINE=InnoDB;
CREATE TABLE users (
  id              bigint PRIMARY KEY,
  organization_id int,
  referred_by     bigint,
  region_id       int,
  full_name       varchar(80) NOT NULL,
  email           varchar(120) NOT NULL UNIQUE,
  status          enum('active','invited','deleted') NOT NULL,
  birth_date      date,
  created_at      timestamp NOT NULL,
  updated_at      timestamp NULL,
  last_seen_local datetime NULL,
  deleted_at      timestamp NULL,
  CONSTRAINT users_org_fk FOREIGN KEY (organization_id) REFERENCES organizations (id),
  CONSTRAINT users_referrer_fk FOREIGN KEY (referred_by) REFERENCES users (id),
  CONSTRAINT users_region_fk FOREIGN KEY (region_id) REFERENCES regions (id)
) ENGINE=InnoDB;
CREATE TABLE programs (id int PRIMARY KEY, title varchar(80) NOT NULL, created_at timestamp NOT NULL) ENGINE=InnoDB;
CREATE TABLE applications (
  id           bigint PRIMARY KEY,
  user_id      bigint NOT NULL,
  program_id   int NOT NULL,
  status       enum('draft','submitted','approved','rejected') NOT NULL,
  created_at   timestamp NOT NULL,
  submitted_at timestamp NULL,
  approved_at  timestamp NULL,
  rejected_at  timestamp NULL,
  updated_at   timestamp NULL,
  CONSTRAINT applications_user_fk FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT applications_program_fk FOREIGN KEY (program_id) REFERENCES programs (id)
) ENGINE=InnoDB;
CREATE TABLE payments (
  id             bigint PRIMARY KEY,
  application_id bigint,
  user_id        bigint,
  amount         decimal(12, 2) NOT NULL,
  currency       char(3) NOT NULL,
  method         varchar(20),
  status         varchar(20) NOT NULL,
  created_at     timestamp NOT NULL,
  paid_at        timestamp(6) NULL,
  refunded_at    timestamp NULL,
  CONSTRAINT payments_application_fk FOREIGN KEY (application_id) REFERENCES applications (id),
  CONSTRAINT payments_user_fk FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB;
CREATE TABLE refunds (id bigint PRIMARY KEY, payment_id bigint NOT NULL, amount decimal(12, 2) NOT NULL, created_at timestamp NOT NULL, CONSTRAINT refunds_payment_fk FOREIGN KEY (payment_id) REFERENCES payments (id)) ENGINE=InnoDB;
CREATE TABLE exams (id int PRIMARY KEY, title varchar(80) NOT NULL, opens_on date NOT NULL) ENGINE=InnoDB;
CREATE TABLE exam_attempts (
  exam_id     int NOT NULL,
  attempt_no  int NOT NULL,
  user_id     bigint NOT NULL,
  started_at  timestamp NOT NULL,
  finished_at timestamp NULL,
  PRIMARY KEY (exam_id, attempt_no),
  CONSTRAINT attempts_exam_fk FOREIGN KEY (exam_id) REFERENCES exams (id),
  CONSTRAINT attempts_user_fk FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB;
CREATE TABLE exam_submissions (
  Id          bigint PRIMARY KEY,
  ExamId      int NOT NULL,
  AttemptNo   int NOT NULL,
  Score       decimal(5, 2),
  SubmittedAt datetime(3) NOT NULL,
  GradedOn    date NULL,
  CONSTRAINT submissions_attempt_fk FOREIGN KEY (ExamId, AttemptNo) REFERENCES exam_attempts (exam_id, attempt_no)
) ENGINE=InnoDB;
CREATE TABLE submission_reviews (id bigint PRIMARY KEY, submission_id bigint NOT NULL, reviewer varchar(60) NOT NULL, created_at timestamp NOT NULL, CONSTRAINT reviews_submission_fk FOREIGN KEY (submission_id) REFERENCES exam_submissions (Id)) ENGINE=InnoDB;
CREATE TABLE attendance (id bigint AUTO_INCREMENT PRIMARY KEY, user_id bigint NOT NULL, session_date date NOT NULL, checked_in_at datetime NULL, CONSTRAINT attendance_user_fk FOREIGN KEY (user_id) REFERENCES users (id)) ENGINE=InnoDB;
CREATE TABLE cohorts (id int PRIMARY KEY, name varchar(40) NOT NULL, starts_on date NOT NULL, created_at timestamp NOT NULL) ENGINE=InnoDB;
CREATE TABLE cohort_members (
  cohort_id int NOT NULL,
  user_id   bigint NOT NULL,
  joined_at timestamp NOT NULL,
  PRIMARY KEY (cohort_id, user_id),
  CONSTRAINT members_cohort_fk FOREIGN KEY (cohort_id) REFERENCES cohorts (id),
  CONSTRAINT members_user_fk FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB;
CREATE TABLE notes (id bigint PRIMARY KEY, user_id bigint NOT NULL, body varchar(200) NOT NULL, created_at timestamp NOT NULL) ENGINE=InnoDB;
CREATE TABLE payment_cards (id bigint PRIMARY KEY, user_id bigint NOT NULL, last4 char(4) NOT NULL, created_at timestamp NOT NULL, CONSTRAINT cards_user_fk FOREIGN KEY (user_id) REFERENCES users (id)) ENGINE=InnoDB;
-- 14,400 events for Charles, 25 for Ada: more rows match Charles than one statement sorts.
CREATE TABLE audit_events (id bigint AUTO_INCREMENT PRIMARY KEY, user_id bigint NOT NULL, action varchar(20) NOT NULL, occurred_at timestamp NOT NULL, CONSTRAINT audit_user_fk FOREIGN KEY (user_id) REFERENCES users (id)) ENGINE=InnoDB;
CREATE TABLE risk_flags (id int PRIMARY KEY, user_id bigint, created_at timestamp NOT NULL, CONSTRAINT flags_user_fk FOREIGN KEY (user_id) REFERENCES users (id)) ENGINE=InnoDB;

INSERT INTO regions VALUES (7, 'Riyadh');
INSERT INTO organizations VALUES (1, 'Analytical Engines Ltd', '2019-03-01 10:00:00'), (2, 'Harvard Mark', '2020-01-01 00:00:01');
INSERT INTO users VALUES
  (10483, 1, NULL, 7, 'Charles Babbage', 'charles@example.test', 'active', NULL, '2025-09-01 08:00:00', '2025-09-02 08:00:00', NULL, NULL),
  (10482, 1, 10483, 7, 'Ada Lovelace', 'ada@example.test', 'active', '1990-12-10', '2025-10-12 09:30:00', '2025-11-02 08:00:00', '2025-10-20 21:15:00', NULL),
  (10490, 2, 10482, NULL, 'Grace Hopper', 'grace@example.test', 'invited', NULL, '2025-11-05 12:00:00', NULL, NULL, NULL),
  (10491, 1, NULL, NULL, 'Mary Somerville', 'mary@example.test', 'deleted', NULL, '2025-08-01 08:00:00', NULL, NULL, '2025-08-30 08:00:00'),
  (20001, 2, NULL, NULL, 'Busy Bee', 'busy@example.test', 'active', NULL, '2024-01-01 06:00:00', '2024-01-01 06:00:00', NULL, NULL);
INSERT INTO programs VALUES (1, 'Data Engineering', '2025-01-10 09:00:00'), (2, 'Security', '2025-02-10 09:00:00');
INSERT INTO applications VALUES
  (55, 10482, 1, 'approved', '2025-10-14 07:55:00', '2025-10-14 08:05:00', '2025-10-16 12:00:00', NULL, '2025-10-16 12:00:00'),
  (56, 10482, 2, 'draft', '2025-10-14 23:30:00', NULL, NULL, NULL, '2025-10-14 23:30:00'),
  (57, 10482, 2, 'approved', '2025-10-15 09:00:00', '2025-10-15 09:10:00', NULL, NULL, NULL),
  (900, 10483, 1, 'submitted', '2025-09-03 09:00:00', '2025-09-03 09:30:00', NULL, NULL, NULL),
  (901, 10491, 1, 'rejected', '2025-08-02 09:00:00', '2025-08-02 09:30:00', NULL, '2025-08-05 09:00:00', NULL);
INSERT INTO payments VALUES
  (901, 55, 10482, 1500.00, 'SAR', 'card', 'paid', '2025-10-15 10:00:00', '2025-10-15 10:02:31.482117', NULL),
  (902, 57, NULL, 250.00, 'SAR', NULL, 'pending', '2025-10-16 08:00:00', NULL, NULL),
  (990, 900, 10483, 1500.00, 'SAR', 'card', 'paid', '2025-09-04 10:00:00', '2025-09-04 10:01:00', NULL);
INSERT INTO refunds VALUES (1, 901, 100.00, '2025-10-20 10:00:00'), (2, 990, 1500.00, '2025-09-10 10:00:00');
INSERT INTO exams VALUES (1, 'SQL Fundamentals', '2025-10-17'), (2, 'Networks', '2025-09-01');
INSERT INTO exam_attempts VALUES
  (1, 1, 10482, '2025-10-18 09:00:00', '2025-10-18 10:28:00'),
  (1, 2, 10482, '2025-10-18 11:00:00', NULL),
  (1, 3, 10483, '2025-10-18 09:00:00', '2025-10-18 09:50:00'),
  (2, 1, 10483, '2025-09-02 09:00:00', '2025-09-02 09:40:00');
INSERT INTO exam_submissions VALUES
  (7001, 1, 1, 87.00, '2025-10-18 13:30:00.250', '2025-10-19'),
  (7002, 1, 3, 64.00, '2025-10-18 12:51:00.000', NULL),
  (7003, 2, 1, 71.00, '2025-09-02 12:41:00.000', NULL);
INSERT INTO submission_reviews VALUES (1, 7001, 'Dr. Menabrea', '2025-10-19 14:00:00'), (2, 7002, 'Dr. Menabrea', '2025-10-19 15:00:00');
INSERT INTO attendance (user_id, session_date, checked_in_at)
  WITH RECURSIVE g (n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM g WHERE n < 1199)
  SELECT 10482, DATE_ADD('2025-10-13', INTERVAL n DIV 12 DAY), DATE_ADD(DATE_ADD('2025-10-13 08:00:00', INTERVAL n DIV 12 DAY), INTERVAL (n MOD 12) * 40 MINUTE) FROM g;
INSERT INTO attendance (user_id, session_date, checked_in_at) VALUES (10483, '2025-10-13', '2025-10-13 08:05:00'), (10483, '2025-10-14', NULL);
INSERT INTO cohorts VALUES (1, 'Fall 2025', '2025-10-13', '2025-06-01 09:00:00'), (2, 'Spring 2025', '2025-03-01', '2024-12-01 09:00:00');
INSERT INTO cohort_members VALUES (1, 10482, '2025-10-13 06:00:00'), (1, 10483, '2025-09-05 06:00:00'), (2, 10483, '2025-03-01 06:00:00');
INSERT INTO notes VALUES (1, 10482, 'Called about her payment', '2025-10-15 12:00:00');
INSERT INTO payment_cards VALUES (1, 10482, '4242', '2025-10-15 09:58:00');
INSERT INTO audit_events (user_id, action, occurred_at)
  WITH RECURSIVE g (n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM g WHERE n < 119)
  SELECT 10483, 'login', DATE_ADD('2025-06-01 00:00:00', INTERVAL a.n * 120 + b.n MINUTE) FROM g a, g b;
INSERT INTO audit_events (user_id, action, occurred_at)
  WITH RECURSIVE g (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM g WHERE n < 25)
  SELECT 10482, 'login', DATE_ADD('2025-10-12 10:00:00', INTERVAL n HOUR) FROM g;
INSERT INTO risk_flags VALUES (1, 10482, '2025-10-16 00:00:00');
INSERT INTO applications
  WITH RECURSIVE g (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM g WHERE n < 300)
  SELECT 100000 + n, 20001, 1 + n MOD 2, 'submitted', DATE_ADD('2024-01-02 09:00:00', INTERVAL n DAY), DATE_ADD('2024-01-02 10:00:00', INTERVAL n DAY), NULL, NULL, DATE_ADD('2024-01-03 09:00:00', INTERVAL n DAY) FROM g;
INSERT INTO payments
  WITH RECURSIVE g (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM g WHERE n < 300)
  SELECT 200000 + n, 100000 + n, NULL, 99.00, 'SAR', 'card', 'paid', DATE_ADD('2024-01-02 11:00:00', INTERVAL n DAY), DATE_ADD('2024-01-02 11:05:00', INTERVAL n DAY), NULL FROM g;
ANALYZE TABLE users, applications, payments, attendance, exam_attempts, exam_submissions, cohort_members;

GRANT SELECT, SHOW VIEW ON timeline_lab.organizations TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.users TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.programs TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.applications TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.payments TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.refunds TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.exams TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.exam_attempts TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.exam_submissions TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.submission_reviews TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.attendance TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.cohorts TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.cohort_members TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.notes TO 'loupe'@'%';
GRANT SELECT, SHOW VIEW ON timeline_lab.audit_events TO 'loupe'@'%';

-- The Browse inspector's Lifecycle (see timeline.pg.sql): TIMESTAMP, DATETIME(3/6) and DATE side by side.
CREATE TABLE guest_accounts (
  Id int PRIMARY KEY,
  DisplayName varchar(80) NOT NULL,
  DateOfBirth date,
  HireDate date,
  CreatedAt timestamp(6) NULL,
  UpdatedAt timestamp(6) NULL,
  LastLoginAt datetime(3) NULL,
  KeycloakSyncAttemptedAt datetime(6) NULL,
  MicrosoftGuestAccountInvitationSentAt timestamp NULL,
  MicrosoftGuestAccountInvitationRedeemedAt timestamp NULL,
  EmailVerifiedAt timestamp NULL,
  PhoneNumberVerifiedAt timestamp NULL,
  PasswordLastChangedAt timestamp NULL,
  TermsOfServiceAcceptedAt timestamp NULL,
  AccountLockedOutAt timestamp NULL,
  DeactivatedAt timestamp NULL,
  ArchivedAt timestamp NULL,
  DeletedAt timestamp NULL,
  ExpiresAt timestamp NULL,
  ContractSignedOn date
) ENGINE=InnoDB;
INSERT INTO guest_accounts VALUES
  (1, 'Ada Lovelace (guest)', '1990-12-10', '2024-03-01', '2026-08-09 08:41:44.482117', '2026-08-11 06:02:10.5', '2026-08-12 19:30:00.125', '2026-08-09 11:45:02.250001', '2026-08-09 08:42:00', '2026-08-10 07:00:00', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2027-08-09 00:00:00', '2026-08-08'),
  (2, 'Never Used (guest)', '1985-01-01', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
GRANT SELECT, SHOW VIEW ON timeline_lab.guest_accounts TO 'loupe'@'%';
