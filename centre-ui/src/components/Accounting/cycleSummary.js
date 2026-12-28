import { buildDebtors } from './delinquenciesApi'
import { isPaidPayment, receivedIn, formationMonthSummary, tuitionMonthSummary } from './revenueSummary'
import { normalizeMonthKey } from './monthUtils'

// Chiffres du Tableau de bord répartis par cycle (préscolaire, primaire...), les
// formations formant une activité à part. Chaque dirham est rangé dans UNE seule
// activité : la somme des lignes redonne les totaux du centre.
//   - mensualité, frais d'inscription d'un élève qui a un niveau → son cycle ;
//   - paiement de formation, inscription d'un élève sans niveau  → Formations ;
//   - paie → le cycle des groupes du professeur (voir salarySplitOf).
// Les charges (loyer, électricité...) ne portent pas de cycle : elles restent
// communes au centre et ne sont imputées à aucun.
export const FORMATIONS = 'formations'
export const NO_CYCLE = 'no-cycle'
export const COMMON = 'common'

const CYCLE_ORDER = ['presc', 'prim', 'coll', 'lyc']
const cycleRank = (name) => {
  const plain = String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  const index = CYCLE_ORDER.findIndex((start) => plain.includes(start))
  return index < 0 ? CYCLE_ORDER.length : index
}

export function cycleOptionsOf(catalog) {
  return Object.values(catalog?.cycleById || {})
    .map((cycle) => ({ id: cycle.id, name: cycle.name }))
    .sort((a, b) => cycleRank(a.name) - cycleRank(b.name) || a.name.localeCompare(b.name, 'fr'))
}

// Cycle d'un élève : celui de son niveau. Sans niveau il n'a pas de scolarité.
function cycleOfStudent(student, catalog) {
  if (!student.level_id) return FORMATIONS
  const cycleId = catalog?.levelByName?.[student.level]?.cycle_id || student.cycle_id
  return catalog?.cycleById?.[cycleId] ? cycleId : NO_CYCLE
}

export function cycleByStudentOf(fees) {
  return Object.fromEntries(fees.students.map((student) => [student.id, cycleOfStudent(student, fees.catalog)]))
}

export function segmentOfPayment(payment, cycleByStudent) {
  if (payment.source === 'formation' || payment.hasLevel === false) return FORMATIONS
  const segment = cycleByStudent[payment.student_id]
  // Ancienne mensualité d'un élève passé depuis en « formation seule » : ce
  // n'est pas une recette de formation, et son cycle d'alors n'est plus connu.
  return !segment || segment === FORMATIONS ? NO_CYCLE : segment
}

// Paie d'un professeur, répartie entre les cycles où il enseigne :
//   - au pourcentage : ce que chaque groupe lui rapporte ;
//   - salaire fixe : à parts égales entre ses groupes, plus la prime de chacun ;
//   - sans groupe : commun au centre.
// Le total est toujours le montant qui fait foi (figé si la paie est validée).
export function salarySplitOf(teacher, segmentOfCycle) {
  const amount = Number(teacher.effectiveAmount) || 0
  if (amount === 0) return {}
  const groups = new Map()
  for (const group of teacher.groups || []) {
    // id = « groupe:matière » : deux matières dans un groupe, c'est un seul groupe.
    const id = String(group.id).split(':')[0]
    const entry = groups.get(id) || { segment: segmentOfCycle(group.cycleId), earned: 0, prime: 0 }
    entry.earned += ((Number(group.revenue) || 0) * (Number(group.rate) || 0)) / 100
    entry.prime += Number(group.prime) || 0
    groups.set(id, entry)
  }
  const list = [...groups.values()]
  if (list.length === 0) return { [COMMON]: amount }

  const primes = list.reduce((sum, group) => sum + group.prime, 0)
  let weights = list.map((group) =>
    teacher.paymentType === 'fixe' ? group.prime + Math.max(0, amount - primes) / list.length : group.earned + group.prime
  )
  let weightTotal = weights.reduce((sum, weight) => sum + weight, 0)
  if (weightTotal <= 0) {
    weights = list.map(() => 1)
    weightTotal = list.length
  }
  const split = {}
  list.forEach((group, index) => {
    split[group.segment] = (split[group.segment] || 0) + (amount * weights[index]) / weightTotal
  })
  // Au dirham près, sans rien perdre : l'arrondi va sur la plus grosse part.
  const keys = Object.keys(split).sort((a, b) => split[b] - split[a])
  let rest = amount
  for (const key of keys.slice(1)) {
    split[key] = Math.round(split[key])
    rest -= split[key]
  }
  split[keys[0]] = rest
  return split
}

