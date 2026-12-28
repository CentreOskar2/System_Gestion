import { accountingDayBucket, isEnrolledInMonth, normalizeMonthKey } from './monthUtils'
import { monthBalanceOf } from './tuitionCoverage'

// Chiffres du mois, calculés UNE fois pour le Tableau de bord, les Frais de
// scolarité, les Frais de formation et le Bénéfice net. Un même libellé doit
// donner le même montant partout : ne pas refaire ces calculs dans une page.
//
// Deux questions différentes, à ne jamais mélanger :
//   - « Encaissé en octobre » (receivedIn) : l'argent entré en caisse pendant
//     octobre, quel que soit le mois payé (avances et rattrapages compris). C'est
//     le total de l'historique journalier ;
//   - « Payé pour octobre » (paidFor) : ce qui règle la mensualité d'octobre,
//     quel que soit le jour où l'argent est arrivé.

const PAID_STATUSES = ['paid', 'validé']

const toNumber = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}
const total = (items, pick = (item) => item.amount) => items.reduce((sum, item) => sum + toNumber(pick(item)), 0)

export const isPaidPayment = (payment) => PAID_STATUSES.includes(payment.status)

export function receivedIn(payments, monthKey) {
  const month = monthKey.slice(0, 7)
  return total(payments.filter((p) => isPaidPayment(p) && accountingDayBucket(p.paid_at || p.month).slice(0, 7) === month))
}

export function paidFor(payments, monthKey) {
  return total(payments.filter((p) => isPaidPayment(p) && normalizeMonthKey(p.month) === monthKey))
}

// Mensualités de scolarité encaissées pour les élèves chargés (la succursale
// affichée). Un élève passé depuis en « formation seule » garde les siennes.
export function tuitionCashPayments(fees) {
  const ids = new Set(fees.students.map((student) => student.id))
  return fees.cashPayments.filter((payment) => ids.has(payment.student_id) && isPaidPayment(payment))
}

export function formationCashPayments(formationFees) {
  return formationFees.rows.flatMap((row) =>
    (formationFees.paymentsByEnrollment[row.id] || [])
      .filter(isPaidPayment)
      .map((payment) => ({ ...payment, student_id: row.studentId, enrollment_id: row.id, source: 'formation' }))
  )
}

// Un frais d'inscription appartient à la page Scolarité si l'élève a un niveau
// scolaire, à la page Formation sinon : jamais aux deux, jamais à aucune.
export function registrationCashOf(revenue, branchId = null) {
  const scoped = revenue.filter((payment) => !branchId || branchId === 'all' || payment.branchId === branchId)
  return {
    tuition: scoped.filter((payment) => payment.hasLevel),
    formation: scoped.filter((payment) => !payment.hasLevel),
  }
}

// Mensualités d'un mois :
//   paid      : payé pour ce mois ;
//   remaining : reste à payer, d'après la même règle que les ronds du
//               calendrier et la page Retards (échéance passée ou non) ;
//   expected  : paid + remaining. Ne pas repartir de students.du_mois : c'est le
//               prix d'aujourd'hui, il ignore les demi-mois, les remises et les
//               matières ajoutées ou retirées depuis ;
//   billable / settled : élèves qui ont ce mois à régler / qui l'ont tout réglé.
export function tuitionMonthSummary(fees, monthKey) {
  const paid = paidFor(tuitionCashPayments(fees), monthKey)
  let remaining = 0
  const billable = new Set()
  const settled = new Set()
  for (const student of fees.students) {
    if (!student.active || !student.level_id || !isEnrolledInMonth(student, monthKey)) continue
    const balance = monthBalanceOf({
      student,
      catalog: fees.catalog,
      monthKey,
      payments: fees.paymentsByStudent[student.id] || [],
      subjectRows: fees.paymentSubjectsByStudent[student.id] || [],
    })
    if (balance.settled) {
      billable.add(student.id)
      settled.add(student.id)
    } else if (balance.remaining > 0) {
      billable.add(student.id)
      remaining += balance.remaining
    }
  }
  return { paid, remaining, expected: paid + remaining, billable, settled }
}

// Même chose pour les formations. Un paiement, même réduit, règle le mois.
// Un élève inscrit à deux formations compte une fois, réglé si les deux le sont.
export function formationMonthSummary(formationFees, monthKey) {
  const paid = paidFor(formationCashPayments(formationFees), monthKey)
  let remaining = 0
  const billable = new Set()
  const unsettled = new Set()
  for (const row of formationFees.rows) {
    const enrolledMonth = normalizeMonthKey(row.enrolledAt)
    if (!row.active || (enrolledMonth && enrolledMonth > monthKey)) continue
    const isPaid = (formationFees.paymentsByEnrollment[row.id] || []).some(
      (payment) => normalizeMonthKey(payment.month) === monthKey
    )
    if (!isPaid && row.monthlyPrice <= 0) continue
    billable.add(row.studentId)
    if (!isPaid) {
      unsettled.add(row.studentId)
      remaining += row.monthlyPrice
    }
  }
  const settled = new Set([...billable].filter((id) => !unsettled.has(id)))
  return { paid, remaining, expected: paid + remaining, billable, settled }
}

// ---------------------------------------------------------------------------
// Bénéfice net. Le CA suit le mois PAYÉ (une avance de trois mois compte dans
// chacun des trois), pour être comparé à la paie du même mois, qui en dépend.
// ---------------------------------------------------------------------------

export const UNASSIGNED_BRANCH = 'unassigned'

// `scope` : null pour le centre entier, un id de succursale, ou
// UNASSIGNED_BRANCH pour ce qui n'est rattaché à aucune succursale active.
function inScope(branchId, scope, knownBranchIds) {
  if (!scope) return true
  if (scope === UNASSIGNED_BRANCH) return !branchId || !knownBranchIds.has(branchId)
  return branchId === scope
}

// data = { payments, expenses, studentBranch, knownBranchIds }.
// Les charges « Auto » sont les salaires validés : déjà portées par la paie.
// Un professeur n'appartient à aucune succursale : sa paie est une charge du
// centre, jamais imputée à une succursale donnée.
export function profitOf(data, monthKey, salaryRows, scope = null) {
  const month = monthKey.slice(0, 7)
  const sameMonth = (value) => String(value).slice(0, 7) === month
  const known = data.knownBranchIds
  const ca = total(
    data.payments.filter(
      (p) => isPaidPayment(p) && sameMonth(p.month) && inScope(data.studentBranch[p.student_id], scope, known)
    )
  )
  const charges = total(
    data.expenses.filter((e) => e.type !== 'Auto' && sameMonth(e.month) && inScope(e.branch_id, scope, known))
  )
  const salaries = scope && scope !== UNASSIGNED_BRANCH ? 0 : total(salaryRows || [])
  return { ca, charges, salaries, net: ca - charges - salaries }
}
