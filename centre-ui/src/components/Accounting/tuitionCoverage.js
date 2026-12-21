import { isPackageLevel } from '../Students/enrollment/enrollmentApi'
import { isBlockPayment, priceFor } from './feesApi'
import { accountingDayBucket, normalizeMonthKey } from './monthUtils'

// Situation d'un mois de scolarité, partagée par le calendrier des frais
// (FeesPage), les retards (delinquenciesApi) et les rapports : les trois
// doivent dire la même chose d'un même élève.

const PAID_STATUSES = ['paid', 'validé']

const toNumber = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

// Mois (heure locale) d'un horodatage : "2026-10-01T00:30+01:00" est en
// octobre, même si sa forme UTC tombe encore en septembre.
export function localMonthKey(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`
}

// Un élève au forfait ou sans matière propre (ex. classes de Coran facturées
// en bloc) se règle d'un seul bloc. Les autres sont "segmentés" : chaque
// matière choisie se règle à part.
export function isSegmentedPayment(catalog, student) {
  return (
    Boolean(catalog) &&
    !isPackageLevel(catalog, student.level) &&
    (student.chosen.length > 0 || (student.endedSubjects || []).length > 0)
  )
}

// Matières d'un mois : celles que l'élève suit aujourd'hui (student.chosen),
// plus celles qu'il a quittées depuis (student.endedSubjects, voir
// fetchFeesData) :
//   - sur les mois d'avant leur retrait (et depuis leur début), elles
//     comptent comme les autres — dues, payées ou non : l'Anglais retiré en
//     novembre reste sur septembre et octobre ;
//   - ensuite, seulement si des versements y sont restés (retrait en gardant
//     les paiements, ou retrait d'avant l'historique) : elles valent alors
//     ce qui a été payé, rien de plus n'est dû (`paidOnly`).
// `periods` : la période de retrait qui couvre ce mois, par matière.
export function monthSubjectsOf(student, monthKey, rows = []) {
  const names = [...student.chosen]
  const periods = new Map()
  for (const ended of student.endedSubjects || []) {
    if (periods.has(ended.name) || !ended.endedAt) continue
    const startMonth = ended.startedAt ? localMonthKey(ended.startedAt) : ''
    if ((!startMonth || startMonth <= monthKey) && monthKey < localMonthKey(ended.endedAt)) periods.set(ended.name, ended)
  }
  for (const name of periods.keys()) if (!names.includes(name)) names.push(name)
  const paidOnly = new Set()
  for (const ended of student.endedSubjects || []) {
    if (names.includes(ended.name) || !rows.some((row) => row.subject_id === ended.subject_id)) continue
    names.push(ended.name)
    paidOnly.add(ended.name)
  }
  return { names, periods, paidOnly }
}

// Versements d'une matière sur un mois. Une matière peut se régler en
// plusieurs fois (avance, puis le reste) : chaque somme reçue est une ligne de
// student_payment_subjects, à sa date (migration 043).
//   - paidAmount : total encaissé pour la matière ce mois-ci ;
//   - dueAmount  : prix attendu ce mois-là (due_amount : 75 DH pour un
//                  demi-mois, le prix habituel sinon) ;
//   - settled    : réglée, les versements atteignent le prix attendu ;
//   - partial    : une avance a été versée, il reste `remaining` à payer.
// Une ligne enregistrée avant les avances (due_amount NULL) vaut règlement
// complet : son montant était le prix du mois.
export function subjectMonthStatus(rows = []) {
  if (rows.length === 0) return { rows, paidAmount: 0, dueAmount: null, remaining: null, settled: false, partial: false }
  const paidAmount = rows.reduce((sum, row) => sum + toNumber(row.amount), 0)
  const withDue = rows
    .filter((row) => row.due_amount != null)
    .sort((a, b) => new Date(a.paid_at || 0) - new Date(b.paid_at || 0))
  if (withDue.length === 0) return { rows, paidAmount, dueAmount: paidAmount, remaining: 0, settled: true, partial: false }
  const dueAmount = toNumber(withDue[withDue.length - 1].due_amount)
  const remaining = Math.max(0, dueAmount - paidAmount)
  return { rows, paidAmount, dueAmount, remaining, settled: remaining <= 0, partial: remaining > 0 }
}

// Situation d'un mois, matière par matière :
//   - subjects : matières de l'élève CE mois-là (monthSubjectsOf) : une
//               matière retirée depuis y figure encore ;
//   - due     : matières à régler ce mois-ci. Une matière ajoutée en cours
//               d'année (startedAt) n'est due qu'à partir de son mois d'ajout ;
//   - rawPaid : matières soldées par leurs lignes de student_payment_subjects ;
//   - partial : matières dont une partie seulement est payée (avance) ;
//   - blockCovered : matières couvertes par un paiement en bloc ;
//   - paid    : matières à considérer comme réglées ;
//   - bySubject : le détail des versements de chaque matière (subjectMonthStatus).
// La ligne student_payments d'un mois réglé matière par matière n'est qu'un
// résumé « mois complet » : elle ne dit pas quelles matières elle couvrait,
// et compter toutes les matières actuelles comme payées ferait passer une
// matière ajoutée après coup pour réglée. Seul un paiement en bloc (avance,
// 1er mois à l'inscription, paiement ancien — voir isBlockPayment) couvre
// des matières sans ligne : celles déjà suivies au moment du paiement.
// asOfDay (jour comptable) : la situation telle qu'elle était à la fin de ce
// jour, sans les encaissements reçus après (détail de l'historique).
export function monthCoverageOf({ student, monthKey, payments = [], subjectRows = [], asOfDay = null }) {
  const receivedBy = (paidAt) => !asOfDay || !paidAt || accountingDayBucket(paidAt) <= asOfDay
  const payment = payments.find(
    (p) => normalizeMonthKey(p.month) === monthKey && PAID_STATUSES.includes(p.status) && receivedBy(p.paid_at)
  ) || null
  const rows = subjectRows.filter((r) => r.month === monthKey && receivedBy(r.paid_at))
  const block = isBlockPayment(payment, rows) ? payment : null
  const rowSubjectIds = new Set(rows.map((r) => r.subject_id))
  const { names: subjects, periods, paidOnly } = monthSubjectsOf(student, monthKey, rows)
  const subjectIdOf = (name) => periods.get(name)?.subject_id || student.subjectDetails?.[name]?.subject_id
  // Une matière quittée puis reprise : sur les mois de sa première période,
  // c'est le début de cette période qui compte.
  const startedAtOf = (name) =>
    (periods.has(name) ? periods.get(name).startedAt : student.subjectDetails?.[name]?.startedAt) || null
  // Matière quittée : un paiement en bloc ne la couvre que s'il a été reçu
  // avant son retrait.
  const endedAtOf = (name) => (student.chosen.includes(name) ? null : periods.get(name)?.endedAt || null)
  const bySubject = Object.fromEntries(
    subjects.map((name) => {
      const status = subjectMonthStatus(rows.filter((r) => r.subject_id === subjectIdOf(name)))
      return [name, paidOnly.has(name) ? { ...status, dueAmount: status.paidAmount, remaining: 0, settled: true, partial: false } : status]
    })
  )
  const rawPaid = subjects.filter((name) => bySubject[name].settled)
  const partial = subjects.filter((name) => bySubject[name].partial)
  const blockCovered = block
    ? subjects.filter((name) => {
        if (rowSubjectIds.has(subjectIdOf(name))) return false
        const startedAt = startedAtOf(name)
        const endedAt = endedAtOf(name)
        if (endedAt && block.paid_at && new Date(block.paid_at) >= new Date(endedAt)) return false
        return !startedAt || !block.paid_at || new Date(startedAt) <= new Date(block.paid_at)
      })
    : []
  const paid = subjects.filter((name) => rawPaid.includes(name) || blockCovered.includes(name))
  const due = subjects.filter((name) => {
    const startedAt = startedAtOf(name)
    return !startedAt || localMonthKey(startedAt) <= monthKey || paid.includes(name) || partial.includes(name)
  })
  return { monthKey, payment, block, rows, subjects, periods, rawPaid, partial, blockCovered, paid, due, bySubject }
}

// Ce que chaque matière a réellement reçu d'un paiement en bloc : le montant
// du bloc, réparti au prorata du prix de chaque matière couverte (à parts
// égales si aucune n'a de prix). Les parts redonnent exactement la somme
// encaissée : un prix modifié après coup (demi-mois remonté au prix plein)
// ne change pas ce qui a été payé ce mois-là.
export function blockSharesOf({ student, catalog, coverage }) {
  const names = coverage?.block ? coverage.blockCovered : []
  if (names.length === 0) return {}
  const amount = toNumber(coverage.block.amount)
  const prices = names.map((name) => Math.max(0, toNumber(priceFor(catalog, student, name))))
  const total = prices.reduce((sum, price) => sum + price, 0)
  const shares = {}
  let given = 0
  names.forEach((name, index) => {
    const share = index === names.length - 1
      ? amount - given
      : total > 0 ? (amount * prices[index]) / total : amount / names.length
    shares[name] = Math.round(share * 100) / 100
    given += shares[name]
  })
  return shares
}

// Versements au forfait (préscolaire, primaire...) : lignes de
// student_payment_subjects SANS matière (migration 048), une par somme reçue,
// comme l'avance par matière des autres niveaux. Ex. forfait 400 DH, l'élève
// verse 200 DH : le mois est partiel (orange), il reste 200 DH, et il passe
// dans Retards & Impayés une fois l'échéance dépassée.
export const isForfaitRow = (row) => !row?.subject_id

// Situation d'un mois au forfait :
//   - paiement en bloc (student_payments sans versement qui le précède) :
//     réglé, quel que soit son montant (demi-mois, remise, paiement ancien) ;
//   - versements : réglé quand ils atteignent le forfait prévu (due_amount),
//     partiel sinon ;
//   - rien : le forfait entier reste dû.
export function forfaitMonthStatus(coverage, monthlyDue) {
  const rows = (coverage?.rows || []).filter(isForfaitRow)
  if (coverage?.block) {
    const amount = toNumber(coverage.block.amount)
    return { rows, paidAmount: amount, dueAmount: amount, remaining: 0, settled: true, partial: false }
  }
  if (rows.length > 0) return subjectMonthStatus(rows)
  if (coverage?.payment) {
    const amount = toNumber(coverage.payment.amount)
    return { rows, paidAmount: amount, dueAmount: amount, remaining: 0, settled: true, partial: false }
  }
  const due = toNumber(monthlyDue)
  return { rows, paidAmount: 0, dueAmount: due, remaining: due, settled: false, partial: false }
}

// Ce qui reste à régler sur un mois :
//   - settled   : le mois est entièrement réglé (même règle que le calendrier) ;
//   - unpaid    : matières dues et non soldées, avec ce qui reste à payer (le
//                 prix habituel, ou le reste après une avance) et leur date de
//                 début (une matière ajoutée en cours de mois n'est pas
//                 exigible avant d'être suivie) ;
//   - remaining : leur total, ou le forfait du mois s'il n'est pas payé.
// Une matière dont les versements atteignent le prix prévu pour ce mois
// (demi-mois, remise) compte comme réglée.
export function monthBalanceOf({ student, catalog, monthKey, payments = [], subjectRows = [], asOfDay = null }) {
  const coverage = monthCoverageOf({ student, monthKey, payments, subjectRows, asOfDay })
  if (!isSegmentedPayment(catalog, student)) {
    const forfait = forfaitMonthStatus(coverage, student.du_mois)
    return { ...coverage, forfait, settled: forfait.settled, unpaid: [], remaining: forfait.remaining }
  }
  const unpaid = coverage.due
    .filter((name) => !coverage.paid.includes(name))
    .map((name) => {
      const status = coverage.bySubject[name]
      return {
        name,
        amount: status.partial ? status.remaining : priceFor(catalog, student, name),
        paidAmount: status.paidAmount,
        partial: status.partial,
        startedAt: coverage.periods?.get(name)?.startedAt ?? student.subjectDetails?.[name]?.startedAt ?? null,
      }
    })
  const settled = coverage.due.length > 0 ? unpaid.length === 0 : Boolean(coverage.payment)
  return { ...coverage, settled, unpaid, remaining: unpaid.reduce((sum, subject) => sum + subject.amount, 0) }
}
