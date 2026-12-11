-- ============================================================================
-- LearnEra - attendance cleanup
-- Removes attendance rows whose session_date is not one of the course's
-- course_dates. Those rows were created by the older free-text date field,
-- which defaulted to today's date, and made the rosters count sessions that
-- the course never had. Also collapses duplicates and keeps one row per
-- student / course / session. Safe to run more than once.
-- ============================================================================

-- 1. Drop rows recorded on a day the course does not actually run.
delete from public.attendance a
using public.courses c
where a.course_id = c.id
  and coalesce(array_length(c.course_dates, 1), 0) > 0
  and not (a.session_date = any (c.course_dates));

-- 2. Collapse any duplicate rows for the same student / course / session.
delete from public.attendance a
using public.attendance b
where a.ctid > b.ctid
  and a.student_id = b.student_id
  and a.session_date = b.session_date
  and a.course_id is not distinct from b.course_id;

-- 3. Keep it that way: one record per student, course and session. The
--    coordinator's "save" deletes the day first, so this never conflicts.
create unique index if not exists attendance_student_course_date_key
  on public.attendance (student_id, course_id, session_date);

notify pgrst, 'reload schema';
