-- ============================================================
-- Pointage : nouveaux motifs (livre, téléphone, blouse, récitation, outils)
--
-- La table student_events a été créée hors de ces migrations : si sa colonne
-- event_type est limitée à une liste fermée (contrainte CHECK ou type enum),
-- les nouveaux motifs seraient refusés à l'enregistrement. Cette migration
-- lève cette limite SI elle existe ; sinon elle ne fait rien. La liste des
-- motifs vit dans l'application (attendanceItems).
--
-- SÉCURITÉ : aucun pointage modifié ni supprimé. Peut être relancée.
-- ============================================================
do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    join pg_attribute att on att.attrelid = con.conrelid and att.attname = 'event_type'
    where con.conrelid = 'public.student_events'::regclass
      and con.contype = 'c'
      and con.conkey = array[att.attnum]
  loop
    execute format('alter table public.student_events drop constraint %I', c.conname);
  end loop;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'student_events'
      and column_name = 'event_type' and data_type = 'USER-DEFINED'
  ) then
    alter table public.student_events alter column event_type drop default;
    alter table public.student_events alter column event_type type text using event_type::text;
  end if;
end
$$;
