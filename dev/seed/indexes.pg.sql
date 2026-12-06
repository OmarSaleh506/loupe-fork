-- A table with many kinds of index, for the Query Plan Explorer's index notes: expression, composite, partial, unique,
-- GIN, BRIN and hash. Apply as admin (safe to run again):
--   docker exec -i -e PGPASSWORD=postgres-dev loupe-dev-postgres psql -v ON_ERROR_STOP=1 -1 -U postgres -d assessments < dev/seed/indexes.pg.sql
create table if not exists playground.index_lab (
  id bigserial primary key,
  username varchar(40) not null,
  email text not null,
  status text not null,
  org_id int not null,
  country char(2) not null,
  score int,
  tags text[] not null default '{}',
  meta jsonb not null default '{}',
  created_at timestamptz not null,
  deleted_at timestamptz
);
insert into playground.index_lab (username, email, status, org_id, country, score, tags, meta, created_at, deleted_at)
select 'User' || g, 'user' || g || '@example.com', (array['active','invited','suspended'])[1 + g % 3], 1 + g % 40,
       (array['SA','AE','EG','US'])[1 + g % 4], g % 100, array['t' || (g % 7)], jsonb_build_object('plan', (array['free','pro'])[1 + g % 2]),
       timestamptz '2024-01-01' + g * interval '7 minutes', case when g % 10 = 0 then now() end
from generate_series(1, 60000) g
where not exists (select 1 from playground.index_lab);
create index if not exists index_lab_lower_username_idx on playground.index_lab (lower(username));
create unique index if not exists index_lab_email_key on playground.index_lab (email);
create index if not exists index_lab_org_status_idx on playground.index_lab (org_id, status);
create index if not exists index_lab_live_status_idx on playground.index_lab (status) where deleted_at is null;
create index if not exists index_lab_country_created_idx on playground.index_lab (country, created_at);
create index if not exists index_lab_created_brin on playground.index_lab using brin (created_at);
create index if not exists index_lab_meta_gin on playground.index_lab using gin (meta);
create index if not exists index_lab_tags_gin on playground.index_lab using gin (tags);
create index if not exists index_lab_status_hash on playground.index_lab using hash (status);
create index if not exists index_lab_top_score_idx on playground.index_lab (score) where score >= 90;
create index if not exists index_lab_org_created_idx on playground.index_lab (org_id, created_at desc);
create index if not exists index_lab_deleted_idx on playground.index_lab (deleted_at) where deleted_at is not null;
analyze playground.index_lab;
grant select on playground.index_lab to loupe;
