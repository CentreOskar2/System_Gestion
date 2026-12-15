import { supabase } from '../../supabaseClient'
import { fetchAllRows } from '../../utils/fetchAllRows'
import { accountingDayBucket } from './monthUtils'

// Les frais d'inscription d'une année = un montant DÛ (registration_fees.amount,
// négociable élève par élève) et des VERSEMENTS (registration_fee_payments) :
// l'élève peut verser une avance puis le reste un autre jour. Voir la
// migration 042.
//
// Migration 047 : un élève peut être exonéré (exempt) ou remboursé
// (registration_fee_refunds). Tant qu'elle n'est pas appliquée, on lit les
// colonnes d'avant (LEGACY_FEE_COLUMNS).
const LEGACY_FEE_COLUMNS =
  'id, student_id, school_year, amount, status, paid_at, validated_by, registration_fee_payments(id, amount, paid_at, paid_by)'
const FEE_COLUMNS =
  `${LEGACY_FEE_COLUMNS}, exempt, exempt_reason, exempted_at, exempted_by, ` +
  'registration_fee_refunds(id, amount, comment, refunded_at, refunded_by)'

// Colonne ou table de la migration 047 absente.
function isMissingMigration047(error) {
  return Boolean(error) && /exempt|registration_fee_refunds/.test(`${error.message || ''} ${error.details || ''} ${error.hint || ''}`)
}

// Lit des frais avec les colonnes de la migration 047, ou sans elles.
async function selectFees(build) {
  const result = await build(FEE_COLUMNS)
  if (isMissingMigration047(result.error)) return build(LEGACY_FEE_COLUMNS)
  return result
}

const MIGRATION_047_MESSAGE =
  "Appliquez d'abord la migration 047 (exonération et remboursement des frais d'inscription) dans Supabase."

const toAmount = (value) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

// Complète une ligne avec ses versements et remboursements triés, les totaux,
// le reste et un statut recalculé (la colonne status n'en est qu'un reflet) :
//   - paidTotal     : tout ce qui a été encaissé ;
//   - refundedTotal : tout ce qui a été rendu ;
//   - netPaid       : ce que le centre garde ;
//   - status        : 'exempt' (exonéré), 'refunded' (remboursé : l'élève est
//                     parti, il ne doit plus rien), 'paid', 'partial', 'unpaid'.
export function withPaymentSummary(row) {
  if (!row) return null
  const payments = (row.registration_fee_payments || row.payments || [])
    .map((payment) => ({ ...payment, amount: toAmount(payment.amount) }))
    .sort((a, b) => String(a.paid_at).localeCompare(String(b.paid_at)))
  const refunds = (row.registration_fee_refunds || row.refunds || [])
    .map((refund) => ({ ...refund, amount: toAmount(refund.amount) }))
    .sort((a, b) => String(a.refunded_at).localeCompare(String(b.refunded_at)))
  const amount = toAmount(row.amount)
  const paidTotal = payments.reduce((sum, payment) => sum + payment.amount, 0)
  const refundedTotal = refunds.reduce((sum, refund) => sum + refund.amount, 0)
  const netPaid = Math.max(0, paidTotal - refundedTotal)
  const exempt = Boolean(row.exempt)
  // Ancienne ligne marquée payée sans versement enregistré (avant la
  // migration 042) : elle reste soldée.
  const settled =
    (paidTotal >= amount && (paidTotal > 0 || amount === 0)) || (row.status === 'paid' && payments.length === 0)
  const status = exempt
    ? 'exempt'
    : refundedTotal > 0
      ? 'refunded'
      : settled ? 'paid' : paidTotal > 0 ? 'partial' : 'unpaid'
  const remaining = status === 'unpaid' || status === 'partial' ? Math.max(0, amount - paidTotal) : 0
  return {
    ...row,
    amount,
    payments,
    refunds,
    paidTotal,
    refundedTotal,
    netPaid,
    exempt,
    remaining,
    status,
  }
}

export async function fetchRegistrationFees(schoolYear) {
  if (!schoolYear) return {}
  // Lu par pages (fetchAllRows) : au-delà de 1000 élèves, une seule requête
  // perdait en silence les frais les plus récents — un élève venait de payer,
  // et réapparaissait « Impayé » au rechargement.
  const { data, error } = await selectFees((columns) =>
    fetchAllRows(() =>
      supabase.from('registration_fees').select(columns).eq('school_year', schoolYear).order('id')
    )
  )

  // Before the registration_fees migration has been applied, behave as if no fee
  // has been recorded yet — every student simply shows as "Impayé".
  if (error) {
    console.error(error)
    return {}
  }
  return Object.fromEntries((data || []).map((row) => [row.student_id, withPaymentSummary(row)]))
}

