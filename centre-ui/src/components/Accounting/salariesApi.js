import { supabase } from '../../supabaseClient'
import { fetchAllRows } from '../../utils/fetchAllRows'
import { isEnrolledInMonth } from './monthUtils'
import { calculateSalary, employmentChecker, formationRateKey, groupPrimeOf, isMissingColumn, primeCycleIdsOf } from './salaryUtils'
import { DEFAULT_TEACHER_PRIME, fetchAppSettings } from '../../appSettings'
import { fetchTeacherAdvances, indexAdvances } from './advancesApi'
import { isBlockPayment } from './feesApi'
import { localMonthKey } from './tuitionCoverage'
import { isMissingTableError } from '../Students/enrollment/enrollmentApi'

/* Calcul de la paie, partagé par les pages Salaires, Charges et Bénéfice net.
 *
 * Un salaire au pourcentage dépend des élèves inscrits ce mois-là : il évolue
 * jusqu'à la fin du mois (une inscription de dernière semaine l'augmente, un
 * élève parti sans avoir payé le mois en sort). Les écrans doivent donc lire le
 * même calcul, sinon les charges annonceraient un montant que la page Salaires
 * contredit.
 */

// Une seule des données lues dépend du mois : la liste des salaires déjà
// validés. Tout le reste (professeurs, groupes, affectations, tarifs, élèves)
// est commun. Le contexte est donc chargé une fois, puis rejoué mois par mois
// — sinon un écran couvrant l'année scolaire déclencherait douze fois ces
// treize requêtes.
export async function fetchSalaryContext() {
  // Un professeur n'appartient a aucune succursale : il enseigne dans plusieurs
  // cycles et dans plusieurs succursales. On charge donc toujours tout le corps
  // enseignant, et `branchId` ne sert plus qu'aux ecrans appelants.
  // Inactifs compris : un professeur parti garde ses bulletins sur les mois où
  // il a travaillé (voir employmentChecker, appliqué mois par mois).
  const teachersQuery = supabase.from('teachers').select('*').order('last_name')
  const groupsQuery = supabase.from('groups').select('id, name, subject_id, level_id, branch_id, formation_level_id')

  const [teachersRes, cyclesRes, levelsRes, branchesRes, subjectsRes, groupsRes, tgRes, tgnRes, studentSubjectsRes, subscriptionsRes, groupStudentsRes, studentsRes, salaryRes, tariffsRes] = await Promise.all([
    teachersQuery,
    supabase.from('cycles').select('id, name, has_fixed_price, fixed_price'),
    supabase.from('levels').select('id, name, cycle_id, fixed_price'),
    supabase.from('branches').select('id, name'),
    supabase.from('subjects').select('id, name'),
    groupsQuery,
    supabase.from('teacher_group_subjects').select('teacher_id, group_id, subject_id'),
    supabase.from('teacher_groups').select('teacher_id, group_id'),
    // Tables qui dépassent 1000 lignes : lues par pages (voir fetchAllRows).
    fetchAllRows(() => supabase.from('student_group_subjects').select('group_id, student_id, subject_id').order('student_id').order('group_id').order('subject_id')),
    // Le prix réellement facturé à chaque élève. Un prix manuel (une remise)
    // ne figure QUE là : la table tariffs ne connaît que le prix standard.
    fetchAllRows(() => supabase.from('student_subscriptions').select('student_id, group_id, subject_id, monthly_price, started_at').order('id')),
    fetchAllRows(() => supabase.from('group_students').select('group_id, student_id').order('student_id').order('group_id')),
    fetchAllRows(() => supabase.from('students').select('id, first_name, last_name, status, registration_date, created_at, branch_id').order('id')),
    fetchAllRows(() => supabase.from('teacher_salaries').select('teacher_id, month, amount, status').order('teacher_id').order('month')),
    supabase.from('tariffs').select('level_id, subject_id, price'),
  ])

  const firstError = [teachersRes, cyclesRes, levelsRes, branchesRes, subjectsRes, groupsRes, tgRes, tgnRes, studentSubjectsRes, subscriptionsRes, groupStudentsRes, studentsRes, salaryRes, tariffsRes].find((r) => r.error)
  if (firstError) throw new Error(firstError.error.message)

  const endedByStudent = await fetchEndedSubjects(subscriptionsRes.data || [], studentSubjectsRes.data || [])
  const paymentsIndex = await fetchPaymentsIndex(subscriptionsRes.data || [], endedByStudent)

  const cycleMap = Object.fromEntries((cyclesRes.data || []).map((c) => [c.id, c.name]))
  const levelMap = Object.fromEntries((levelsRes.data || []).map((l) => [l.id, l.name]))
  const levelById = Object.fromEntries((levelsRes.data || []).map((l) => [l.id, l]))
  const cycleById = Object.fromEntries((cyclesRes.data || []).map((c) => [c.id, c]))
  const branchMap = Object.fromEntries((branchesRes.data || []).map((b) => [b.id, b.name]))
  const subjectMap = Object.fromEntries((subjectsRes.data || []).map((s) => [s.id, s.name]))
  const groupById = Object.fromEntries((groupsRes.data || []).map((g) => [g.id, g]))
  const studentMap = Object.fromEntries((studentsRes.data || []).map((s) => [s.id, `${s.first_name} ${s.last_name}`.trim()]))
  const studentRowById = Object.fromEntries((studentsRes.data || []).map((s) => [s.id, s]))

  const tariffsByLevelSubject = {}
  for (const row of tariffsRes.data || []) {
    if (!tariffsByLevelSubject[row.level_id]) tariffsByLevelSubject[row.level_id] = {}
    tariffsByLevelSubject[row.level_id][row.subject_id] = Number(row.price)
  }

  // Tarifs des niveaux de formation : un groupe de formation rapporte le prix
  // de son niveau par élève, comme un groupe au forfait. Table absente tant que
  // la migration 031 n'a pas été passée — les salaires se calculent alors comme
  // avant, sans les formations.
  // Avances sur salaire : déduites du net à verser du mois concerné. Table
  // absente tant que la migration 038 n'a pas été passée — la paie se calcule
  // alors comme avant, sans avance.
  const { advances } = await fetchTeacherAdvances().catch((advancesError) => {
    console.error(advancesError)
    return { advances: [] }
  })
  const advancesIndex = indexAdvances(advances)

  // Prime des professeurs : réglée dans Paramètres (seuil, montant, cycles).
  const appSettings = await fetchAppSettings()
  const teacherPrime = appSettings.teacherPrime || DEFAULT_TEACHER_PRIME
  const primeCycleIds = primeCycleIdsOf(teacherPrime, cyclesRes.data)

  const [formationLevelsRes, formationsRes] = await Promise.all([
    supabase.from('formation_levels').select('id, name, formation_id, price'),
    supabase.from('formations').select('id, name'),
  ])
  if (formationLevelsRes.error) console.error(formationLevelsRes.error)
  if (formationsRes.error) console.error(formationsRes.error)
  const formationPriceByLevel = Object.fromEntries(
    (formationLevelsRes.data || []).map((row) => [row.id, Number(row.price || 0)])
  )
  // Pour le bulletin (« English · Débutant ») et le taux, propre à chaque
  // formation (voir formationRateKey).
  const formationLevelById = Object.fromEntries((formationLevelsRes.data || []).map((row) => [row.id, row]))
  const formationNameById = Object.fromEntries((formationsRes.data || []).map((row) => [row.id, row.name]))

  // Cycles au forfait : le groupe rapporte le prix du niveau par élève,
  // toutes matières comprises — il n'y a pas de tarif par matière à cumuler.
  const isPackageGroup = (groupId) => {
    const group = groupById[groupId]
    // Un groupe de formation se facture comme un forfait : un prix par élève,
    // sans matière à cumuler.
    if (group?.formation_level_id) return true
    const level = levelById[group?.level_id]
    return Boolean(cycleById[level?.cycle_id]?.has_fixed_price)
  }
  const priceForGroup = (groupId, subjectId) => {
    const group = groupById[groupId]
    if (!group) return 0
    if (group.formation_level_id) return formationPriceByLevel[group.formation_level_id] || 0
    const level = levelById[group.level_id]
    if (isPackageGroup(groupId)) return level?.fixed_price != null ? Number(level.fixed_price) : 0
    const tariff = tariffsByLevelSubject[group.level_id]?.[subjectId || group.subject_id]
    if (tariff != null) return tariff
    return 0
  }

  const assignmentsByTeacher = {}
  for (const row of tgRes.data || []) {
    if (!row.teacher_id || !row.group_id) continue
    if (!assignmentsByTeacher[row.teacher_id]) assignmentsByTeacher[row.teacher_id] = []
    const subjectId = row.subject_id || groupById[row.group_id]?.subject_id
    const key = `${row.group_id}:${subjectId || ''}`
    if (!assignmentsByTeacher[row.teacher_id].some((assignment) => assignment.key === key)) {
      assignmentsByTeacher[row.teacher_id].push({ groupId: row.group_id, subjectId, key })
    }
  }
  // Affectations sans matière : le professeur assure tout le groupe.
  for (const row of tgnRes.data || []) {
    if (!row.teacher_id || !row.group_id) continue
    if (!assignmentsByTeacher[row.teacher_id]) assignmentsByTeacher[row.teacher_id] = []
    const key = `${row.group_id}:`
    if (!assignmentsByTeacher[row.teacher_id].some((assignment) => assignment.key === key)) {
      assignmentsByTeacher[row.teacher_id].push({ groupId: row.group_id, subjectId: null, key })
    }
  }

  // Montant figé le jour de la validation : c'est lui qui fait foi pour un mois
  // clôturé, même si les inscriptions ont bougé depuis.
  const validatedByMonth = {}
  for (const row of salaryRes.data || []) {
    if (row.status !== 'paid') continue
    const key = String(row.month).slice(0, 7)
    if (!validatedByMonth[key]) validatedByMonth[key] = {}
    validatedByMonth[key][row.teacher_id] = Number(row.amount) || 0
  }

  // Prix réellement facturé, par (élève, groupe, matière). Un prix manuel — une
  // remise accordée à l'inscription — n'existe que dans student_subscriptions ;
  // la table tariffs ne porte que le prix standard du niveau.
  const priceByStudentGroupSubject = {}
  for (const row of subscriptionsRes.data || []) {
    if (!row.group_id) continue
    const amount = Number(row.monthly_price)
    if (!Number.isFinite(amount)) continue
    priceByStudentGroupSubject[`${row.student_id}:${row.group_id}:${row.subject_id || ''}`] = amount
  }

  // Repli, sans le groupe : le prix d'un élève POUR UNE MATIÈRE.
  //
  // L'abonnement et l'appartenance au groupe ne pointent pas toujours sur le
  // même group_id — un même nom de groupe existe parfois en double, et
  // d'anciennes écritures résolvaient le groupe par son nom. La recherche
  // exacte échoue alors et le calcul retombait sur le tarif du catalogue,
  // ignorant la remise accordée à l'élève.
  //
  // Un élève n'a qu'un seul prix par matière : ce repli est donc sans
  // ambiguïté. Par prudence, une matière facturée à deux prix différents au
  // même élève est écartée du repli plutôt que d'en choisir un au hasard.
  const priceByStudentSubject = {}
  const ambiguousStudentSubject = new Set()
  for (const row of subscriptionsRes.data || []) {
    if (!row.subject_id) continue
    const amount = Number(row.monthly_price)
    if (!Number.isFinite(amount)) continue
    const key = `${row.student_id}:${row.subject_id}`
    if (key in priceByStudentSubject && priceByStudentSubject[key] !== amount) {
      ambiguousStudentSubject.add(key)
      continue
    }
    priceByStudentSubject[key] = amount
  }
  for (const key of ambiguousStudentSubject) delete priceByStudentSubject[key]

  return {
    teacherRows: teachersRes.data || [],
    isEmployedInMonth: employmentChecker(salaryRes.data),
    studentSubjectRows: studentSubjectsRes.data || [],
    priceByStudentGroupSubject,
    priceByStudentSubject,
    groupStudentRows: groupStudentsRes.data || [],
    validatedByMonth,
    cycleMap,
    levelMap,
    levelById,
    branchMap,
    subjectMap,
    groupById,
    studentMap,
    studentRowById,
    isPackageGroup,
    priceForGroup,
    assignmentsByTeacher,
    advancesIndex,
    paymentsIndex,
    endedByStudent,
    formationLevelById,
    formationNameById,
    teacherPrime,
    primeCycleIds,
  }
}

