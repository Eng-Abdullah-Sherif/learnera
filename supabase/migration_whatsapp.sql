-- ============================================================================
-- LearnEra - migration: WhatsApp number on accounts
-- ----------------------------------------------------------------------------
-- HOW TO RUN
--   Supabase Dashboard -> SQL Editor -> New query -> paste ALL of this file -> Run
--   Safe to run more than once. No row is ever deleted.
--
-- WHY
--   An account gains an optional WhatsApp number. The admin sets it when
--   creating or editing an account, and the course coordinator gets a
--   "WhatsApp" button next to each student's name on the students page.
-- ============================================================================

-- 1) the new profile column --------------------------------------------------
alter table public.profiles add column if not exists whatsapp text;

-- 2) the trigger stores it too, so a brand-new account keeps its number -------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  wanted_role text := coalesce(nullif(meta->>'role', ''), 'student');
begin
  if wanted_role not in ('admin', 'student', 'coordinator', 'instructor') then
    wanted_role := 'student';
  end if;

  insert into public.profiles (id, full_name, email, role, course_id, avatar_url, avatar_position, member_id, whatsapp)
  values (
    new.id,
    coalesce(nullif(meta->>'full_name', ''), split_part(new.email, '@', 1)),
    new.email,
    wanted_role,
    nullif(meta->>'course_id', '')::uuid,
    nullif(meta->>'avatar_url', ''),
    coalesce(nullif(meta->>'avatar_position', ''), '50% 50%'),
    coalesce(nullif(meta->>'member_id', ''), 'USR-' || upper(substring(replace(new.id::text, '-', '') from 1 for 8))),
    nullif(meta->>'whatsapp', '')
  )
  on conflict (id) do update
    set full_name  = excluded.full_name,
        email      = excluded.email,
        role       = excluded.role,
        course_id  = excluded.course_id,
        avatar_url = coalesce(excluded.avatar_url, public.profiles.avatar_url),
        whatsapp   = coalesce(excluded.whatsapp, public.profiles.whatsapp);

  return new;
end;
$$;
-- ============================================================================