export async function fetchRegistrationFee(studentId, schoolYear) {
  if (!studentId || !schoolYear) return null
  const { data, error } = await selectFees((columns) =>
    supabase
      .from('registration_fees')
      .select(columns)
      .eq('student_id', studentId)
      .eq('school_year', schoolYear)
      .maybeSingle()
  )
  if (error) throw new Error(error.message)
  return withPaymentSummary(data)
}

// Enregistre les frais d'inscription d'un élève pour une année :
//   - dueAmount  : montant dû (modifiable), par défaut celui déjà enregistré ;
//   - paidAmount : somme encaissée maintenant (0 = payer plus tard). Elle est
//     plafonnée au reste à payer.
// Renvoie { fee, paidNow, paidAt } : la ligne à jour et ce versement-ci.
export async function recordRegistrationFeePayment({ studentId, schoolYear, dueAmount, paidAmount = 0, userId = null }) {
  const existing = await fetchRegistrationFee(studentId, schoolYear)

  // Les frais se paient UNE FOIS par élève et par année scolaire. Un élève
  // inscrit d'abord en formation seule, puis rattaché à un cycle, ne doit pas
  // les régler une seconde fois : déjà soldés, ils sont rendus tels quels.
  // Exonéré ou remboursé (parti) : il n'y a plus rien à encaisser.
  if (['paid', 'exempt', 'refunded'].includes(existing?.status)) return { fee: existing, paidNow: 0, paidAt: null }

  const alreadyPaid = existing?.paidTotal || 0
  const due = dueAmount == null || dueAmount === '' ? existing?.amount || 0 : Number(dueAmount)
  if (!Number.isFinite(due) || due < 0) throw new Error("Le montant des frais d'inscription est invalide.")
  if (due < alreadyPaid) {
    throw new Error(`Le montant dû ne peut pas être inférieur à ce qui est déjà payé (${alreadyPaid.toLocaleString('fr-FR')} DH).`)
  }
  const paidNow = Math.min(toAmount(paidAmount), due - alreadyPaid)

  let feeId = existing?.id
  if (!feeId) {
    const { data, error } = await supabase
      .from('registration_fees')
      .upsert({ student_id: studentId, school_year: schoolYear, amount: due, status: 'unpaid' }, { onConflict: 'student_id,school_year' })
      .select('id')
      .single()
    if (error) throw new Error(error.message)
    feeId = data.id
  }

  let paidAt = null
  if (paidNow > 0) {
    const { data, error } = await supabase
      .from('registration_fee_payments')
      .insert({ registration_fee_id: feeId, student_id: studentId, amount: paidNow, paid_by: userId })
      .select('paid_at')
      .single()
    if (error) throw new Error(error.message)
    paidAt = data.paid_at
  }

  const paidTotal = alreadyPaid + paidNow
  const status = paidTotal >= due ? 'paid' : paidTotal > 0 ? 'partial' : 'unpaid'
  const { error } = await supabase
    .from('registration_fees')
    .update({
      amount: due,
      status,
      paid_at: status === 'paid' ? paidAt || existing?.paid_at || new Date().toISOString() : null,
      validated_by: status === 'paid' ? (paidNow > 0 ? userId : existing?.validated_by || null) : null,
    })
    .eq('id', feeId)
  if (error) throw new Error(error.message)

  return { fee: await fetchRegistrationFee(studentId, schoolYear), paidNow, paidAt }
}

// Statut enregistré en base d'après les versements, remboursements et
// l'exonération (withPaymentSummary), avec la date du solde.
async function syncFeeStatus(studentId, schoolYear) {
  const fee = await fetchRegistrationFee(studentId, schoolYear)
  if (!fee) return null
  const lastPayment = fee.payments[fee.payments.length - 1]
  const settledAt = fee.paid_at || lastPayment?.paid_at || new Date().toISOString()
  const { error } = await supabase
    .from('registration_fees')
    .update({
      status: fee.status,
      paid_at: fee.status === 'paid' || fee.status === 'refunded' ? settledAt : null,
    })
    .eq('id', fee.id)
  if (error) throw new Error(isMissingMigration047(error) ? MIGRATION_047_MESSAGE : error.message)
  return fetchRegistrationFee(studentId, schoolYear)
}

// Ligne des frais de l'année, créée au montant par défaut si elle n'existe pas.
async function ensureFeeRow(studentId, schoolYear, defaultAmount = 0) {
  const existing = await fetchRegistrationFee(studentId, schoolYear)
  if (existing) return existing
  const { error } = await supabase
    .from('registration_fees')
    .upsert(
      { student_id: studentId, school_year: schoolYear, amount: toAmount(defaultAmount), status: 'unpaid' },
      { onConflict: 'student_id,school_year' }
    )
  if (error) throw new Error(error.message)
  return fetchRegistrationFee(studentId, schoolYear)
}

