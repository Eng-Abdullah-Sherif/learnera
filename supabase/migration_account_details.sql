-- ============================================================================
-- LearnEra - migration: account details (password + upload authors)
-- ----------------------------------------------------------------------------
-- HOW TO RUN
--   Supabase Dashboard -> SQL Editor -> New query -> paste ALL of this file -> Run
--   Safe to run more than once. No row is ever deleted.
--
-- WHY
--   The admin "account details" dialog shows three extra things:
--     1) the login password of an account. Supabase Auth stores only a hash and
--        can never return it, so a readable copy is kept in a SEPARATE table
--        (public.account_passwords). It lives outside public.profiles because
--        profiles is readable by the staff of a course - the password table is
--        readable by administrators only.
--     2) how many assignments / files / announcements a staff member uploaded
--        per course. Announcements already carry author_id; course_files and
--        assignments now get the same column.
--
--   LIMITATION: only uploads / passwords recorded from now on are known. Rows
--   created before this migration have no author (and no saved password).
-- ============================================================================

-- 1) readable passwords, admin-only -----------------------------------------
create table if not exists public.account_passwords (
  member_id  text primary key
             references public.profiles (member_id) on update cascade on delete cascade,
  password   text,
  updated_at timestamptz not null default now()
);

alter table public.account_passwords enable row level security;

-- Administrators may read / write; nobody else can touch the table.
drop policy if exists account_passwords_select_admin on public.account_passwords;
create policy account_passwords_select_admin on public.account_passwords
  for select to authenticated using (public.is_admin());

drop policy if exists account_passwords_write_admin on public.account_passwords;
create policy account_passwords_write_admin on public.account_passwords
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- A user keeps their own readable copy in sync when they change their password
-- from the Settings dialog (which talks to Supabase Auth, not to this table).
create or replace function public.update_my_password(new_password text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  me text;
begin
  select member_id into me from public.profiles where id = auth.uid();
  if me is null then
    return;
  end if;

  insert into public.account_passwords (member_id, password, updated_at)
  values (me, nullif(new_password, ''), now())
  on conflict (member_id) do update
    set password = excluded.password, updated_at = now();
end;
$$;

revoke all on function public.update_my_password(text) from public;
grant execute on function public.update_my_password(text) to authenticated;

-- 2) who uploaded a course file / an assignment ------------------------------
alter table public.course_files add column if not exists author_id uuid references auth.users (id) on delete set null;
alter table public.assignments  add column if not exists author_id uuid references auth.users (id) on delete set null;

create index if not exists course_files_author_idx on public.course_files (author_id);
create index if not exists assignments_author_idx  on public.assignments (author_id);
