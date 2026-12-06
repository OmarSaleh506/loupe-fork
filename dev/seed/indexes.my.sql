-- A table with many kinds of index, for the Query Plan Explorer's index notes: functional (8.0.13+), composite, unique,
-- prefix and FULLTEXT. Apply as admin (safe to run again):
--   docker exec -i loupe-dev-mysql mysql -uroot -proot-dev storefront < dev/seed/indexes.my.sql
create table if not exists index_lab (
  id bigint unsigned auto_increment primary key,
  username varchar(40) not null,
  email varchar(80) not null,
  status varchar(12) not null,
  org_id int not null,
  country char(2) not null,
  bio text,
  created_at datetime not null,
  unique key index_lab_email_key (email),
  key index_lab_lower_username_idx ((lower(username))),
  key index_lab_org_status_idx (org_id, status),
  key index_lab_country_created_idx (country, created_at),
  key index_lab_username_prefix_idx (username(8)),
  key index_lab_created_idx (created_at),
  fulltext key index_lab_bio_ft (bio)
);
set session cte_max_recursion_depth = 100000;
insert into index_lab (username, email, status, org_id, country, bio, created_at)
select concat('User', n), concat('user', n, '@example.com'), elt(1 + n % 3, 'active', 'invited', 'suspended'), 1 + n % 40,
       elt(1 + n % 4, 'SA', 'AE', 'EG', 'US'), concat('Bio of user ', n), timestamp '2024-01-01 00:00:00' + interval n * 7 minute
from (with recursive s(n) as (select 1 union all select n + 1 from s where n < 30000) select n from s) g
where not exists (select 1 from index_lab);
analyze table index_lab;