// Change le montant dû, sans rien encaisser (ex. 100 DH → 50 DH, ou un
// élève déjà soldé dont les frais augmentent). Il ne peut pas descendre sous
// ce qui est déjà payé : il faut alors rembourser la différence.
export async function setRegistrationFeeAmount({ studentId, schoolYear, amount, defaultAmount = 0 }) {
  const due = Number(amount)
  if (!Number.isFinite(due) || due < 0) throw new Error("Le montant des frais d'inscription est invalide.")
  const fee = await ensureFeeRow(studentId, schoolYear, defaultAmount)
  if (due < fee.netPaid) {
    throw new Error(
      `Le montant ne peut pas être inférieur à ce qui est déjà payé (${fee.netPaid.toLocaleString('fr-FR')} DH) : remboursez plutôt la différence.`
    )
  }
  const { error } = await supabase.from('registration_fees').update({ amount: due }).eq('id', fee.id)
  if (error) throw new Error(error.message)
  return syncFeeStatus(studentId, schoolYear)
}

// Corrige le montant d'un versement déjà encaissé (saisie erronée). Il garde
// sa date et son auteur : c'est la caisse de CE jour-là qui change.
export async function updateRegistrationFeePayment({ studentId, schoolYear, paymentId, amount }) {
  const value = Number(amount)
  if (!Number.isFinite(value) || value <= 0) throw new Error('Le montant du versement est invalide.')
  const fee = await fetchRegistrationFee(studentId, schoolYear)
  const payment = fee?.payments.find((p) => p.id === paymentId)
  if (!payment) throw new Error('Versement introuvable : rechargez la page.')
  const paidTotal = fee.paidTotal - payment.amount + value
  if (paidTotal > fee.amount) {
    throw new Error(
      `Les versements dépasseraient le montant des frais (${fee.amount.toLocaleString('fr-FR')} DH) : augmentez d'abord le montant.`
    )
  }
  if (paidTotal < fee.refundedTotal) throw new Error('Les versements seraient inférieurs à ce qui a déjà été remboursé.')
  const { error } = await supabase.from('registration_fee_payments').update({ amount: value }).eq('id', paymentId)
  if (error) throw new Error(error.message)
  return syncFeeStatus(studentId, schoolYear)
}

// Annule un versement saisi par erreur.
export async function deleteRegistrationFeePayment({ studentId, schoolYear, paymentId }) {
  const fee = await fetchRegistrationFee(studentId, schoolYear)
  const payment = fee?.payments.find((p) => p.id === paymentId)
  if (!payment) throw new Error('Versement introuvable : rechargez la page.')
  if (fee.paidTotal - payment.amount < fee.refundedTotal) {
    throw new Error("Ce versement a été remboursé : annulez d'abord le remboursement.")
  }
  const { error } = await supabase.from('registration_fee_payments').delete().eq('id', paymentId)
  if (error) throw new Error(error.message)
  return syncFeeStatus(studentId, schoolYear)
}

// Exonère l'élève des frais de l'année (raison obligatoire), ou annule
// l'exonération. Un élève qui a déjà payé ne s'exonère pas : on baisse le
// montant, ou on le rembourse.
export async function setRegistrationFeeExempt({ studentId, schoolYear, exempt, reason = '', userId = null, defaultAmount = 0 }) {
  const fee = await ensureFeeRow(studentId, schoolYear, defaultAmount)
  const text = String(reason || '').trim()
  if (exempt) {
    if (!text) throw new Error("Indiquez la raison de l'exonération.")
    if (fee.netPaid > 0) {
      throw new Error("Cet élève a déjà payé : baissez le montant ou remboursez-le au lieu de l'exonérer.")
    }
  }
  const { error } = await supabase
    .from('registration_fees')
    .update(
      exempt
        ? { exempt: true, exempt_reason: text, exempted_at: new Date().toISOString(), exempted_by: userId }
        : { exempt: false, exempt_reason: null, exempted_at: null, exempted_by: null }
    )
    .eq('id', fee.id)
  if (error) throw new Error(isMissingMigration047(error) ? MIGRATION_047_MESSAGE : error.message)
  return syncFeeStatus(studentId, schoolYear)
}

// Rembourse tout ou partie des frais payés (commentaire obligatoire). La
// somme est déduite de la caisse du jour du remboursement ; celle du jour du
// paiement ne bouge pas.
export async function refundRegistrationFee({ studentId, schoolYear, amount, comment, userId = null }) {
  const value = Number(amount)
  const text = String(comment || '').trim()
  if (!Number.isFinite(value) || value <= 0) throw new Error('Le montant remboursé est invalide.')
  if (!text) throw new Error('Le commentaire est obligatoire pour un remboursement.')
  const fee = await fetchRegistrationFee(studentId, schoolYear)
  if (!fee || fee.netPaid <= 0) throw new Error("Cet élève n'a rien payé : il n'y a rien à rembourser.")
  if (value > fee.netPaid) {
    throw new Error(`On ne peut pas rembourser plus que ce qui a été payé (${fee.netPaid.toLocaleString('fr-FR')} DH).`)
  }
  const { error } = await supabase.from('registration_fee_refunds').insert({
    registration_fee_id: fee.id,
    student_id: studentId,
    amount: value,
    comment: text,
    refunded_by: userId,
  })
  if (error) {
    const missing = isMissingMigration047(error) || error.code === '42P01' || error.code === 'PGRST205'
    throw new Error(missing ? MIGRATION_047_MESSAGE : error.message)
  }
  return syncFeeStatus(studentId, schoolYear)
}

