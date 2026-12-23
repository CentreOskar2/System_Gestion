-- ============================================================
-- Bulletins des professeurs : détail figé à la validation, date de départ
--
-- BESOIN :
--   1. Un bulletin validé ne doit plus JAMAIS bouger. Seul le montant était
--      figé (teacher_salaries.amount) ; le détail (groupes, élèves, taux) était
--      recalculé à chaque ouverture : payé 3000 DH en octobre, le professeur
--      pouvait se retrouver avec un bulletin de 2500 DH plus tard.
--   2. Un professeur parti doit garder ses bulletins sur les mois où il a
--      travaillé, et ne plus apparaître sur les mois suivants.
--
-- MODÈLE :
--   - teacher_salaries.details : copie complète du bulletin, écrite à la
--     validation et relue telle quelle. NULL pour les salaires validés avant
--     cette migration (leur détail d'époque n'a pas été conservé) ;
--   - teachers.departure_date : dernier jour de travail, NULL tant que le
--     professeur est en poste. L'arrivée est déjà connue (hire_date).
--
-- SÉCURITÉ : deux colonnes facultatives, aucune ligne modifiée.
-- Idempotente : peut être relancée sans effet.
-- ============================================================

alter table public.teacher_salaries
  add column if not exists details jsonb;

alter table public.teachers
  add column if not exists departure_date date;

-- L'API relit la structure des tables tout de suite.
notify pgrst, 'reload schema';
