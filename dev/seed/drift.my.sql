-- Schema Drift Explorer fixtures: drift_staging (source) and drift_prod (target), recreated from scratch, with
-- deliberate MySQL-specific differences. Apply as root:
--   docker exec -i loupe-dev-mysql mysql -uroot -proot-dev < dev/seed/drift.my.sql
-- MySQL 8.0.28 copy (for version differences), port 53317:
--   docker run -d --name loupe-drift-my80 -e MYSQL_ROOT_PASSWORD=root-dev -p 53317:3306 mysql:8.0.28
--   docker exec -i loupe-drift-my80 mysql -uroot -proot-dev < dev/seed/drift.my.sql
-- loupe_limited (password loupe-dev) holds SELECT on two drift_prod tables only: MySQL hides everything else from it.
create user if not exists 'loupe'@'%' identified by 'loupe-dev';
create user if not exists 'loupe_limited'@'%' identified by 'loupe-dev';

drop database if exists drift_staging;
create database drift_staging default character set utf8mb4 collate utf8mb4_0900_ai_ci;
use drift_staging;
create table users (
  id bigint unsigned auto_increment primary key,
  email varchar(320) not null,
  username varchar(40) not null,
  status enum('active', 'invited', 'suspended', 'archived') not null default 'active',
  created_at datetime(3) not null default current_timestamp(3),
  updated_at timestamp null default null on update current_timestamp,
  bio text character set utf8mb4 collate utf8mb4_unicode_ci,
  score int unsigned,
  email_domain varchar(255) generated always as (substring_index(email, '@', -1)) virtual,
  unique key users_username_key (username),
  key users_lower_username_idx ((lower(username))),
  key users_email_prefix_idx (email(20)),
  key users_created_idx (created_at desc),
  key users_score_idx (score) invisible
) engine = InnoDB;
create table orders (
  id bigint unsigned auto_increment primary key,
  user_id bigint unsigned not null,
  status varchar(12) not null,
  total decimal(12, 2) not null,
  constraint orders_user_fk foreign key (user_id) references users (id) on delete cascade,
  constraint orders_total_check check (total >= 0),
  constraint orders_status_check check (status in ('new', 'paid', 'shipped'))
) engine = InnoDB;
create table tags (id int primary key, label varchar(40) not null) engine = InnoDB default charset = utf8mb4 collate = utf8mb4_0900_ai_ci;
create table notes (id int primary key, body text) engine = InnoDB;
create table audit_log (id bigint auto_increment primary key, message text not null) engine = InnoDB;
create view order_totals as select user_id, sum(total) as total from orders where status <> 'new' group by user_id;
create view user_list as select id, email from users;

drop database if exists drift_prod;
create database drift_prod default character set utf8mb4 collate utf8mb4_0900_ai_ci;
use drift_prod;
create table old_sessions (token varchar(64) primary key, user_id bigint) engine = InnoDB;
create table notes (id int primary key, body text) engine = MyISAM;
create table tags (id int primary key, label varchar(40) not null) engine = InnoDB default charset = utf8mb4 collate = utf8mb4_unicode_ci;
create table users (
  id bigint auto_increment primary key,
  email varchar(255),
  username varchar(40) not null,
  status enum('active', 'invited', 'suspended') not null default 'invited',
  created_at datetime(3) not null default current_timestamp(3),
  updated_at timestamp null default null,
  bio text collate utf8mb4_0900_ai_ci,
  score int,
  email_domain varchar(255) generated always as (substring_index(email, '@', -1)) stored,
  key users_score_idx (score),
  key users_created_idx (created_at),
  key users_email_prefix_idx (email(10)),
  key lower_username ((lower(username))),
  unique key users_username_key (username)
) engine = InnoDB;
create table orders (
  id bigint unsigned auto_increment primary key,
  user_id bigint not null,
  status varchar(12) not null,
  total decimal(12, 2) not null,
  constraint orders_total_check check (total >= 0)
) engine = InnoDB;
alter table orders add constraint orders_user_fk foreign key (user_id) references users (id) on delete restrict;
create view user_list as select id, email from users;
create view order_totals as select user_id, sum(total) as total from orders group by user_id;

grant select, show view on drift_staging.* to 'loupe'@'%';
grant select, show view on drift_prod.* to 'loupe'@'%';
grant select on drift_prod.users to 'loupe_limited'@'%';
grant select on drift_prod.orders to 'loupe_limited'@'%';
flush privileges;