// Annule un remboursement saisi par erreur.
export async function deleteRegistrationFeeRefund({ studentId, schoolYear, refundId }) {
  const { error } = await supabase.from('registration_fee_refunds').delete().eq('id', refundId)
  if (error) throw new Error(error.message)
  return syncFeeStatus(studentId, schoolYear)
}

// Remboursements de frais d'inscription (toutes années), avec l'élève : pour
// la caisse (en négatif) et l'historique des Charges. [] avant la migration 047.
export async function fetchRegistrationFeeRefunds() {
  const { data, error } = await fetchAllRows(() =>
    supabase
      .from('registration_fee_refunds')
      .select('id, student_id, amount, comment, refunded_at, refunded_by, students(first_name, last_name, branch_id)')
      .order('refunded_at')
      .order('id')
  )
  if (error) {
    if (isMissingMigration047(error) || error.code === '42P01' || error.code === 'PGRST205') return []
    throw new Error(error.message)
  }
  return (data || []).map((refund) => ({
    ...refund,
    amount: toAmount(refund.amount),
    studentName: [refund.students?.first_name, refund.students?.last_name].filter(Boolean).join(' ') || 'Élève',
    branchId: refund.students?.branch_id || null,
  }))
}

// Versements des frais d'inscription comme encaissements de caisse, pour les
// pages qui les additionnent aux mensualités (tableau de bord, résultat net) :
// chaque versement compte dans le mois où il a été reçu, chaque
// remboursement est retiré du mois où il a été rendu.
export async function fetchRegistrationFeeRevenue() {
  const [{ data, error }, refunds] = await Promise.all([
    fetchAllRows(() =>
      supabase.from('registration_fee_payments').select('id, student_id, amount, paid_at').order('paid_at').order('id')
    ),
    fetchRegistrationFeeRefunds(),
  ])
  if (error) throw new Error(error.message)
  return [
    ...(data || []).map((payment) => ({
      student_id: payment.student_id,
      amount: toAmount(payment.amount),
      status: 'paid',
      month: `${accountingDayBucket(payment.paid_at).slice(0, 7)}-01`,
    })),
    ...refunds.map((refund) => ({
      student_id: refund.student_id,
      amount: -refund.amount,
      status: 'paid',
      month: `${accountingDayBucket(refund.refunded_at).slice(0, 7)}-01`,
    })),
  ]
}

// Versements d'une année, au format des encaissements de la caisse journalière.
export function registrationFeeCashPayments(fees, keepStudent = () => true) {
  return Object.values(fees || {})
    .filter((fee) => keepStudent(fee.student_id))
    .flatMap((fee) => [
      ...(fee.payments || []).map((payment) => ({
        id: `registration-${payment.id}`,
        student_id: fee.student_id,
        amount: payment.amount,
        paid_at: payment.paid_at,
        status: 'paid',
        label: "Frais d'inscription",
        // Encaisseur du versement, aligné sur le paid_by des mensualités.
        paid_by: payment.paid_by || null,
      })),
      // Remboursement : retiré de la caisse du jour où il a été rendu, et de
      // celle de la personne qui l'a rendu.
      ...(fee.refunds || []).map((refund) => ({
        id: `registration-refund-${refund.id}`,
        student_id: fee.student_id,
        amount: -refund.amount,
        paid_at: refund.refunded_at,
        status: 'paid',
        label: "Remboursement frais d'inscription",
        paid_by: refund.refunded_by || null,
      })),
    ])
}

// Ligne d'état des frais d'inscription sur le reçu d'inscription.
// fee = { due, paidNow, remaining } tel qu'enregistré à l'inscription.
export function registrationFeeStatusLabel(fee, dateLabel) {
  const money = (value) => `${Number(value || 0).toLocaleString('fr-FR')} DH`
  if (fee.remaining > 0 && fee.paidNow > 0) return `Avance de ${money(fee.paidNow)} payée le ${dateLabel}\nReste à payer : ${money(fee.remaining)}`
  if (fee.remaining > 0) return 'En attente de paiement'
  return fee.paidNow > 0 ? `Payé le ${dateLabel}` : 'Déjà réglé'
}
