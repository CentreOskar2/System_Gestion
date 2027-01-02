-- ============================================================
-- Sécurité de la plateforme + espace professeur (pointage au téléphone)
--
-- PROBLÈME : l'adresse du site va être donnée à tous les professeurs. Or :
--   1. presque toutes les tables étaient ouvertes à « tout utilisateur
--      authentifié » (using (true)). Les permissions des secrétaires ne
--      cachaient que les pages, pas les données ;
--   2. l'inscription libre est activée dans Supabase Auth : n'importe qui
--      pouvait se créer un compte par l'API et devenir « authentifié ».
--
-- CE QUE FAIT CETTE MIGRATION :
--   A. Toutes les tables (et les photos) exigent un compte ACTIF de la table
--      `users`. C'est une politique RESTRICTIVE : elle s'ajoute aux règles
--      existantes sans les remplacer. Rien ne change pour les secrétaires et
--      la direction.
--   B. Seule la direction modifie les comptes, rôles et permissions.
--   C. Espace professeur : un professeur n'a accès à AUCUNE table. Il passe
--      par trois fonctions qui ne connaissent que SES classes, et n'écrit que
--      le pointage du jour. Ni téléphone des parents, ni paiements.
--   D. student_events.created_by : qui a fait chaque pointage ;
--      parents_notified_at : quand l'administration a envoyé le message aux
--      parents. Le professeur n'envoie rien, et ne peut plus changer ce qui
--      est déjà parti.
--
-- À FAIRE AUSSI (Supabase > Authentication > Sign In / Providers) :
--   désactiver « Allow new users to sign up ». Les comptes créés depuis
--   l'application continuent de fonctionner.
--
-- PRÉREQUIS : migrations 046 et 050.
-- Idempotente. À RELANCER après toute migration qui crée une table : la
-- boucle A la protège à son tour. Aucune ligne modifiée ni supprimée.
-- ============================================================

begin;

-- Garde-fou : sans direction active, la suite fermerait la plateforme à tous.
do $$
begin
  if not exists (
    select 1 from public.users where role::text = 'super_admin' and status::text = 'active'
  ) then
    raise exception 'Aucun super admin actif dans public.users : migration annulée.';
  end if;
end $$;

-- ------------------------------------------------------------
-- Comptes des professeurs, séparés de `users` : un professeur n'est jamais
-- confondu avec le personnel, quelle que soit la page ou la règle.
-- Écriture réservée à la fonction serveur teacher-account.
-- ------------------------------------------------------------
create table if not exists public.teacher_accounts (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  teacher_id uuid not null unique references public.teachers (id) on delete cascade,
  login      text not null,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.teacher_accounts enable row level security;
revoke insert, update, delete, truncate on public.teacher_accounts from anon, authenticated;

drop policy if exists teacher_accounts_read on public.teacher_accounts;
create policy teacher_accounts_read on public.teacher_accounts
  for select to authenticated using (true);

-- ------------------------------------------------------------
-- Qui appelle ?
-- ------------------------------------------------------------
create or replace function public.is_active_staff()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.users u
    where u.id = auth.uid() and u.status::text = 'active'
  );
$$;

create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.users u
    where u.id = auth.uid()
      and u.status::text = 'active'
      and u.role::text in ('super_admin', 'admin', 'director')
  );
$$;

-- Professeur connecté, NULL si le compte est coupé ou le professeur parti.
create or replace function public.current_teacher_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select ta.teacher_id
  from public.teacher_accounts ta
  join public.teachers t on t.id = ta.teacher_id
  where ta.user_id = auth.uid() and ta.active and t.status::text = 'active';
$$;

-- ------------------------------------------------------------
-- A. Personnel actif obligatoire, sur toutes les tables
-- ------------------------------------------------------------
do $$
declare
  t record;
begin
  for t in
    select c.relname, c.relrowsecurity
    from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
  loop
    -- Table sans aucune protection : on l'active, en gardant l'accès du personnel.
    if not t.relrowsecurity then
      execute format('alter table public.%I enable row level security', t.relname);
      execute format('drop policy if exists personnel_acces on public.%I', t.relname);
      execute format(
        'create policy personnel_acces on public.%I for all to authenticated using (true) with check (true)',
        t.relname);
    end if;

    execute format('drop policy if exists personnel_actif_seulement on public.%I', t.relname);
    execute format(
      'create policy personnel_actif_seulement on public.%I as restrictive for all to public '
      'using ((select public.is_active_staff())) with check ((select public.is_active_staff()))',
      t.relname);
  end loop;