function studentsOf(segment, fees, formationFees, cycleByStudent) {
  if (segment !== FORMATIONS) {
    const list = fees.students.filter((s) => cycleByStudent[s.id] === segment)
    return { total: list.length, active: list.filter((s) => s.active).length }
  }
  const all = new Set()
  const active = new Set()
  for (const student of fees.students) {
    if (student.level_id) continue
    all.add(student.id)
    if (student.active) active.add(student.id)
  }
  for (const row of formationFees.rows) {
    if (row.stopped) continue
    all.add(row.studentId)
    if (row.active) active.add(row.studentId)
  }
  return { total: all.size, active: active.size }
}

function teachersOf(segment, teachers, formationFees) {
  let list
  if (segment === FORMATIONS) {
    const ids = new Set([
      ...formationFees.rows.filter((row) => row.active).map((row) => row.teacherId),
      ...Object.values(formationFees.catalog?.groupsByLevel || {}).flat().map((group) => group.teacher_id),
    ])
    list = teachers.filter((t) => ids.has(t.id) || Object.keys(t.cycle_rates || {}).some((key) => key.startsWith('formation:')))
  } else {
    list = teachers.filter((t) => (t.cycle_ids || []).includes(segment))
  }
  return { total: list.length, active: list.filter((t) => t.status === 'active').length }
}

// Une ligne par activité. `cash` : tous les encaissements ; `payments` : les
// mêmes sommes rattachées au mois payé (bénéfice) ; `salaryRows` : voir
// salaryRowsOf (profitApi).
export function cycleRowsOf({ fees, formationFees, cash, payments, salaryRows, teachers, monthKey }) {
  const cycleByStudent = cycleByStudentOf(fees)
  const inSegment = (list, segment) => list.filter((payment) => segmentOfPayment(payment, cycleByStudent) === segment)
  const monthPayments = payments.filter((p) => isPaidPayment(p) && normalizeMonthKey(p.month) === monthKey)

  const figuresOf = ({ id, name }) => {
    const formation = id === FORMATIONS
    const students = formation ? [] : fees.students.filter((s) => cycleByStudent[s.id] === id)
    const ca = inSegment(monthPayments, id).reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
    const salaries = salaryRows.reduce((sum, row) => sum + (row.split[id] || 0), 0)
    return {
      id,
      name,
      students: studentsOf(id, fees, formationFees, cycleByStudent),
      teachers: teachersOf(id, teachers, formationFees),
      collected: receivedIn(inSegment(cash, id), monthKey),
      remaining: formation
        ? formationMonthSummary(formationFees, monthKey).remaining
        : tuitionMonthSummary({ ...fees, students }, monthKey).remaining,
      late: buildDebtors(students, fees, undefined, undefined, formation ? formationFees : null).length,
      ca,
      salaries,
      result: ca - salaries,
    }
  }

  const rows = [...cycleOptionsOf(fees.catalog), { id: FORMATIONS, name: 'Formations' }].map(figuresOf)
  // Ce qui n'a pas de cycle connu : montré seulement s'il y en a, pour que le
  // tableau tombe toujours sur le total du centre.
  const orphan = figuresOf({ id: NO_CYCLE, name: 'Sans cycle' })
  if (orphan.students.total || orphan.collected || orphan.ca || orphan.salaries) rows.push(orphan)
  return rows
}
