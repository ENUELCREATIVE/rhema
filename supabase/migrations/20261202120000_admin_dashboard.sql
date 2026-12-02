-- RHEMA · Admin dashboard, stage 2: real accounts and activity
--
-- 1. analytics.user_days: which user opened RHEMA on which day (UTC). Nothing
--    about what they did: no notes, highlights, prayers or Rabbi text.
-- 2. api.record_activity(): the app calls it (at most about once a day per
--    device) to add today's row and refresh profiles.last_active_at.
-- 3. api.admin_dashboard(): one call returns what the Overview, Users and
--    user profile screens need. Owner/Admin/Analyst with two-step sign-in
--    (aal2) only. Account facts and activity days only; no private content.

create schema if not exists analytics;
revoke all on schema analytics from public, anon, authenticated;
grant usage on schema analytics to service_role;
alter default privileges in schema analytics revoke all on tables from public, anon, authenticated;
alter default privileges in schema analytics revoke all on functions from public, anon, authenticated;

create table analytics.user_days (
  user_id uuid not null references auth.users (id) on delete cascade,
  day     date not null,
  primary key (user_id, day)
);
create index user_days_day_idx on analytics.user_days (day);
alter table analytics.user_days enable row level security;
revoke all on analytics.user_days from public, anon, authenticated;

-- Called by the app (guests included). Safe to call often: one row per day,
-- and last_active_at is written at most every 10 minutes.
create or replace function api.record_activity()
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
  insert into analytics.user_days (user_id, day)
  values (uid, (now() at time zone 'utc')::date)
  on conflict do nothing;
  update app.profiles
     set last_active_at = now()
   where user_id = uid
     and (last_active_at is null or last_active_at < now() - interval '10 minutes');
end;
$$;
revoke all on function api.record_activity() from public, anon, authenticated;
grant execute on function api.record_activity() to authenticated;

-- Everything the dashboard's Overview and Users screens need, in one call.
-- p_days: how many days of activity history to include (1–365).
create or replace function api.admin_dashboard(p_days int default 180)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  days int := least(greatest(coalesce(p_days, 180), 1), 365);
  today date := (now() at time zone 'utc')::date;
  result jsonb;
  user_limit constant int := 2000;
begin
  perform admin.require_role(array['owner', 'admin', 'analyst']);

  with base as (
    select p.user_id, p.display_name, p.username, p.status, p.is_guest,
           p.created_at, p.last_active_at,
           u.email::text as email,
           u.email_confirmed_at is not null as verified
    from app.profiles p
    join auth.users u on u.id = p.user_id
  ),
  listed as (
    select * from base order by created_at desc limit user_limit
  ),
  acts as (
    select d.user_id, array_agg(today - d.day order by d.day desc) as act
    from analytics.user_days d
    where d.day > today - days and d.user_id in (select user_id from listed)
    group by d.user_id
  ),
  devices as (
    select distinct on (s.user_id) s.user_id,
           case when s.user_agent ilike '%android%' then 'Android phone'
                when s.user_agent ilike '%iphone%' or s.user_agent ilike '%ipad%' then 'iPhone or iPad'
                when s.user_agent is null then null
                else 'Computer' end as device
    from auth.sessions s
    where s.user_id in (select user_id from listed)
    order by s.user_id, coalesce(s.refreshed_at, s.updated_at, s.created_at) desc
  )
  select jsonb_build_object(
    'generated_at', now(),
    'today', today,
    'days', days,
    'truncated', (select count(*) from base) > user_limit,
    'totals', jsonb_build_object(
      'users', (select count(*) from base),
      'registered', (select count(*) from base where not is_guest),
      'guests', (select count(*) from base where is_guest),
      'verified', (select count(*) from base where verified and not is_guest),
      'suspended', (select count(*) from base where status <> 'active')
    ),
    'users', coalesce((
      select jsonb_agg(jsonb_build_object(
        'uid', l.user_id,
        'name', coalesce(nullif(l.display_name, ''), case when l.is_guest then 'Guest' else split_part(l.email, '@', 1) end),
        'username', l.username,
        'email', case when l.is_guest then '' else l.email end,
        'status', l.status,
        'is_guest', l.is_guest,
        'verified', l.verified,
        'created_at', l.created_at,
        'last_active_at', l.last_active_at,
        'device', dv.device,
        'act', coalesce(a.act, '{}'::int[])
      ) order by l.created_at desc)
      from listed l
      left join acts a on a.user_id = l.user_id
      left join devices dv on dv.user_id = l.user_id
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;
revoke all on function api.admin_dashboard(int) from public, anon, authenticated;
grant execute on function api.admin_dashboard(int) to authenticated;

notify pgrst, 'reload schema';