end $$;

-- Photos : mêmes règles (l'affichage par adresse publique ne change pas).
do $$
begin
  drop policy if exists personnel_actif_seulement on storage.objects;
  create policy personnel_actif_seulement on storage.objects as restrictive
    for all to authenticated
    using ((select public.is_active_staff())) with check ((select public.is_active_staff()));
exception when insufficient_privilege then
  raise warning 'Photos non protégées : droits insuffisants sur storage.objects.';
end $$;

-- ------------------------------------------------------------
-- B. Comptes, rôles et permissions : direction seulement. Sinon une
--    secrétaire pourrait se donner elle-même le rôle super_admin.
-- ------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['users', 'user_permissions', 'user_branches'] loop
    execute format('drop policy if exists direction_ajoute on public.%I', t);
    execute format('drop policy if exists direction_modifie on public.%I', t);
    execute format('drop policy if exists direction_supprime on public.%I', t);
    execute format(
      'create policy direction_ajoute on public.%I as restrictive for insert to authenticated '
      'with check ((select public.is_platform_admin()))', t);
    execute format(
      'create policy direction_modifie on public.%I as restrictive for update to authenticated '
      'using ((select public.is_platform_admin())) with check ((select public.is_platform_admin()))', t);
    execute format(
      'create policy direction_supprime on public.%I as restrictive for delete to authenticated '
      'using ((select public.is_platform_admin()))', t);
  end loop;
end $$;

-- Cette fonction contourne les règles des tables (migration 033) : elle doit
-- donc vérifier elle-même qui l'appelle. Le reste est inchangé.
create or replace function public.next_registration_number()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  y int := extract(year from now())::int;
  n int;
begin
  if not public.is_active_staff() then
    raise exception 'Accès refusé' using errcode = '42501';
  end if;

  insert into public.registration_counters (year, last_number)
  values (y, 999)
  on conflict (year) do nothing;

  update public.registration_counters
     set last_number = last_number + 1
   where year = y
  returning last_number into n;

  return 'REG-' || y || '-' || n;
end;
$$;

-- ------------------------------------------------------------
-- D. Auteur du pointage (NULL : d'avant cette migration), envoi aux parents
-- ------------------------------------------------------------
alter table public.student_events
  add column if not exists created_by uuid default auth.uid(),
  add column if not exists parents_notified_at timestamptz,
  -- Lu par les fonctions des professeurs ci-dessous (voir la migration 052).
  add column if not exists confirmed_at timestamptz;

-- ------------------------------------------------------------
-- C. Espace professeur
-- ------------------------------------------------------------

-- Classes d'un professeur : (groupe, matière). Au forfait et en formation, le
-- groupe entier, sans matière — mêmes règles que la fiche d'absence.
create or replace function public.teacher_class_list(p_teacher uuid)
returns table (group_id uuid, group_name text, level_name text, subject_id uuid, subject_name text)
language sql stable security definer set search_path = '' as $$
  with assigned as (
    select tgs.group_id, tgs.subject_id
    from public.teacher_group_subjects tgs where tgs.teacher_id = p_teacher
    union
    select tg.group_id, null::uuid
    from public.teacher_groups tg where tg.teacher_id = p_teacher
  ),
  resolved as (
    select distinct
      g.id, g.name::text as group_name,
      coalesce(l.name, fl.name)::text as level_name,
      (g.formation_level_id is not null or coalesce(c.has_fixed_price, false)) as whole_group,
      case when g.formation_level_id is not null or coalesce(c.has_fixed_price, false)
        then null else coalesce(a.subject_id, g.subject_id) end as subject_id
    from assigned a
    join public.groups g on g.id = a.group_id and g.status::text = 'active'
    left join public.levels l on l.id = g.level_id
    left join public.cycles c on c.id = l.cycle_id
    left join public.formation_levels fl on fl.id = g.formation_level_id
  )
  select r.id, r.group_name, r.level_name, r.subject_id, s.name::text
  from resolved r
  left join public.subjects s on s.id = r.subject_id
  where r.whole_group or r.subject_id is not null;
$$;

-- Élèves actifs d'une classe.
create or replace function public.teacher_class_roster(p_group uuid, p_subject uuid)
returns table (student_id uuid, first_name text, last_name text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.first_name::text, s.last_name::text
  from public.students s
  where s.status::text = 'active'
    and case when p_subject is null then
      exists (select 1 from public.group_students gs
              where gs.group_id = p_group and gs.student_id = s.id)
      or exists (select 1 from public.student_formations sf
                 where sf.group_id = p_group and sf.student_id = s.id
                   and sf.status::text is distinct from 'inactive')
    else
      exists (select 1 from public.student_group_subjects sgs
              where sgs.group_id = p_group and sgs.student_id = s.id and sgs.subject_id = p_subject)
    end;
$$;

-- Le jour du centre, pas celui du serveur (UTC).
create or replace function public.centre_today()
returns date language sql stable set search_path = '' as $$
  select (now() at time zone 'Africa/Casablanca')::date;
$$;

create or replace function public.teacher_me()
returns table (teacher_id uuid, first_name text, last_name text)
language sql stable security definer set search_path = '' as $$
  select t.id, t.first_name::text, t.last_name::text
  from public.teachers t where t.id = public.current_teacher_id();
$$;

create or replace function public.teacher_classes()
returns table (group_id uuid, group_name text, level_name text, subject_id uuid, subject_name text, student_count bigint)
language sql stable security definer set search_path = '' as $$
  select c.*, (select count(*) from public.teacher_class_roster(c.group_id, c.subject_id))
  from public.teacher_class_list(public.current_teacher_id()) c
  order by c.group_name, c.subject_name;
$$;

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

-- Droits d'appel : rien pour un visiteur non connecté, et les fonctions
-- internes (qui prennent un professeur ou un groupe en paramètre) pour personne.
revoke execute on function
  public.teacher_class_list(uuid), public.teacher_class_roster(uuid, uuid), public.current_teacher_id()
  from public, anon, authenticated;
revoke execute on function
  public.teacher_me(), public.teacher_classes(), public.teacher_class_attendance(uuid, uuid),
  public.teacher_save_attendance(uuid, uuid, date, jsonb), public.next_registration_number()
  from public, anon;
grant execute on function
  public.teacher_me(), public.teacher_classes(), public.teacher_class_attendance(uuid, uuid),
  public.teacher_save_attendance(uuid, uuid, date, jsonb), public.next_registration_number()
  to authenticated;
-- Appelées par les politiques elles-mêmes ; elles ne parlent que de l'appelant.
grant execute on function public.is_active_staff(), public.is_platform_admin() to anon, authenticated;

notify pgrst, 'reload schema';

commit;

-- ------------------------------------------------------------
-- À LIRE : ce que la migration n'a pas pu trancher. Aucune ligne = parfait.
--   « compte inconnu »  : compte de connexion qui n'est ni du personnel ni un
--      professeur. Il n'a plus accès à rien ; à supprimer dans Authentication
--      > Users s'il ne vous dit rien.
--   « vue » / « fonction » : contourne les règles des tables, à examiner.
-- ------------------------------------------------------------
select 'compte inconnu' as a_verifier, au.email::text as nom, au.created_at::text as detail
from auth.users au
where not exists (select 1 from public.users u where u.id = au.id)
  and not exists (select 1 from public.teacher_accounts ta where ta.user_id = au.id)
union all
select 'vue', c.relname::text, 'lit les tables avec les droits du propriétaire'
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and (c.relkind = 'm' or (c.relkind = 'v'
    and not coalesce(c.reloptions::text, '') ~ 'security_invoker=(true|on)'))
union all
select 'fonction', p.proname::text, 'SECURITY DEFINER appelable par un compte connecté'
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.prosecdef
  and p.prorettype <> 'trigger'::regtype
  and has_function_privilege('authenticated', p.oid, 'execute')
  and p.proname not in ('is_active_staff', 'is_platform_admin', 'is_super_admin', 'next_registration_number',
    'teacher_me', 'teacher_classes', 'teacher_class_attendance', 'teacher_save_attendance',
    'teacher_class_grades', 'teacher_save_grades', 'teacher_day_attendance', 'teacher_save_day_attendance');
