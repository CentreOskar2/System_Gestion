-- ============================================================
-- Versements au forfait (préscolaire, primaire...) : avance puis reste
--
-- BESOIN : un élève de primaire (forfait 400 DH) ne paie que 200 DH ce mois-ci.
-- Jusqu'ici, n'importe quelle somme enregistrée dans student_payments
-- comptait comme mois réglé : l'élève n'apparaissait jamais dans Retards &
-- Impayés et son rond restait vert. Les autres niveaux, eux, gardent la
-- matière en orange tant que le reste n'est pas payé (migration 043).
--
-- MODÈLE (le même que l'avance par matière) :
--   - chaque somme reçue au forfait est une ligne de student_payment_subjects
--     SANS matière (subject_id NULL), à sa date, avec due_amount = forfait
--     attendu ce mois-là. Le mois est réglé quand les versements atteignent
--     due_amount, partiel (orange) sinon ;
--   - student_payments garde son rôle de résumé « mois complet », écrit
--     quand le forfait est atteint (Dashboard, Rapports, Salaires) ;
--   - un forfait payé en une fois (ou au prix réduit, demi-mois) reste une
--     simple ligne student_payments, comme avant.
--
-- SÉCURITÉ : aucune ligne n'est modifiée ; seule la contrainte NOT NULL de
-- subject_id est levée. Tous les paiements déjà enregistrés restent réglés.
-- ============================================================

alter table public.student_payment_subjects
  alter column subject_id drop not null;
