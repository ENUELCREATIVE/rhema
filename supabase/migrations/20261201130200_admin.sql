-- RHEMA · Phase 1 · Admin accounts, roles, MFA and audit log
-- Admins are normal auth users with a row in admin.admin_users. Nothing in
-- this schema is granted to anon or authenticated: it is reached only through
-- the security-definer functions in api below, which check role AND that the
-- session passed two-factor authentication (aal2). No admin function returns
-- or reads private user content (notes, highlights, prayers, Rabbi chats).

create table admin.admin_users (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  email       text not null,
  role        text not null check (role in ('owner', 'admin', 'analyst', 'editor')),
  invited_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  disabled_at timestamptz
);
alter table admin.admin_users enable row level security;
revoke all on admin.admin_users from public, anon, authenticated;

create table admin.audit_log (
  id       bigint generated always as identity primary key,
  admin_id uuid references auth.users (id) on delete set null,
  action   text not null check (char_length(action) <= 80),
  target   text check (char_length(target) <= 200),
  reason   text check (char_length(reason) <= 500),
  details  jsonb not null default '{}'::jsonb,
  at       timestamptz not null default now()
);
create index audit_log_at_idx on admin.audit_log (at desc);
create index audit_log_admin_idx on admin.audit_log (admin_id, at desc);
alter table admin.audit_log enable row level security;
revoke all on admin.audit_log from public, anon, authenticated;

-- The audit log is insert-only, even for functions running as the owner.
create or replace function admin.audit_log_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_log is insert-only' using errcode = '42501';
end;
$$;
create trigger audit_log_no_update before update or delete on admin.audit_log
  for each row execute function admin.audit_log_immutable();

-- Helpers (not callable by app users) ----------------------------------------
create or replace function admin.current_admin_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select role from admin.admin_users
  where user_id = auth.uid() and disabled_at is null;
$$;
revoke all on function admin.current_admin_role() from public, anon, authenticated;

-- Raises unless the caller is an enabled admin with one of `roles` and the
-- session is at assurance level aal2 (password + authenticator code).
create or replace function admin.require_role(roles text[])
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r text := admin.current_admin_role();
begin
  if r is null or not (r = any (roles)) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' then
    raise exception 'mfa_required' using errcode = '42501';
  end if;
  return r;
end;
$$;
revoke all on function admin.require_role(text[]) from public, anon, authenticated;

-- API for the admin dashboard -------------------------------------------------

-- Who am I as an admin? Lets the dashboard decide whether to ask for the
-- authenticator code. Reveals only the caller's own role.
create or replace function api.admin_me()
returns table (role text, mfa_verified boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select admin.current_admin_role(), coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;
revoke all on function api.admin_me() from public, anon, authenticated;
grant execute on function api.admin_me() to authenticated;

-- Account summaries for the Users screen. Account fields only: no private
-- content exists in this result, and none is reachable from it.
create or replace function api.admin_users_list(
  p_search text default null,
  p_status text default null,
  p_limit  int  default 50,
  p_offset int  default 0
)
returns table (
  user_id uuid, display_name text, username text, email text, status text,
  is_guest boolean, created_at timestamptz, last_active_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform admin.require_role(array['owner', 'admin', 'analyst']);
  return query
    select p.user_id, p.display_name, p.username, u.email::text, p.status,
           p.is_guest, p.created_at, p.last_active_at
    from app.profiles p
    join auth.users u on u.id = p.user_id
    where (p_status is null or p.status = p_status)
      and (p_search is null or p_search = ''
           or p.display_name ilike '%' || p_search || '%'
           or p.username ilike '%' || p_search || '%'
           or u.email ilike '%' || p_search || '%')
    order by p.created_at desc
    limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0);
end;
$$;
revoke all on function api.admin_users_list(text, text, int, int) from public, anon, authenticated;
grant execute on function api.admin_users_list(text, text, int, int) to authenticated;

-- Suspend / reactivate / deactivate an account. Owner and Admin only; audited.
create or replace function api.admin_set_user_status(p_user uuid, p_status text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  old_status text;
begin
  perform admin.require_role(array['owner', 'admin']);
  if p_status not in ('active', 'suspended', 'deactivated') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'reason_required' using errcode = '22023';
  end if;
  select status into old_status from app.profiles where user_id = p_user for update;
  if not found then
    raise exception 'user_not_found' using errcode = 'P0002';
  end if;
  update app.profiles set status = p_status where user_id = p_user;
  insert into admin.audit_log (admin_id, action, target, reason, details)
  values (auth.uid(), 'user.set_status', p_user::text, left(p_reason, 500),
          jsonb_build_object('from', old_status, 'to', p_status));
end;
$$;
revoke all on function api.admin_set_user_status(uuid, text, text) from public, anon, authenticated;
grant execute on function api.admin_set_user_status(uuid, text, text) to authenticated;

-- Ask PostgREST to pick up the new api objects.
notify pgrst, 'reload schema';
