-- Content managed from the Admin (Content screen) and read by the app, plus a
-- read-only view of the admin audit log (Activity log screen).
--
-- Additive only: one new table and new functions. Nothing existing is changed
-- or removed. The app's built-in content is copied in by the next migration
-- (20261207171212_content_seed.sql), so the app looks the same until an admin
-- edits something. If the table is empty or unreachable the app keeps using
-- its built-in content.
--
-- kinds:
--   post        a devotional or teaching   data: cat, type, title, series, mins, ref, body[], speaker, video
--   plan        a reading plan             data: title, desc, season, days[[book, chapter]]
--   collection  a verse collection/topic   data: name, ic, group, season, featured, v[[book, chapter, verse]]
--   season      a seasonal feature         data: name, kicker, line, from, to, plan, coll, ic
--   votd        Verse of the Day           id: YYYY-MM-DD   data: ref [book, chapter, verse]
-- Book numbers are 0-based (0 = Genesis), the same as the app.

create table app.content_items (
  kind       text not null check (kind in ('post', 'plan', 'collection', 'season', 'votd')),
  id         text not null check (id ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  data       jsonb not null default '{}'::jsonb
             check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 200000),
  published  boolean not null default true,
  position   int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  primary key (kind, id)
);
create index content_items_published_idx on app.content_items (kind, position) where published;
alter table app.content_items enable row level security;
revoke all on app.content_items from public, anon, authenticated;
create trigger content_items_touch before update on app.content_items
  for each row execute function app.touch_updated_at();

-- ---------- the app: published content only (anyone, signed in or not) ----------
create or replace function api.content_published()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'id', id, 'data', data)
                            order by kind, position, id), '[]'::jsonb)
  from app.content_items
  where published
    and (kind <> 'votd' or id between to_char((now() at time zone 'utc')::date - 2, 'YYYY-MM-DD')
                                  and to_char((now() at time zone 'utc')::date + 2, 'YYYY-MM-DD'));
$$;
revoke all on function api.content_published() from public, anon, authenticated;
grant execute on function api.content_published() to anon, authenticated;

-- ---------- the Admin: everything, drafts included ----------
create or replace function api.admin_content_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform admin.require_role(array['owner', 'admin', 'editor']);
  return (
    select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'id', id, 'data', data, 'published', published,
                                                 'position', position, 'updated_at', updated_at)
                              order by kind, position, id), '[]'::jsonb)
    from app.content_items
  );
end;
$$;
revoke all on function api.admin_content_list() from public, anon, authenticated;
grant execute on function api.admin_content_list() to authenticated;

create or replace function api.admin_content_save(
  p_kind text, p_id text, p_data jsonb, p_published boolean default true, p_position int default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  existed boolean;
begin
  perform admin.require_role(array['owner', 'admin', 'editor']);
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'invalid_data' using errcode = '22023';
  end if;
  if p_kind = 'votd' and (p_id !~ '^\d{4}-\d{2}-\d{2}$' or jsonb_typeof(p_data -> 'ref') <> 'array') then
    raise exception 'invalid_votd' using errcode = '22023';
  end if;
  select true into existed from app.content_items where kind = p_kind and id = p_id;
  insert into app.content_items as c (kind, id, data, published, position, updated_by)
  values (p_kind, p_id, p_data, coalesce(p_published, true), coalesce(p_position, 0), auth.uid())
  on conflict (kind, id) do update
    set data = excluded.data,
        published = excluded.published,
        position = coalesce(p_position, c.position),
        updated_by = excluded.updated_by;
  insert into admin.audit_log (admin_id, action, target, details)
  values (auth.uid(), case when existed then 'content.update' else 'content.create' end, p_kind || ':' || p_id,
          jsonb_build_object('kind', p_kind, 'id', p_id, 'published', coalesce(p_published, true),
                             'title', coalesce(p_data ->> 'title', p_data ->> 'name', p_data ->> 'ref')));
end;
$$;
revoke all on function api.admin_content_save(text, text, jsonb, boolean, int) from public, anon, authenticated;
grant execute on function api.admin_content_save(text, text, jsonb, boolean, int) to authenticated;

-- Deleting keeps a full copy of the item in the audit log, so it can be put back.
create or replace function api.admin_content_delete(p_kind text, p_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  old app.content_items;
begin
  perform admin.require_role(array['owner', 'admin', 'editor']);
  delete from app.content_items where kind = p_kind and id = p_id returning * into old;
  if not found then
    return;
  end if;
  insert into admin.audit_log (admin_id, action, target, details)
  values (auth.uid(), 'content.delete', p_kind || ':' || p_id,
          jsonb_build_object('kind', p_kind, 'id', p_id, 'published', old.published,
                             'title', coalesce(old.data ->> 'title', old.data ->> 'name', old.data ->> 'ref'),
                             'data', old.data));
end;
$$;
revoke all on function api.admin_content_delete(text, text) from public, anon, authenticated;
grant execute on function api.admin_content_delete(text, text) to authenticated;

-- ---------- Activity log: read the audit log (newest first) ----------
create or replace function api.admin_audit_log(p_limit int default 200, p_before timestamptz default null)
returns table (
  id bigint, at timestamptz, admin_email text, action text, target text,
  target_name text, reason text, details jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform admin.require_role(array['owner', 'admin']);
  return query
    select l.id, l.at, coalesce(a.email, u.email::text), l.action, l.target,
           case when l.action like 'user.%' then coalesce(p.display_name, tu.email::text) end,
           l.reason, l.details - 'data'
    from admin.audit_log l
    left join admin.admin_users a on a.user_id = l.admin_id
    left join auth.users u on u.id = l.admin_id
    left join app.profiles p on l.action like 'user.%' and p.user_id::text = l.target
    left join auth.users tu on l.action like 'user.%' and tu.id::text = l.target
    where p_before is null or l.at < p_before
    order by l.at desc, l.id desc
    limit least(greatest(coalesce(p_limit, 200), 1), 500);
end;
$$;
revoke all on function api.admin_audit_log(int, timestamptz) from public, anon, authenticated;
grant execute on function api.admin_audit_log(int, timestamptz) to authenticated;

notify pgrst, 'reload schema';