// Date d'inscription affichée dans le journal ('AAAA-MM-JJ') : même repli sur
// created_at que isEnrolledInMonth, pour montrer la date qui a réellement servi.
function studentRegistrationDate(student) {
  return String(student.registration_date || student.created_at || '').slice(0, 10)
}

// Statuts qui valent encaissement (l'ancien code écrivait parfois « validé »).
const PAID_STATUSES = new Set(['paid', 'validé'])
const monthOf = (value) => String(value || '').slice(0, 7)

// Matières que des élèves ont arrêtées (migration 045), par élève. Une matière
// reprise depuis est écartée : l'élève figure déjà dans son groupe actuel.
async function fetchEndedSubjects(subscriptions, studentSubjects) {
  const { data, error } = await fetchAllRows(() =>
    supabase
      .from('student_subscription_ends')
      .select('student_id, subject_id, group_id, started_at, ended_at, created_at, monthly_price')
      .order('id')
  )
  // Table absente tant que la migration n'est pas passée : sans historique.
  if (error && !isMissingTableError(error)) throw new Error(error.message)
  const current = new Set([...subscriptions, ...studentSubjects].map((row) => `${row.student_id}:${row.subject_id}`))
  const byStudent = {}
  for (const row of error ? [] : data || []) {
    if (!row.group_id || !row.subject_id || current.has(`${row.student_id}:${row.subject_id}`)) continue
    if (!byStudent[row.student_id]) byStudent[row.student_id] = []
    byStudent[row.student_id].push({
      studentId: row.student_id,
      subjectId: row.subject_id,
      groupId: row.group_id,
      price: Number(row.monthly_price) || 0,
      startedAt: row.started_at || null,
      endedAt: row.ended_at,
      // Retirée depuis la fiche d'un mois, la matière s'arrête au 1er de ce mois :
      // un paiement reçu ensuite, mais avant le retrait lui-même, la couvrait.
      removedAt: new Date(row.created_at || 0) > new Date(row.ended_at) ? row.created_at : row.ended_at,
      startMonth: row.started_at ? localMonthKey(row.started_at) : '',
      endMonth: localMonthKey(row.ended_at),
    })
  }
  for (const list of Object.values(byStudent)) list.sort((a, b) => a.endMonth.localeCompare(b.endMonth))
  return byStudent
}

