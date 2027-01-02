-- ============================================================
-- Pointage des professeurs : choix de la date
--
-- DEMANDE (02/01) : le professeur choisit la date, puis pointe. Avant, seul le
-- jour même était possible.
--
-- Jours acceptés : du début de l'année scolaire (1er septembre) à aujourd'hui,
-- jamais un jour à venir. Dans la page Pointages, un pointage saisi en retard
-- arrive dans la liste à traiter comme les autres : les 48 h comptent depuis sa
-- saisie. Passé ces 48 h il est dans l'historique, et le professeur ne peut
-- plus le changer.
--
-- Les fonctions du jour même (migrations 051 et 052) ne changent pas.
-- PRÉREQUIS : migrations 051 et 052. Idempotente.
-- ============================================================

begin;

create or replace function public.check_attendance_day(p_date date)
returns void language plpgsql stable set search_path = '' as $$
declare
  v_today date := public.centre_today();
  v_first date := make_date(extract(year from v_today - interval '8 months')::int, 9, 1);
begin
  if p_date is null or p_date > v_today or p_date < v_first then
    raise exception 'Choisissez un jour entre le % et aujourd''hui.', to_char(v_first, 'DD/MM/YYYY')
      using errcode = '22023';
  end if;
end;
$$;

-- Comme teacher_class_attendance, pour le jour choisi.
create or replace function public.teacher_day_attendance(p_group uuid, p_subject uuid, p_date date)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_teacher uuid := public.current_teacher_id();
begin
  if v_teacher is null or not exists (
    select 1 from public.teacher_class_list(v_teacher) c
    where c.group_id = p_group and c.subject_id is not distinct from p_subject
  ) then
    raise exception 'Cette classe ne vous est pas affectée.' using errcode = '42501';
  end if;

  perform public.check_attendance_day(p_date);

  return jsonb_build_object(
    'date', p_date::text,
    'students', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.student_id,
        'first_name', r.first_name,
        'last_name', r.last_name,
        'events', coalesce((
          select jsonb_agg(jsonb_build_object(
            'type', e.event_type::text,
            'detail', coalesce(e.detail::text, ''),
            -- Modifiable par lui : le sien, tant que l'administration ne l'a ni
            -- envoyé aux parents ni confirmé, et avant l'historique (48 h).
            'mine', e.created_by is not distinct from auth.uid()
              and e.parents_notified_at is null and e.confirmed_at is null
              and e.created_at > now() - interval '48 hours'))
          from public.student_events e
          where e.student_id = r.student_id
            and e.group_id = p_group
            and e.subject_id is not distinct from p_subject
            and e.event_date::text = p_date::text
        ), '[]'::jsonb)
      ) order by r.last_name, r.first_name)
      from public.teacher_class_roster(p_group, p_subject) r
    ), '[]'::jsonb)
  );
end;
$$;

-- Comme teacher_save_attendance, pour le jour choisi : pour chaque élève de
-- p_entries, la liste remplace ce que CE professeur avait pointé ce jour-là.
create or replace function public.teacher_save_day_attendance(
  p_group uuid, p_subject uuid, p_date date, p_entries jsonb
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_teacher uuid := public.current_teacher_id();
  v_entry jsonb;
  v_event jsonb;
  v_student uuid;
  v_type text;
begin
  if v_teacher is null or not exists (
    select 1 from public.teacher_class_list(v_teacher) c
    where c.group_id = p_group and c.subject_id is not distinct from p_subject
  ) then
    raise exception 'Cette classe ne vous est pas affectée.' using errcode = '42501';
  end if;
  perform public.check_attendance_day(p_date);
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) > 300 then
    raise exception 'Pointage invalide.' using errcode = '22023';
  end if;

  -- Deux envois simultanés de la même classe passent l'un après l'autre.
  perform pg_advisory_xact_lock(hashtextextended(p_group::text || coalesce(p_subject::text, ''), 0));

  for v_entry in select value from jsonb_array_elements(p_entries) loop
    v_student := (v_entry ->> 'student_id')::uuid;
    if not exists (
      select 1 from public.teacher_class_roster(p_group, p_subject) r where r.student_id = v_student
    ) then
      raise exception 'Un élève ne fait plus partie de cette classe. Rouvrez la classe.' using errcode = '42501';
    end if;

    delete from public.student_events e
    where e.student_id = v_student
      and e.group_id = p_group
      and e.subject_id is not distinct from p_subject
      and e.event_date::text = p_date::text
      and e.created_by = auth.uid()
      and e.parents_notified_at is null
      and e.confirmed_at is null
      and e.created_at > now() - interval '48 hours';

    for v_event in select value from jsonb_array_elements(coalesce(v_entry -> 'events', '[]'::jsonb)) loop
      v_type := v_event ->> 'type';
      if v_type is null or v_type not in (
        'retard', 'exercice', 'livre', 'cahier', 'betise',
        'absence', 'telephone', 'blouse', 'recitation', 'outils'
      ) then
        raise exception 'Motif de pointage inconnu.' using errcode = '22023';
      end if;

      insert into public.student_events
        (student_id, group_id, subject_id, event_date, event_type, detail, created_at, created_by)
      select v_student, p_group, p_subject, p_date, v_type,
        nullif(left(btrim(coalesce(v_event ->> 'detail', '')), 300), ''), now(), auth.uid()
      -- Déjà saisi ou traité par l'administration, ou dans l'historique : pas de
      -- doublon.
      where not exists (
        select 1 from public.student_events e
        where e.student_id = v_student
          and e.group_id = p_group
          and e.subject_id is not distinct from p_subject
          and e.event_date::text = p_date::text
          and e.event_type::text = v_type
      );
    end loop;
  end loop;
end;
$$;

revoke execute on function
  public.check_attendance_day(date), public.teacher_day_attendance(uuid, uuid, date),
  public.teacher_save_day_attendance(uuid, uuid, date, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.teacher_day_attendance(uuid, uuid, date), public.teacher_save_day_attendance(uuid, uuid, date, jsonb)
  to authenticated;

notify pgrst, 'reload schema';

commit;
