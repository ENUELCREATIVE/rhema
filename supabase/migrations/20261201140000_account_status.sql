-- RHEMA · Phase 1 · Account status for the signed-in user
-- Lets the app ask about ITS OWN account only: whether a password is set (an
-- account confirmed through an email link may have none yet) and whether the
-- email is confirmed. Never reveals the password itself or anything about
-- other users.

create or replace function api.my_account_status()
returns table (has_password boolean, email_confirmed boolean, is_guest boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(u.encrypted_password, '') <> '',
         u.email_confirmed_at is not null,
         coalesce(u.is_anonymous, false)
  from auth.users u
  where u.id = auth.uid();
$$;

revoke all on function api.my_account_status() from public, anon, authenticated;
grant execute on function api.my_account_status() to authenticated;

notify pgrst, 'reload schema';
