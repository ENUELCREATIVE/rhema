-- RHEMA · Phase 1 · Foundation
-- Schemas and default privileges. Only the `api` schema is meant to be exposed
-- through the Data API (Project Settings → Data API → Exposed schemas).
--
--   api    views and functions the apps call (exposed)
--   app    user-owned data; reached through api views; RLS owner-only
--   admin  admin accounts, audit log, settings; reached only through
--          security-definer functions that check role + MFA

create schema if not exists api;
create schema if not exists app;
create schema if not exists admin;

-- Nothing is reachable unless granted explicitly below or in later migrations.
revoke all on schema app from public, anon, authenticated;
revoke all on schema admin from public, anon, authenticated;
revoke all on schema api from public;

grant usage on schema api to anon, authenticated, service_role;
-- `authenticated` needs usage on app so security-invoker views in api can read
-- the tables underneath; RLS still limits every row to its owner.
grant usage on schema app to authenticated, service_role;
grant usage on schema admin to service_role;

-- New objects start closed.
alter default privileges in schema app revoke all on tables from public, anon, authenticated;
alter default privileges in schema app revoke all on functions from public, anon, authenticated;
alter default privileges in schema admin revoke all on tables from public, anon, authenticated;
alter default privileges in schema admin revoke all on functions from public, anon, authenticated;
alter default privileges in schema api revoke all on tables from public, anon, authenticated;
alter default privileges in schema api revoke all on functions from public, anon, authenticated;

-- Shared trigger: keep updated_at current.
create or replace function app.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
