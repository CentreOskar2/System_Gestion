-- ============================================================
-- Frais d'inscription : exonération et remboursement
--
-- BESOIN :
--   1) certains élèves ne paient pas les frais d'inscription (exonérés) :
--      ils ne doivent plus apparaître comme « non soldés » ;
--   2) un élève qui quitte le centre peut être remboursé de ses frais
--      d'inscription (en tout ou en partie).
--
-- MODÈLE :
--   - registration_fees.exempt (+ raison, date, auteur) : l'élève est
--     exonéré des frais de cette année ;
--   - registration_fee_refunds : chaque somme rendue, avec sa date, son
--     auteur et un commentaire obligatoire. Elle est déduite de la caisse du
--     jour où elle a été rendue (la caisse du jour du paiement ne bouge pas),
--     et affichée dans les Charges comme simple historique (non recomptée) ;
--   - registration_fees.status accepte 'exempt' et 'refunded'.
-- ============================================================

alter table public.registration_fees
  add column if not exists exempt boolean not null default false,
  add column if not exists exempt_reason text,
  add column if not exists exempted_at timestamptz,
  add column if not exists exempted_by uuid references public.users (id) on delete set null;

create table if not exists public.registration_fee_refunds (
  id                   uuid primary key default gen_random_uuid(),
  registration_fee_id  uuid not null references public.registration_fees (id) on delete cascade,
  student_id           uuid not null references public.students (id) on delete cascade,
  amount               numeric not null check (amount > 0),
  comment              text not null check (length(trim(comment)) > 0),
  refunded_at          timestamptz not null default now(),
  refunded_by          uuid references public.users (id) on delete set null,
  created_at           timestamptz not null default now()
);

create index if not exists registration_fee_refunds_fee_idx
  on public.registration_fee_refunds (registration_fee_id);

create index if not exists registration_fee_refunds_refunded_at_idx
  on public.registration_fee_refunds (refunded_at);

alter table public.registration_fee_refunds enable row level security;

drop policy if exists registration_fee_refunds_authenticated on public.registration_fee_refunds;
create policy registration_fee_refunds_authenticated on public.registration_fee_refunds
  for all to authenticated using (true) with check (true);

alter table public.registration_fees drop constraint if exists registration_fees_status_check;
alter table public.registration_fees
  add constraint registration_fees_status_check
  check (status in ('paid', 'partial', 'unpaid', 'exempt', 'refunded'));