// Matières arrêtées qu'un élève suivait encore ce mois-là, mois de l'arrêt
// compris ; une seule période par matière.
function endedInMonth(endedByStudent, studentId, month) {
  const key = `${monthOf(month)}-01`
  const bySubject = new Map()
  for (const ended of endedByStudent?.[studentId] || []) {
    if (ended.startMonth <= key && key <= ended.endMonth && !bySubject.has(ended.subjectId)) bySubject.set(ended.subjectId, ended)
  }
  return [...bySubject.values()]
}

// Encaissements, indexés pour répondre vite à « cet élève a-t-il payé cette
// matière ce mois-ci, et combien ? ». Le professeur au pourcentage n'est payé
// que sur ce qui a été réellement encaissé (décision du centre, 01/10).
async function fetchPaymentsIndex(subscriptions, endedByStudent) {
  const [monthRes, subjectRes, formationsRes, formationPaymentsRes] = await Promise.all([
    fetchAllRows(() => supabase.from('student_payments').select('student_id, month, amount, status, paid_at').order('month').order('student_id')),
    fetchAllRows(() => supabase.from('student_payment_subjects').select('student_id, subject_id, month, amount, paid_at').order('id')),
    fetchAllRows(() => supabase.from('student_formations').select('id, student_id, group_id, status, enrolled_at').order('id')),
    fetchAllRows(() => supabase.from('formation_payments').select('student_formation_id, month, amount, status').order('month').order('id')),
  ])
  for (const res of [monthRes, subjectRes]) {
    if (res.error) throw new Error(res.error.message)
  }
  // Tables des formations absentes tant que la migration 031 n'a pas été passée.
  if (formationsRes.error) console.error(formationsRes.error)
  if (formationPaymentsRes.error) console.error(formationPaymentsRes.error)

  // Mois réglé en entier (student_payments) : « élève:AAAA-MM » → montant.
  const monthPaid = {}
  for (const row of monthRes.data || []) {
    if (PAID_STATUSES.has(row.status || 'paid')) monthPaid[`${row.student_id}:${monthOf(row.month)}`] = Number(row.amount) || 0
  }
  // Détail par matière : « élève:matière:AAAA-MM » → montant encaissé.
  const subjectPaid = {}
  // Une matière payée en plusieurs fois (avance puis solde) a plusieurs lignes.
  const rowsByStudentMonth = {}
  // Forfait réglé en plusieurs versements (lignes sans matière, migration 048) :
  // tant que le mois n'est pas complet, il compte pour ce qui a été reçu.
  const forfaitPaid = {}
  for (const row of subjectRes.data || []) {
    if (row.subject_id) continue
    const key = `${row.student_id}:${monthOf(row.month)}`
    forfaitPaid[key] = (forfaitPaid[key] || 0) + (Number(row.amount) || 0)
  }
  for (const [key, amount] of Object.entries(forfaitPaid)) {
    if (monthPaid[key] === undefined) monthPaid[key] = amount
  }
  for (const row of subjectRes.data || []) {
    if (row.subject_id) {
      const key = `${row.student_id}:${row.subject_id}:${monthOf(row.month)}`
      subjectPaid[key] = (subjectPaid[key] || 0) + (Number(row.amount) || 0)
    }
    const monthKey = `${row.student_id}:${monthOf(row.month)}`
    if (!rowsByStudentMonth[monthKey]) rowsByStudentMonth[monthKey] = []
    rowsByStudentMonth[monthKey].push(row)
  }

  // Paiement en bloc (une somme pour tout le mois, sans détail par matière) :
  // il règle les matières que la page Frais de scolarité lui attribue — celles
  // sans ligne propre ce mois-là et déjà suivies le jour du paiement (voir
  // monthCoverageOf). Chacune reçoit sa part de ce qui a VRAIMENT été versé, au
  // prorata de son prix, sans dépasser ce prix : un bloc de 300 DH pour 400 DH
  // de matières crédite chaque professeur de 75 % de son prix, plus de 100 %.
  // Avant, un bloc comptait toujours au prix plein, et était ignoré dès qu'une
  // matière du même mois avait été réglée à part.
  const subscriptionsByStudent = {}
  for (const row of subscriptions) {
    if (!row.subject_id) continue
    if (!subscriptionsByStudent[row.student_id]) subscriptionsByStudent[row.student_id] = new Map()
    const bySubject = subscriptionsByStudent[row.student_id]
    if (!bySubject.has(row.subject_id)) bySubject.set(row.subject_id, { price: 0, startedAt: row.started_at || null })
    const entry = bySubject.get(row.subject_id)
    entry.price = Math.max(entry.price, Number(row.monthly_price) || 0)
  }
  for (const payment of monthRes.data || []) {
    if (!PAID_STATUSES.has(payment.status || 'paid')) continue
    const monthKey = `${payment.student_id}:${monthOf(payment.month)}`
    const rows = rowsByStudentMonth[monthKey] || []
    if (!isBlockPayment(payment, rows)) continue
    const rowSubjectIds = new Set(rows.map((row) => row.subject_id))
    // Une matière arrêtée depuis garde sa part si le bloc a été reçu avant l'arrêt.
    const ended = endedInMonth(endedByStudent, payment.student_id, payment.month)
      .filter(({ removedAt }) => !payment.paid_at || new Date(payment.paid_at) <= new Date(removedAt))
      .map((row) => [row.subjectId, row])
    const covered = [...(subscriptionsByStudent[payment.student_id] || new Map()), ...ended]
      .filter(([subjectId, { startedAt }]) =>
        !rowSubjectIds.has(subjectId) && (!startedAt || !payment.paid_at || new Date(startedAt) <= new Date(payment.paid_at))
      )
    if (!covered.length) continue
    const amount = Number(payment.amount) || 0
    const total = covered.reduce((sum, [, { price }]) => sum + price, 0)
    for (const [subjectId, { price }] of covered) {
      const share = total > 0 ? Math.min(price, (amount * price) / total) : amount / covered.length
      const key = `${payment.student_id}:${subjectId}:${monthOf(payment.month)}`
      subjectPaid[key] = Math.round(((subjectPaid[key] || 0) + share) * 100) / 100
    }
  }
  // Formations : « élève:groupe:AAAA-MM » → montant encaissé.
  const enrollmentById = Object.fromEntries((formationsRes.data || []).map((row) => [row.id, row]))
  const formationPaid = {}
  for (const row of formationPaymentsRes.data || []) {
    const enrollment = enrollmentById[row.student_formation_id]
    if (!enrollment?.group_id || !PAID_STATUSES.has(row.status || 'paid')) continue
    formationPaid[`${enrollment.student_id}:${enrollment.group_id}:${monthOf(row.month)}`] = Number(row.amount) || 0
  }
  return { monthPaid, subjectPaid, formationPaid, formationRows: formationsRes.data || [] }
}

