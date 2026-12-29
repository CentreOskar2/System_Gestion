-- ============================================================
-- Pointages : liste à traiter par l'administration
--
-- DEMANDE (29/12) : ce qu'un professeur pointe arrive automatiquement dans une
-- liste. La secrétaire envoie le message WhatsApp si elle le juge utile, et
-- clique sur « Confirmer » : le pointage quitte la liste pour l'historique.
-- Sans confirmation au bout de 48 h, il en sort tout seul. Ce délai est calculé
-- à l'affichage à partir de created_at : aucune tâche planifiée, et confirmed_at
-- reste vide, ce qui distingue « confirmé par Sara » de « passé tout seul ».
--
--   A. student_events : qui a confirmé, qui a envoyé le message ;
--   B. user_permissions.attendance : la page Pointages a sa propre permission.
--      Au premier passage, ceux qui ont « Étudiants » (et voyaient donc déjà la
--      page) la reçoivent : sinon plus personne ne verrait la liste ;
--   C. un professeur ne change plus un pointage déjà confirmé.
--
-- PRÉREQUIS : migration 051. À exécuter AVANT de mettre le site à jour.
-- Idempotente : relancée, elle ne redonne pas une permission retirée.
-- ============================================================

begin;

-- A.
alter table public.student_events
  add column if not exists confirmed_at timestamptz,
  add column if not exists confirmed_by uuid,
  add column if not exists parents_notified_by uuid;

-- La liste relit sans cesse les seuls pointages récents.
create index if not exists student_events_created_at_idx on public.student_events (created_at);

-- B.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'user_permissions' and column_name = 'attendance'
  ) then
    alter table public.user_permissions add column attendance boolean not null default false;
    update public.user_permissions set attendance = coalesce(students, false);
  end if;
end $$;

-- C. Mêmes fonctions que la migration 051, avec la condition confirmed_at.
create or replace function public.teacher_class_attendance(p_group uuid, p_subject uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_teacher uuid := public.current_teacher_id();
  v_today date := public.centre_today();
begin
  if v_teacher is null or not exists (
    select 1 from public.teacher_class_list(v_teacher) c
    where c.group_id = p_group and c.subject_id is not distinct from p_subject
  ) then
    raise exception 'Cette classe ne vous est pas affectée.' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'date', v_today::text,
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
            -- envoyé aux parents ni confirmé.
            'mine', e.created_by is not distinct from auth.uid()
              and e.parents_notified_at is null and e.confirmed_at is null))
          from public.student_events e
          where e.student_id = r.student_id
            and e.group_id = p_group
            and e.subject_id is not distinct from p_subject
            and e.event_date::text = v_today::text
        ), '[]'::jsonb)
      ) order by r.last_name, r.first_name)
      from public.teacher_class_roster(p_group, p_subject) r
    ), '[]'::jsonb)
  );
end;
$$;

-- Enregistre le pointage du jour pour les élèves de p_entries :
--   [{ "student_id": "...", "events": [{ "type": "absence", "detail": "" }] }]
-- Pour chacun, la liste remplace ce que CE professeur avait pointé
-- aujourd'hui. Ce que l'administration a saisi, envoyé aux parents ou confirmé
-- n'est jamais touché.
-- p_date : jour affiché à l'écran, refusé s'il n'est plus celui du centre.
create or replace function public.teacher_save_attendance(
  p_group uuid, p_subject uuid, p_date date, p_entries jsonb
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_teacher uuid := public.current_teacher_id();
  v_today date := public.centre_today();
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
  if p_date is distinct from v_today then
    raise exception 'Seul le pointage du jour peut être enregistré. Rouvrez la classe, ou contactez l''administration.'
      using errcode = '22023';
  end if;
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
      and e.event_date::text = v_today::text
      and e.created_by = auth.uid()
      and e.parents_notified_at is null
      and e.confirmed_at is null;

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
      select v_student, p_group, p_subject, v_today, v_type,
        nullif(left(btrim(coalesce(v_event ->> 'detail', '')), 300), ''), now(), auth.uid()
      -- Déjà saisi, envoyé ou confirmé par l'administration : pas de doublon.
      where not exists (
        select 1 from public.student_events e
        where e.student_id = v_student
          and e.group_id = p_group
          and e.subject_id is not distinct from p_subject
          and e.event_date::text = v_today::text
          and e.event_type::text = v_type
      );
    end loop;
  end loop;
end;
$$;

notify pgrst, 'reload schema';

commit;
