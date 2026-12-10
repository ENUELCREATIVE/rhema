-- Usage counts for the Admin's Engagement screen.
--
-- The app sends COUNTS only (never notes, highlights, prayer text or which
-- verses were saved): chapters marked read per book, plan days ticked, badges
-- unlocked, Listen taps and listening seconds, prayer sessions and minutes,
-- Discover topic taps, Verse of the Day shares and saves. One row per user,
-- day, kind and key. Admins only ever see totals (api.admin_engagement).
-- Additive only: one new table and two new functions.

create table analytics.usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day     date not null,
  kind    text not null check (kind in ('chapter', 'plan_day', 'badge', 'listen', 'audio_sec', 'prayer', 'prayer_min', 'topic', 'votd')),
  key     text not null default '' check (char_length(key) <= 40),
  n       int  not null default 0 check (n >= 0),
  primary key (user_id, day, kind, key)
);
create index usage_day_idx on analytics.usage (day, kind);
alter table analytics.usage enable row level security;
revoke all on analytics.usage from public, anon, authenticated;

-- The app sends a batch: [{ "day": "2026-12-09", "kind": "chapter", "key": "42", "n": 1 }, ...].
-- Days may be up to 7 days old (counts kept offline), never in the future
-- beyond the next calendar day (time zones). Each kind has a daily ceiling so
-- a faulty or tampered client can't skew the totals much. A chapter marked
-- unread sends n = -1.
create or replace function api.record_usage(p_events jsonb)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  today date := (now() at time zone 'utc')::date;
  e jsonb;
  d date;
  k text;
  ky text;
  amt int;
  cap int;
  saved int := 0;
begin
  if uid is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  if p_events is null or jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 200 then
    raise exception 'invalid_events' using errcode = '22023';
  end if;
  for e in select * from jsonb_array_elements(p_events) loop
    begin
      if coalesce(e ->> 'day', '') !~ '^\d{4}-\d{2}-\d{2}$' then
        continue;
      end if;
      d := (e ->> 'day')::date;
      k := e ->> 'kind';
      ky := left(coalesce(e ->> 'key', ''), 40);
      amt := (e ->> 'n')::int;
    exception when others then
      continue;
    end;
    if d is null or d < today - 7 or d > today + 1 or amt is null or amt = 0 then
      continue;
    end if;
    cap := case k
      when 'chapter' then 300 when 'plan_day' then 300 when 'badge' then 50
      when 'listen' then 200 when 'audio_sec' then 86400
      when 'prayer' then 50 when 'prayer_min' then 1440
      when 'topic' then 500 when 'votd' then 50 else null end;
    if cap is null then
      continue;
    end if;
    if amt < 0 and k <> 'chapter' then
      continue;
    end if;
    insert into analytics.usage as u (user_id, day, kind, key, n)
    values (uid, d, k, ky, least(greatest(amt, 0), cap))
    on conflict (user_id, day, kind, key) do update
      set n = least(greatest(u.n + amt, 0), cap);
    saved := saved + 1;
  end loop;
  return saved;
end;
$$;
revoke all on function api.record_usage(jsonb) from public, anon, authenticated;
grant execute on function api.record_usage(jsonb) to authenticated;

-- Totals for the Engagement screen: per-day series, range totals, top topics,
-- most-read books and current reading streaks. No user ids or per-user rows.
create or replace function api.admin_engagement(p_days int default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  days int := least(greatest(coalesce(p_days, 30), 1), 365);
  today date := (now() at time zone 'utc')::date;
  first_day date := today - (least(greatest(coalesce(p_days, 30), 1), 365) - 1);
  result jsonb;
begin
  perform admin.require_role(array['owner', 'admin', 'analyst']);
  with r as (
    select * from analytics.usage where day between first_day and today
  ),
  series as (
    select g.day::date as day,
           coalesce(sum(r.n) filter (where r.kind = 'chapter'), 0) as chapters,
           coalesce(sum(r.n) filter (where r.kind = 'prayer'), 0) as prayers,
           coalesce(sum(r.n) filter (where r.kind = 'prayer_min'), 0) as prayer_min,
           coalesce(sum(r.n) filter (where r.kind = 'audio_sec'), 0) as audio_sec
    from generate_series(first_day, today, interval '1 day') g(day)
    left join r on r.day = g.day::date
    group by g.day
  ),
  -- Current streak per reader: consecutive days with a chapter marked read,
  -- ending today or yesterday (the same rule as the app).
  read_days as (
    select distinct user_id, day from analytics.usage
    where kind = 'chapter' and n > 0 and day > today - 400
  ),
  runs as (
    select user_id, day, day - (row_number() over (partition by user_id order by day))::int as grp
    from read_days
  ),
  streaks as (
    select user_id, count(*) as len, max(day) as last_day
    from runs group by user_id, grp
  ),
  current_streaks as (
    select len from streaks where last_day >= today - 1
  )
  select jsonb_build_object(
    'generated_at', now(),
    'today', today,
    'days', days,
    'series', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'chapters', chapters, 'prayers', prayers,
                                                           'prayer_min', prayer_min, 'audio_sec', audio_sec) order by day), '[]'::jsonb) from series),
    'totals', (select jsonb_build_object(
        'chapters', coalesce(sum(n) filter (where kind = 'chapter'), 0),
        'plan_days', coalesce(sum(n) filter (where kind = 'plan_day'), 0),
        'badges', coalesce(sum(n) filter (where kind = 'badge'), 0),
        'listens', coalesce(sum(n) filter (where kind = 'listen'), 0),
        'audio_sec', coalesce(sum(n) filter (where kind = 'audio_sec'), 0),
        'prayers', coalesce(sum(n) filter (where kind = 'prayer'), 0),
        'prayer_min', coalesce(sum(n) filter (where kind = 'prayer_min'), 0),
        'topics', coalesce(sum(n) filter (where kind = 'topic'), 0),
        'votd', coalesce(sum(n) filter (where kind = 'votd'), 0),
        'readers', count(distinct user_id) filter (where kind = 'chapter' and n > 0)) from r),
    'topics', (select coalesce(jsonb_agg(jsonb_build_object('id', key, 'n', t) order by t desc), '[]'::jsonb)
               from (select key, sum(n) t from r where kind = 'topic' group by key having sum(n) > 0 order by t desc limit 10) x),
    'books', (select coalesce(jsonb_agg(jsonb_build_object('book', key::int, 'n', t) order by t desc), '[]'::jsonb)
              from (select key, sum(n) t from r where kind = 'chapter' and key ~ '^\d{1,2}$' group by key having sum(n) > 0 order by t desc limit 8) x),
    'streaks', (select jsonb_build_object(
        '1-2', count(*) filter (where len between 1 and 2),
        '3-6', count(*) filter (where len between 3 and 6),
        '7-13', count(*) filter (where len between 7 and 13),
        '14-29', count(*) filter (where len between 14 and 29),
        '30+', count(*) filter (where len >= 30)) from current_streaks)
  ) into result;
  return result;
end;
$$;
revoke all on function api.admin_engagement(int) from public, anon, authenticated;
grant execute on function api.admin_engagement(int) to authenticated;

notify pgrst, 'reload schema';