// Montant encaissé pour cet élève dans ce groupe ce mois-ci, ou null s'il n'a
// pas encore payé. Par matière : une matière réglée compte pour le prof de
// cette matière, même si l'élève doit encore les autres.
function paidAmountFor(paymentsIndex, { studentId, groupId, subjectId, isFormation, isPackage, price }, month) {
  if (!paymentsIndex) return price
  const key = monthOf(month)
  if (isFormation) {
    const amount = paymentsIndex.formationPaid[`${studentId}:${groupId}:${key}`]
    return amount === undefined ? null : amount
  }
  const monthAmount = paymentsIndex.monthPaid[`${studentId}:${key}`]
  if (isPackage) return monthAmount === undefined ? null : monthAmount
  // Matière réglée à part, ou sa part d'un paiement en bloc (voir
  // fetchPaymentsIndex) : le montant réellement encaissé, jamais le prix prévu.
  const subjectAmount = paymentsIndex.subjectPaid[`${studentId}:${subjectId}:${key}`]
  return subjectAmount === undefined ? null : subjectAmount
}

// Rejoue le contexte sur un mois donné. Retourne, par professeur, le détail des
// groupes, le montant calculé, et le montant qui fait foi pour ce mois
// (`effectiveAmount`) : le montant figé si la paie a été validée, le calcul en
// cours sinon. `snapshots` : bulletins archivés à la validation, par professeur
// (voir fetchSalarySnapshots) ; ils remplacent le détail recalculé.
export function computeTeacherSalaries(context, month, snapshots = {}) {
  const {
    teacherRows, isEmployedInMonth, studentSubjectRows, groupStudentRows,
    priceByStudentGroupSubject, priceByStudentSubject, validatedByMonth,
    cycleMap, levelMap, levelById, branchMap, subjectMap, groupById,
    studentMap, studentRowById, isPackageGroup, priceForGroup, assignmentsByTeacher,
    advancesIndex = {},
    paymentsIndex = null,
    endedByStudent = {},
    formationLevelById = {},
    formationNameById = {},
    teacherPrime = null,
    primeCycleIds = new Set(),
  } = context

  const validatedAmountByTeacher = validatedByMonth[String(month).slice(0, 7)] || {}

  const studentsByGroupSubject = {}
  // Ajoute un élève à la liste d'un groupe. `stopped` : il a arrêté depuis. Il
  // reste sur les mois qu'il a payés, puisque le professeur touche sa part de
  // cet argent. `due` : il devait ce mois-là, payé ou non.
  const addStudent = (key, { studentId, groupId, subjectId, price, stopped = false, stoppedAt = '', due = !stopped, ...kind }) => {
    const group = groupById[groupId]
    const student = studentRowById[studentId]
    const name = studentMap[studentId]
    if (!group || !student || !name) return
    if (!isEnrolledInMonth({ registrationDate: student.registration_date, createdAt: student.created_at }, month)) return
    if (group.branch_id && student.branch_id && group.branch_id !== student.branch_id) return
    if (!studentsByGroupSubject[key]) studentsByGroupSubject[key] = []
    if (studentsByGroupSubject[key].some((entry) => entry.id === studentId)) return
    const paidAmount = paidAmountFor(paymentsIndex, { studentId, groupId, subjectId, price, ...kind }, month)
    const active = student.status === 'active'
    if (paidAmount === null && !(due && active)) return
    studentsByGroupSubject[key].push({
      id: studentId,
      name,
      price,
      paid: paidAmount !== null,
      paidAmount: paidAmount ?? 0,
      registrationDate: studentRegistrationDate(student),
      stopped: stopped || !active,
      stoppedAt,
    })
  }
  for (const row of studentSubjectRows) {
    if (!row.subject_id) continue
    // Prix réellement facturé à CET élève. Repli sur le tarif standard pour un
    // élève rattaché au groupe sans abonnement — sinon il compterait pour zéro.
    // 1. le prix de cet élève dans CE groupe pour CETTE matière ;
    // 2. sinon son prix pour cette matière, quel que soit le groupe ;
    // 3. sinon le tarif du catalogue.
    const exact = priceByStudentGroupSubject[`${row.student_id}:${row.group_id}:${row.subject_id}`]
    const bySubject = priceByStudentSubject[`${row.student_id}:${row.subject_id}`]
    const price = Number.isFinite(exact)
      ? exact
      : Number.isFinite(bySubject)
        ? bySubject
        : priceForGroup(row.group_id, row.subject_id)
    addStudent(`${row.group_id}:${row.subject_id}`, { studentId: row.student_id, groupId: row.group_id, subjectId: row.subject_id, price })
  }
  // Matières arrêtées depuis : dues sur les mois d'avant l'arrêt ; le mois de
  // l'arrêt, l'élève ne reste que s'il l'a payé.
  for (const studentId of Object.keys(endedByStudent)) {
    for (const ended of endedInMonth(endedByStudent, studentId, month)) {
      if (isPackageGroup(ended.groupId)) continue
      addStudent(`${ended.groupId}:${ended.subjectId}`, {
        studentId: ended.studentId,
        groupId: ended.groupId,
        subjectId: ended.subjectId,
        price: ended.price || priceForGroup(ended.groupId, ended.subjectId),
        stopped: true,
        stoppedAt: new Date(ended.endedAt).toLocaleDateString('en-CA'), // AAAA-MM-JJ
        due: monthOf(month) < monthOf(ended.endMonth),
      })
    }
  }
  // Au forfait l'élève n'a pas de ligne par matière : son appartenance au
  // groupe suffit à le compter pour le professeur qui en a la charge. Le prix
  // est celui du niveau, le même pour tout le groupe.
  const addPackageStudent = (studentId, groupId, options) =>
    addStudent(`${groupId}:`, {
      studentId,
      groupId,
      price: priceForGroup(groupId),
      isFormation: Boolean(groupById[groupId]?.formation_level_id),
      isPackage: true,
      ...options,
    })
  for (const row of groupStudentRows) {
    if (isPackageGroup(row.group_id)) addPackageStudent(row.student_id, row.group_id)
  }
  // Formations : l'inscription fait foi. Un élève absent de group_students
  // (formation arrêtée, ou liste du groupe incomplète) serait oublié.
  for (const row of paymentsIndex?.formationRows || []) {
    if (!groupById[row.group_id]?.formation_level_id) continue
    const stopped = row.status === 'inactive'
    const enrolled = !row.enrolled_at || localMonthKey(row.enrolled_at) <= `${monthOf(month)}-01`
    addPackageStudent(row.student_id, row.group_id, { stopped, due: !stopped && enrolled })
  }

  const teachers = teacherRows.filter((t) => isEmployedInMonth(t, month)).map((t) => {
    const cycleIds = t.cycle_ids || []
    const groups = (assignmentsByTeacher[t.id] || [])
      .map((assignment) => {
        const group = groupById[assignment.groupId]
        if (!group) return null
        // Un groupe de formation n'a pas de cycle : son taux est celui de sa
        // formation. Sans lui, le professeur y gagnait 0 %.
        const formationLevel = group.formation_level_id ? formationLevelById[group.formation_level_id] : null
        const formationName = formationLevel ? formationNameById[formationLevel.formation_id] || 'Formation' : ''
        const cycleId = formationLevel ? formationRateKey(formationLevel.formation_id) : levelById[group.level_id]?.cycle_id
        const rate = t.remuneration_type === 'pourcentage' ? Number(t.cycle_rates?.[cycleId] ?? 0) : 0
        const roster = studentsByGroupSubject[assignment.key] || []
        const students = roster.map((entry) => entry.name)
        // Somme réellement ENCAISSÉE ce mois-ci : c'est elle qui sert au calcul
        // du salaire. Un élève qui n'a pas encore payé compte pour 0 DH ; le
        // salaire augmente au fil des validations de paiement. Une remise ou un
        // demi-mois s'y reflète puisque c'est le montant encaissé qui compte.
        const revenue = roster.reduce((sum, entry) => sum + (Number(entry.paidAmount) || 0), 0)
        const paidCount = roster.filter((entry) => entry.paid).length
        // Prime : sur les élèves qui ont payé ce mois-ci, groupe par groupe.
        const prime = !formationLevel && primeCycleIds.has(cycleId)
          ? groupPrimeOf(paidCount, teacherPrime)
          : { students: 0, amount: 0 }
        return {
          id: assignment.key,
          name: group.name,
          subject: formationLevel
            ? 'Formation'
            : isPackageGroup(group.id)
              ? 'Toutes les matières'
              : subjectMap[assignment.subjectId || group.subject_id] || '—',
          level: formationLevel ? `${formationName} · ${formationLevel.name}` : levelMap[group.level_id] || '—',
          branch: branchMap[group.branch_id] || '—',
          cycleId,
          rate,
          price: priceForGroup(group.id, assignment.subjectId),
          students,
          studentsCount: students.length,
          paidCount,
          revenue,
          prime: prime.amount,
          primeStudents: prime.students,
          primeThreshold: Number(teacherPrime?.threshold) || 0,
          primePerStudent: Number(teacherPrime?.amountPerStudent) || 0,
          // Prix par élève, pour le journal imprimé : il doit montrer ce que
          // l'élève paie vraiment, pas le tarif du catalogue.
          // `price` est ce qui a été encaissé (0 tant que l'élève n'a pas payé),
          // `expectedPrice` ce qu'il doit.
          studentPrices: roster.map((entry) => ({
            name: entry.name,
            price: Number(entry.paidAmount) || 0,
            expectedPrice: Number(entry.price) || 0,
            paid: entry.paid,
            registrationDate: entry.registrationDate,
            ...(entry.stopped ? { stopped: true, stoppedAt: entry.stoppedAt } : {}),
          })),
        }
      })
      .filter(Boolean)
    const levels = [...new Set(groups.map((g) => g.level).filter((level) => level !== '—'))]
    const validated = Object.prototype.hasOwnProperty.call(validatedAmountByTeacher, t.id)
    const monthAdvances = advancesIndex[t.id]?.[String(month).slice(0, 7)] || []
    const advancesTotal = monthAdvances.reduce((sum, advance) => sum + advance.amount, 0)
    const computed = calculateSalary(
      {
        paymentType: t.remuneration_type,
        fixed_salary: t.fixed_salary,
        remuneration_amount: t.remuneration_amount,
        cycle_rates: t.cycle_rates || {},
      },
      groups
    )
    const effectiveAmount = validated ? validatedAmountByTeacher[t.id] : computed
    const snapshot = validated ? snapshots[t.id] : null
    return {
      id: t.id,
      name: `${t.first_name} ${t.last_name}`.trim(),
      phone: t.phone || '',
      branch_id: t.branch_id,
      paymentType: t.remuneration_type,
      type: t.remuneration_type === 'fixe' ? 'Fixe' : 'Pourcentage',
      fixed_salary: t.fixed_salary,
      remuneration_amount: t.remuneration_amount,
      cycle_rates: t.cycle_rates || {},
      cycles: cycleIds.map((id) => cycleMap[id]).filter(Boolean),
      levels,
      groups,
      departureDate: t.status === 'active' ? '' : t.departure_date || '',
      primeTotal: groups.reduce((sum, group) => sum + (group.prime || 0), 0),
      // Avances versées sur le salaire de ce mois : déduites du net à verser
      // (voir netToPay dans salaryUtils).
      advances: monthAdvances,
      advancesTotal,
      // Bulletin validé : groupes, élèves, taux et avances du jour de la
      // validation, à la place du calcul d'aujourd'hui.
      ...(snapshot || {}),
      validated,
      archived: Boolean(snapshot),
      // Le montant validé fait toujours foi. `detailAmount` est le total du
      // détail affiché, pour signaler un écart (voir salaryDetailNote).
      amount: effectiveAmount,
      effectiveAmount,
      detailAmount: snapshot ? snapshot.amount : computed,
    }
  })

  return {
    teachers,
    branchMap,
    validatedTeacherIds: Object.keys(validatedAmountByTeacher),
    validatedAmountByTeacher,
  }
}

// Bulletins archivés d'un mois. Lus à part et pour un seul mois : ils portent la
// liste des élèves de chaque groupe, trop lourde pour les écrans qui couvrent
// l'année entière et n'ont besoin que des montants.
async function fetchSalarySnapshots(month) {
  const { data, error } = await supabase
    .from('teacher_salaries')
    .select('teacher_id, details')
    .eq('month', month)
    .eq('status', 'paid')
  if (isMissingColumn(error, 'details')) return { snapshots: {}, missingDetails: true }
  if (error) throw new Error(error.message)
  return {
    snapshots: Object.fromEntries((data || []).filter((row) => row.details).map((row) => [row.teacher_id, row.details])),
    missingDetails: false,
  }
}

// Raccourci pour les écrans qui n'ont besoin que d'un mois.
export async function fetchTeacherSalaries({ month }) {
  const [context, { snapshots, missingDetails }] = await Promise.all([fetchSalaryContext(), fetchSalarySnapshots(month)])
  return { ...computeTeacherSalaries(context, month, snapshots), missingDetails }
}
