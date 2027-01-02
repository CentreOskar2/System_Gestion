-- ============================================================
-- Notes saisies par les professeurs depuis leur espace
--
-- DEMANDE (02/01) : trois notes sur 20 par semestre, pour chaque classe qui a
-- une matière (collège, lycée). Le primaire, au forfait et donc sans matière,
-- viendra plus tard ; les formations n'ont pas de notes. Le professeur peut
-- corriger une note après l'avoir enregistrée : l'administration voit qui l'a
-- changée, quand, et la valeur d'avant.
--
--   A. student_grades : année scolaire, numéro de la note (1 à 3), auteur et
--      dernière modification. Une note effacée garde sa ligne (value vide)
--      pour que la trace reste. Les notes d'avant n'ont pas de numéro : elles
--      ne sont pas modifiées ;
--   B. les fonctions des professeurs, qui ne connaissent que leurs classes.
--
-- PRÉREQUIS : migration 051. À exécuter AVANT de mettre le site à jour.
-- Idempotente.
-- ============================================================

begin;

-- A.
alter table public.student_grades
  add column if not exists school_year text,
  add column if not exists slot smallint,
  add column if not exists created_by uuid,
  add column if not exists updated_by uuid,
  add column if not exists updated_at timestamptz,
  add column if not exists previous_value numeric;
alter table public.student_grades alter column value drop not null;

alter table public.student_grades drop constraint if exists student_grades_slot_check;
alter table public.student_grades add constraint student_grades_slot_check check (
  slot is null
  or (slot between 1 and 3 and school_year is not null and session is not null
      and session::text in ('S1', 'S2') and (value is null or value between 0 and 20))
);

-- Une seule « note 1 » par élève, matière et semestre. Les notes d'avant, sans
-- numéro, ne sont pas concernées (NULL est toujours distinct).
create unique index if not exists student_grades_slot_key
  on public.student_grades (student_id, subject_id, school_year, session, slot);

-- Auteur et dernier changement, que la note vienne d'un professeur ou de
-- l'administration.
create or replace function public.student_grades_trace()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.updated_by := null;
    new.updated_at := null;
    new.previous_value := null;
  else
    new.created_by := old.created_by;
    if new.value is distinct from old.value then
      new.updated_by := auth.uid();
      new.updated_at := now();
      new.previous_value := old.value;
    else
      new.updated_by := old.updated_by;
      new.updated_at := old.updated_at;
      new.previous_value := old.previous_value;
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.student_grades_trace() from public, anon, authenticated;
drop trigger if exists student_grades_trace on public.student_grades;
create trigger student_grades_trace before insert or update on public.student_grades
  for each row execute function public.student_grades_trace();

-- B.
-- Année scolaire du centre, de septembre à août : « 2026-2027 ».
create or replace function public.centre_school_year()
returns text language sql stable set search_path = '' as $$
  select y || '-' || (y + 1)
  from (select extract(year from public.centre_today() - interval '8 months')::int as y) s;
$$;

-- Notes de l'année pour une classe. Un groupe au forfait ou de formation est
-- une classe sans matière (teacher_class_list) : il est donc refusé.
create or replace function public.teacher_class_grades(p_group uuid, p_subject uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_year text := public.centre_school_year();
begin
  if not exists (
    select 1 from public.teacher_class_list(public.current_teacher_id()) c
    where c.group_id = p_group and c.subject_id = p_subject
  ) then
    raise exception 'Cette classe ne vous est pas affectée, ou n''a pas de notes.' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'year', v_year,
    -- Semestre proposé à l'ouverture : septembre à janvier, le premier.
    'session', case when extract(month from public.centre_today()) in (9, 10, 11, 12, 1) then 'S1' else 'S2' end,
    'students', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.student_id,
        'first_name', r.first_name,
        'last_name', r.last_name,
        'grades', coalesce((
          select jsonb_agg(jsonb_build_object('session', e.session::text, 'slot', e.slot, 'value', e.value))
          from public.student_grades e
          where e.student_id = r.student_id
            and e.subject_id = p_subject
            and e.school_year = v_year
            and e.slot is not null
            and e.value is not null
        ), '[]'::jsonb)
      ) order by r.last_name, r.first_name)
      from public.teacher_class_roster(p_group, p_subject) r
    ), '[]'::jsonb)
  );
end;
$$;

-- Enregistre les notes changées de p_entries :
--   [{ "student_id": "...", "session": "S1", "slot": 1, "value": 14.5, "was": 12 }]
-- value vide : la note est effacée. was : la note que le professeur avait à
-- l'écran ; si elle a changé depuis, rien n'est enregistré.
create or replace function public.teacher_save_grades(
  p_group uuid, p_subject uuid, p_year text, p_entries jsonb
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_entry jsonb;
  v_student uuid;
  v_session text;
  v_slot smallint;
  v_value numeric;
  v_now numeric;
begin
  if not exists (
    select 1 from public.teacher_class_list(public.current_teacher_id()) c
    where c.group_id = p_group and c.subject_id = p_subject
  ) then
    raise exception 'Cette classe ne vous est pas affectée, ou n''a pas de notes.' using errcode = '42501';
  end if;
  if p_year is distinct from public.centre_school_year() then
    raise exception 'L''année scolaire a changé. Rouvrez la classe.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) > 2000 then
    raise exception 'Notes invalides.' using errcode = '22023';
  end if;

  for v_entry in select value from jsonb_array_elements(p_entries) loop
    v_student := (v_entry ->> 'student_id')::uuid;
    v_session := v_entry ->> 'session';
    v_slot := (v_entry ->> 'slot')::smallint;
    v_value := round((v_entry ->> 'value')::numeric, 2);

    if not exists (
      select 1 from public.teacher_class_roster(p_group, p_subject) r where r.student_id = v_student
    ) then
      raise exception 'Un élève ne fait plus partie de cette classe. Rouvrez la classe.' using errcode = '42501';
    end if;
    if v_session is null or v_session not in ('S1', 'S2') or v_slot is null or v_slot not between 1 and 3 then
      raise exception 'Semestre ou numéro de note invalide.' using errcode = '22023';
    end if;
    if v_value is not null and not (v_value between 0 and 20) then
      raise exception 'Une note doit être entre 0 et 20.' using errcode = '22023';
    end if;

    v_now := null;
    select e.value into v_now from public.student_grades e
    where e.student_id = v_student and e.subject_id = p_subject and e.school_year = p_year
      and e.session::text = v_session and e.slot = v_slot
    for update;
    if v_now is distinct from (v_entry ->> 'was')::numeric then
      raise exception 'Une note a été changée entre-temps. Vérifiez vos notes puis enregistrez de nouveau.'
        using errcode = '22023';
    end if;

    insert into public.student_grades
      (student_id, subject_id, school_year, session, slot, value, grade_date, created_at)
    values (v_student, p_subject, p_year, v_session, v_slot, v_value, public.centre_today(), now())
    on conflict (student_id, subject_id, school_year, session, slot)
    do update set value = excluded.value;
  end loop;
end;
$$;

revoke execute on function
  public.centre_school_year(), public.teacher_class_grades(uuid, uuid),
  public.teacher_save_grades(uuid, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.teacher_class_grades(uuid, uuid), public.teacher_save_grades(uuid, uuid, text, jsonb)
  to authenticated;

notify pgrst, 'reload schema';

commit;
