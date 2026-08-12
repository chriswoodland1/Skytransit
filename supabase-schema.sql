create schema if not exists private;
revoke all on schema private from anon, authenticated;

create table if not exists private.skytransit_users (
  email text primary key check (email = lower(email)),
  name text not null check (char_length(name) between 1 and 80),
  password_hash text not null,
  password_salt text not null,
  role text not null default 'beta' check (role in ('beta', 'admin')),
  created_at timestamptz not null default now()
);

revoke all on table private.skytransit_users from anon, authenticated;
create index if not exists skytransit_users_created_at_idx on private.skytransit_users (created_at desc);
