-- RHEMA · Phase 1 · Accounts: profiles and settings
-- Every auth user (guest or registered) gets a profile and a settings row.
-- Users can read and edit only their own rows, and only the columns they own.

-- Profiles -------------------------------------------------------------------
create table app.profiles (
  user_id        uuid primary key references auth.users (id) on delete cascade,
  display_name   text check (char_length(display_name) <= 40),
  username       text unique check (username ~ '^[a-z0-9._]{3,30}$'),
  avatar_path    text check (char_length(avatar_path) <= 200),
  timezone       text not null default 'UTC' check (char_length(timezone) between 1 and 64),
  status         text not null default 'active' check (status in ('active', 'suspended', 'deactivated')),
  is_guest       boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  last_active_at timestamptz
);
create index profiles_created_at_idx on app.profiles (created_at);
create index profiles_last_active_idx on app.profiles (last_active_at);

create trigger profiles_touch before update on app.profiles
  for each row execute function app.touch_updated_at();

alter table app.profiles enable row level security;

create policy profiles_select_own on app.profiles
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy profiles_update_own on app.profiles
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Users may change these columns only. status and is_guest are set by the
-- system (triggers) or by admins (audited functions), never by the user.
revoke all on app.profiles from public, anon, authenticated;
grant select on app.profiles to authenticated;
grant update (display_name, username, avatar_path, timezone, last_active_at) on app.profiles to authenticated;

-- Settings -------------------------------------------------------------------
-- One row per user. Each group is a small JSON object; field_updated_at keeps
-- a timestamp per group so devices can merge settings field by field (Phase 2).
create table app.user_settings (
  user_id          uuid primary key references auth.users (id) on delete cascade,
  reader           jsonb not null default '{}'::jsonb,
  audio            jsonb not null default '{}'::jsonb,
  rabbi            jsonb not null default '{}'::jsonb,
  notifications    jsonb not null default '{}'::jsonb,
  prayer           jsonb not null default '{}'::jsonb,
  focus            jsonb not null default '{}'::jsonb,
  position         jsonb not null default '{}'::jsonb,
  field_updated_at jsonb not null default '{}'::jsonb,
  updated_at       timestamptz not null default now(),
  constraint user_settings_objects check (
    jsonb_typeof(reader) = 'object' and jsonb_typeof(audio) = 'object' and jsonb_typeof(rabbi) = 'object'
    and jsonb_typeof(notifications) = 'object' and jsonb_typeof(prayer) = 'object'
    and jsonb_typeof(focus) = 'object' and jsonb_typeof(position) = 'object'
    and jsonb_typeof(field_updated_at) = 'object'),
  constraint user_settings_size check (
    pg_column_size(reader) + pg_column_size(audio) + pg_column_size(rabbi) + pg_column_size(notifications)
    + pg_column_size(prayer) + pg_column_size(focus) + pg_column_size(position) < 16384)
);

create trigger user_settings_touch before update on app.user_settings
  for each row execute function app.touch_updated_at();

alter table app.user_settings enable row level security;

create policy user_settings_select_own on app.user_settings
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy user_settings_update_own on app.user_settings
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on app.user_settings from public, anon, authenticated;
grant select on app.user_settings to authenticated;
grant update (reader, audio, rabbi, notifications, prayer, focus, position, field_updated_at)
  on app.user_settings to authenticated;

-- Create both rows when an auth user is created (guest or registered) -------
create or replace function app.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into app.profiles (user_id, is_guest, display_name)
  values (
    new.id,
    coalesce(new.is_anonymous, false),
    nullif(left(trim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), 40), '')
  )
  on conflict (user_id) do nothing;
  insert into app.user_settings (user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end;
$$;
revoke all on function app.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app.handle_new_user();

-- This is an existing project: give any users created before this migration
-- their profile and settings rows too. Nothing existing is changed.
insert into app.profiles (user_id, is_guest, display_name)
select id,
       coalesce(is_anonymous, false),
       nullif(left(trim(coalesce(raw_user_meta_data ->> 'display_name', '')), 40), '')
from auth.users
on conflict (user_id) do nothing;
insert into app.user_settings (user_id)
select id from auth.users
on conflict (user_id) do nothing;

-- A guest who links an email becomes registered: same user id, same rows.
create or replace function app.handle_user_updated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.is_anonymous is distinct from old.is_anonymous then
    update app.profiles set is_guest = coalesce(new.is_anonymous, false) where user_id = new.id;
  end if;
  return new;
end;
$$;
revoke all on function app.handle_user_updated() from public, anon, authenticated;

create trigger on_auth_user_updated
  after update of is_anonymous on auth.users
  for each row execute function app.handle_user_updated();

-- API: what the apps call ----------------------------------------------------
-- security_invoker views: the caller's privileges and RLS apply.
create view api.my_profile
  with (security_invoker = on) as
  select user_id, display_name, username, avatar_path, timezone, status, is_guest,
         created_at, updated_at, last_active_at
  from app.profiles
  where user_id = (select auth.uid());

revoke all on api.my_profile from public, anon, authenticated;
grant select on api.my_profile to authenticated;
grant update (display_name, username, avatar_path, timezone, last_active_at) on api.my_profile to authenticated;

create view api.my_settings
  with (security_invoker = on) as
  select user_id, reader, audio, rabbi, notifications, prayer, focus, position, field_updated_at, updated_at
  from app.user_settings
  where user_id = (select auth.uid());

revoke all on api.my_settings from public, anon, authenticated;
grant select on api.my_settings to authenticated;
grant update (reader, audio, rabbi, notifications, prayer, focus, position, field_updated_at)
  on api.my_settings to authenticated;

-- Delete my account: removes the auth user; every user table cascades.
create or replace function api.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  delete from auth.users where id = uid;
end;
$$;
revoke all on function api.delete_my_account() from public, anon, authenticated;
grant execute on function api.delete_my_account() to authenticated;
