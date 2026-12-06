-- Fixtures for editing PostgreSQL arrays: every common element type, NULL elements, empty arrays, awkward text,
-- a multidimensional array, custom lower bounds and a long array. loupe may UPDATE this table. Safe to run again.
-- Apply as admin: docker exec -i -e PGPASSWORD=postgres-dev loupe-dev-postgres psql -v ON_ERROR_STOP=1 -1 -U postgres -d assessments < dev/seed/arrays.pg.sql
DROP TABLE IF EXISTS playground.array_lab;
CREATE TABLE playground.array_lab (
  id      integer PRIMARY KEY,
  label   text NOT NULL,
  roles   text[] NOT NULL DEFAULT '{}',
  tags    text[],
  codes   varchar(8)[],
  letters char(2)[],
  ids     uuid[],
  counts  integer[],
  bigs    bigint[],
  amounts numeric(30,10)[],
  ratios  double precision[],
  flags   boolean[],
  states  playground.lab_state[],
  days    date[],
  stamps  timestamptz[],
  locals  timestamp[],
  grid    integer[][]
);
COMMENT ON TABLE playground.array_lab IS 'Editing playground: PostgreSQL arrays of every common element type, NULL elements, empty arrays, a 2-D grid and custom bounds. loupe can UPDATE it.';

INSERT INTO playground.array_lab VALUES
  (1, 'roles like production', '{"lms_v2:admin:*","lms_v2:viewer"}', '{a,b}', '{AB-1,CD-22}', '{xy,z}',
   '{11111111-2222-3333-4444-555555555555}', '{1,2,3}', '{9007199254740993,-9223372036854775808}', '{12345678901234567890.1234567890,0.0000000001}',
   '{0.1,1e300,-0}', '{t,f}', '{draft,active}', '{2026-10-28,infinity}', '{"2026-10-28 14:42:03.482117+03"}', '{"2026-10-28 14:42:03.5"}', '{{1,2},{3,4}}'),
  (2, 'awkward text', '{}', ARRAY['colon:x', 'quote "q"', 'comma, here', 'back\slash', '{brace}', 'NULL', '', ' padded ', 'عربي ✓', NULL],
   '{}', NULL, '{}', NULL, '{NULL,7}', NULL, NULL, '{NULL,t}', '{}', NULL, NULL, NULL, '{{NULL,1},{2,NULL}}'),
  (3, 'nulls and empties', '{}', NULL, NULL, NULL, NULL, '{}', NULL, NULL, NULL, NULL, NULL, '{NULL}', NULL, NULL, '{}'),
  (4, 'custom bounds', '{one}', '[0:1]={zero,one}', NULL, NULL, NULL, '[2:3]={20,30}', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
  (5, 'long array', '{}', (SELECT array_agg('tag-' || n ORDER BY n) FROM generate_series(1, 500) AS n), NULL, NULL, NULL,
   (SELECT array_agg(n ORDER BY n) FROM generate_series(1, 1000) AS n), NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);

GRANT SELECT, UPDATE ON playground.array_lab TO loupe;
