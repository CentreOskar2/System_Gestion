import { supabase } from '../../../supabaseClient'
import { fetchAllRows } from '../../../utils/fetchAllRows'
import { uploadImage } from '../../../utils/storage'
import { syncStudentFormations, formationRowPrice } from '../../Formations/formationsApi'
import { accountingDayBucket, normalizePaymentDay } from '../../Accounting/monthUtils'

// Les lignes de formation du formulaire, traduites pour la couche d'accès aux
// données. Le prix mensuel est résolu ici : standard figé à la sélection, ou
// prix manuel accordé à cet élève.
function formationRowsOf(form) {
  return (form?.formations || [])
    .filter((row) => row?.formationLevelId)
    .map((row) => ({
      formationLevelId: row.formationLevelId,
      groupId: row.groupId || null,
      teacherId: row.teacherId || null,
      priceType: row.priceType === 'manual' ? 'manual' : 'standard',
      monthlyPrice: formationRowPrice(row),
    }))
}

export async function fetchCatalog() {
  const [cycles, levels, studyBranches, subjects, teachers, teacherSubjects, teacherLevels, teacherGroupSubjects, groups, groupStudents, tariffs, branches, userBranches] =
    await Promise.all([
      supabase.from('cycles').select('*').order('name'),
      supabase.from('levels').select('*').order('name'),
      supabase.from('study_branches').select('*').order('name'),
      supabase.from('subjects').select('*').order('name'),
      supabase.from('teachers').select('*').order('first_name'),
      supabase.from('teacher_subjects').select('teacher_id, subject_id'),
      supabase.from('teacher_levels').select('teacher_id, level_id'),
      supabase.from('teacher_group_subjects').select('group_id, subject_id, teacher_id'),
      supabase.from('groups').select('*').order('name'),
      // FK nommée explicitement : une clé étrangère en double avait rendu cette
      // jointure ambiguë et fait échouer fetchCatalog (corrigé par la migration 003).
      // Nommer la contrainte protège d'une éventuelle réapparition du doublon.
      // Lue par pages : la table peut dépasser la limite de 1000 lignes (voir fetchAllRows).
      fetchAllRows(() =>
        supabase
          .from('group_students')
          .select('group_id, student_id, students!group_students_student_id_fkey(first_name, last_name)')
          .order('student_id')
          .order('group_id')
      ),
      supabase.from('tariffs').select('level_id, subject_id, price'),
      supabase.from('branches').select('id, name').order('name'),
      supabase.from('user_branches').select('branch_id'),
    ])

  const firstError = [cycles, levels, studyBranches, subjects, teachers, teacherSubjects, teacherLevels, teacherGroupSubjects, groups, groupStudents, tariffs, branches, userBranches].find((r) => r.error)
  if (firstError) throw new Error(firstError.error.message)

  const cycleByName = Object.fromEntries((cycles.data || []).map((c) => [c.name, c]))
  const cycleById = Object.fromEntries((cycles.data || []).map((c) => [c.id, c]))
  const levelByName = Object.fromEntries((levels.data || []).map((l) => [l.name, l]))
  const subjectsByName = Object.fromEntries((subjects.data || []).map((s) => [s.name, s]))
  const teachersById = Object.fromEntries((teachers.data || []).map((t) => [t.id, t]))

  const levelsByCycle = {}
  for (const level of levels.data || []) {
    const cycle = cycleByName[cycleNameOf(level, cycles.data)]
    const key = cycle?.name || ''
    if (!key) continue
    if (!levelsByCycle[key]) levelsByCycle[key] = []
    levelsByCycle[key].push(level.name)
  }
  for (const key of Object.keys(levelsByCycle)) levelsByCycle[key].sort()

  const branchesByLevel = {}
  for (const sb of studyBranches.data || []) {
    const level = levels.data?.find((l) => l.id === sb.level_id)
    if (!level) continue
    if (!branchesByLevel[level.name]) branchesByLevel[level.name] = []
    branchesByLevel[level.name].push(sb.name)
  }
  for (const key of Object.keys(branchesByLevel)) branchesByLevel[key].sort()

  const filiereEntry = (sb) => ({ id: sb.id, name: sb.name, level_id: sb.level_id })
  const filiereById = Object.fromEntries((studyBranches.data || []).map((sb) => [sb.id, filiereEntry(sb)]))
  const filiereByName = Object.fromEntries((studyBranches.data || []).map((sb) => [sb.name, filiereEntry(sb)]))

  const teachersByName = {}
  for (const t of teachers.data || []) {
    teachersByName[`${t.first_name} ${t.last_name}`] = t
  }

  const teachersBySubject = {}
  for (const row of teacherSubjects.data || []) {
    if (!teachersBySubject[row.subject_id]) teachersBySubject[row.subject_id] = []
    teachersBySubject[row.subject_id].push(row.teacher_id)
  }

  const teachersByLevel = {}
  for (const row of teacherLevels.data || []) {
    if (!teachersByLevel[row.level_id]) teachersByLevel[row.level_id] = []
    teachersByLevel[row.level_id].push(row.teacher_id)
  }

  const studentsByGroup = {}
  for (const row of groupStudents.data || []) {
    const student = row.students
    if (!student) continue
    const name = `${student.first_name || ''} ${student.last_name || ''}`.trim()
    if (!studentsByGroup[row.group_id]) studentsByGroup[row.group_id] = []
    if (name) studentsByGroup[row.group_id].push(name)
  }

  const groupsBySubject = {}
  for (const g of groups.data || []) {
    const subject = subjectsById(g.subject_id, subjects.data)
    if (!subject) continue
    if (!groupsBySubject[subject.name]) groupsBySubject[subject.name] = []
    groupsBySubject[subject.name].push({
      id: g.id,
      name: g.name,
      subject_id: g.subject_id,
      level_id: g.level_id,
      teacher_id: g.teacher_id,
      capacity: g.capacity,
      student_count: (studentsByGroup[g.id] || []).length,
      students: studentsByGroup[g.id] || [],
      status: g.status,
    })
  }
  for (const key of Object.keys(groupsBySubject)) groupsBySubject[key].sort((a, b) => a.name.localeCompare(b.name))

  const groupEntry = (g) => ({
    id: g.id,
    name: g.name,
    subject_id: g.subject_id,
    level_id: g.level_id,
    filiere_id: g.filiere_id,
    teacher_id: g.teacher_id,
    capacity: g.capacity,
    student_count: (studentsByGroup[g.id] || []).length,
    students: studentsByGroup[g.id] || [],
    status: g.status,
  })

  const groupsById = Object.fromEntries((groups.data || []).map((g) => [g.id, g]))

  const groupsByLevel = {}
  for (const g of groups.data || []) {
    const levelRow = levels.data?.find((l) => l.id === g.level_id)
    if (!levelRow) continue
    const levelName = levelRow.name
    if (!groupsByLevel[levelName]) groupsByLevel[levelName] = []
    groupsByLevel[levelName].push(groupEntry(g))
  }
  for (const key of Object.keys(groupsByLevel)) groupsByLevel[key].sort((a, b) => a.name.localeCompare(b.name))

  const teacherByGroupSubject = {}
  for (const row of teacherGroupSubjects.data || []) {
    teacherByGroupSubject[`${row.group_id}:${row.subject_id}`] = row.teacher_id
  }

  const tariffsByLevelSubject = {}
  for (const row of tariffs.data || []) {
    if (!tariffsByLevelSubject[row.level_id]) tariffsByLevelSubject[row.level_id] = {}
    tariffsByLevelSubject[row.level_id][row.subject_id] = Number(row.price)
  }

  return {
    cycles: cycles.data || [],
    levels: levels.data || [],
    cycleByName,
    cycleById,
    levelByName,
    levelsByCycle,
    branchesByLevel,
    filiereById,
    filiereByName,
    subjects: subjects.data || [],
    subjectsByName,
    teachers: (teachers.data || []).map((t) => ({ id: t.id, name: `${t.first_name} ${t.last_name}` })),
    teachersById,
    teachersByName,
    teachersBySubject,
    teachersByLevel,
    groups: groups.data || [],
    groupsById,
    groupsBySubject,
    groupsByLevel,
    teacherByGroupSubject,
    tariffsByLevelSubject,
    branches: branches.data || [],
    defaultBranchId: userBranches.data?.[0]?.branch_id || branches.data?.[0]?.id || null,
  }
}

function cycleNameOf(level, cycles) {
  return cycles.find((c) => c.id === level.cycle_id)?.name || ''
}

function subjectsById(id, subjects) {
  return subjects.find((s) => s.id === id)
}

// Cycles au forfait (préscolaire, primaire) : l'élève suit tout le niveau et
// paie un prix unique. Il n'y a donc ni matière à choisir ni tarif par matière.
export function isPackageLevel(catalog, levelName) {
  const level = catalog?.levelByName?.[levelName]
  if (!level) return false
  return Boolean(catalog.cycleById?.[level.cycle_id]?.has_fixed_price)
}

export function packagePrice(catalog, levelName) {
  const level = catalog?.levelByName?.[levelName]
  return level?.fixed_price != null ? Number(level.fixed_price) : 0
}

// Le forfait du niveau, sauf remise saisie à l'inscription pour cet élève.
export function packageAmount(form, catalog) {
  if (form?.packagePriceType === 'manual') {
    const manual = Number(form.packageManualPrice)
    return Number.isFinite(manual) && manual >= 0 ? manual : 0
  }
  return packagePrice(catalog, form?.level)
}

export function getPrice(catalog, levelName, subjectName) {
  const level = catalog.levelByName[levelName]
  const subject = catalog.subjectsByName[subjectName]
  if (level && subject) {
    const tariff = catalog.tariffsByLevelSubject[level.id]?.[subject.id]
    if (tariff != null) return tariff
  }
  return 0
}

// Le calcul se faisait avant côté client : lire tous les élèves, prendre le
// plus grand suffixe, ajouter 1. Deux défauts, l'un dépendant de l'autre :
//
//   - la lecture passe par les règles de sécurité de la table students, qui
//     limitent un compte non-admin à sa propre succursale (à raison — un
//     élève appartient réellement à une succursale). Chaque succursale
//     calculait donc "son" maximum sans jamais voir celui de l'autre, et les
//     deux retombaient sans arrêt sur les mêmes numéros ;
//   - même sans ça, deux inscriptions lancées à quelques secondes d'écart
//     pouvaient lire le même maximum avant que l'une des deux n'ait fini
//     d'écrire, et recevoir le même numéro suivant.
//
// La migration 033 déplace ce calcul dans une fonction en base (compteur
// dédié, incrémenté par un UPDATE ... RETURNING) : atomique par construction
// — deux appels simultanés sont sérialisés par PostgreSQL lui-même — et
// exécutée avec les droits du propriétaire de la fonction, donc indépendante
// de la succursale de qui l'appelle. Une contrainte d'unicité sur la colonne
// rend en plus toute collision structurellement impossible, même si un bug
// venait à réapparaître ailleurs.
export async function nextRegistrationNumber() {
  const { data, error } = await supabase.rpc('next_registration_number')
  if (error) throw new Error(error.message)
  return data
}

async function ensureFiliere(levelId, name) {
  const { data, error } = await supabase
    .from('study_branches')
    .select('id')
    .eq('level_id', levelId)
    .eq('name', name)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (data) return data.id
  const { data: inserted, error: insertError } = await supabase
    .from('study_branches')
    .insert({ level_id: levelId, name })
    .select('id')
    .single()
  if (insertError) throw new Error(insertError.message)
  return inserted.id
}

function subjectDetailsFor(form, catalog, subjectName) {
  const details = form.subjectDetails?.[subjectName] || {}
  const teacher = details.teacher ? catalog.teachersByName[details.teacher] : null
  // Le groupe est identifié par son id dès qu'on l'a. La recherche par nom ne
  // reste qu'un repli pour les données anciennes : plusieurs groupes peuvent
  // porter le même nom, et `find` renverrait alors le mauvais.
  const group = details.group_id
    ? catalog.groupsById?.[details.group_id] || null
    : details.group
      ? Object.values(catalog.groupsById || {}).find((g) => g.name === details.group) || null
      : null
  const subject = catalog.subjectsByName[subjectName]
  const standardPrice = getPrice(catalog, form.level, subjectName)
  const monthlyPrice = details.priceType === 'manual' ? Number(details.manualPrice || 0) : standardPrice
  return {
    subject_id: subject?.id || null,
    teacher_id: teacher?.id || null,
    group_id: group?.id || null,
    pricing_type: details.priceType === 'manual' ? 'manual' : 'standard',
    monthly_price: Number.isFinite(monthlyPrice) ? monthlyPrice : 0,
  }
}

// Prix mensuel d'une matière pour cet élève (manuel ou tarif du niveau).
export function subjectMonthlyPrice(form, catalog, subjectName) {
  return subjectDetailsFor(form, catalog, subjectName).monthly_price
}

export function teacherForGroupSubject(catalog, groupId, subjectName) {
  if (!groupId || !subjectName) return ''
  const subject = catalog.subjectsByName?.[subjectName]
  if (subject) {
    const teacherId = catalog.teacherByGroupSubject?.[`${groupId}:${subject.id}`]
    const teacher = teacherId && catalog.teachersById?.[teacherId]
    if (teacher) return `${teacher.first_name} ${teacher.last_name}`.trim()
  }
  const group = catalog.groupsById?.[groupId]
  const groupTeacher = group?.teacher_id && catalog.teachersById?.[group.teacher_id]
  return groupTeacher ? `${groupTeacher.first_name} ${groupTeacher.last_name}`.trim() : ''
}

async function syncGroupSubjectRows(studentId, rows) {
  const { data: existing } = await supabase
    .from('student_group_subjects')
    .select('group_id, subject_id')
    .eq('student_id', studentId)
  const oldKeys = new Set((existing || []).map((r) => `${r.group_id}:${r.subject_id}`))
  const newKeys = new Set(rows.map((r) => `${r.group_id}:${r.subject_id}`))
  for (const key of oldKeys) {
    if (newKeys.has(key)) continue
    const [group_id, subject_id] = key.split(':')
    const { error } = await supabase
      .from('student_group_subjects')
      .delete()
      .eq('student_id', studentId)
      .eq('group_id', group_id)
      .eq('subject_id', subject_id)
    if (error) throw new Error(error.message)
  }
  const toAdd = rows.filter((r) => !oldKeys.has(`${r.group_id}:${r.subject_id}`))
  if (toAdd.length > 0) {
    const { error } = await supabase.from('student_group_subjects').insert(toAdd)
    if (error) throw new Error(error.message)
  }
}

// Date à partir de laquelle chaque matière est facturée (migration 039). Les
// lignes sont supprimées puis recréées à chaque enregistrement : une matière
// déjà suivie reprend donc sa date d'origine. Une matière ajoutée après
// l'inscription démarre à `startedAt` (maintenant par défaut) : elle devient
// due à partir de ce mois, sans rendre impayés les mois déjà réglés sans elle.
// À l'inscription (aucune ligne existante), null = depuis la date d'inscription.
function withStartDates(newSubs, existing, startedAt) {
  const previous = new Map((existing || []).map((row) => [row.subject_id, row.started_at ?? null]))
  const fallback = startedAt ?? ((existing || []).length > 0 ? new Date().toISOString() : null)
  return newSubs.map((sub) => ({
    ...sub,
    started_at: previous.has(sub.subject_id) ? previous.get(sub.subject_id) : fallback,
  }))
}

// Historique des matières retirées (migration 045). Tant que la migration
// n'est pas appliquée, la table n'existe pas : on enregistre les matières
// sans historique plutôt que de bloquer la modification.
const SUBSCRIPTION_ENDS = 'student_subscription_ends'
// Table absente uniquement (42P01 côté Postgres, PGRST205 côté PostgREST) :
// une colonne inconnue ou un refus d'accès restent de vraies erreurs.
export function isMissingTableError(error) {
  if (!error) return false
  return error.code === '42P01' || error.code === 'PGRST205' || /relation .* does not exist/i.test(error.message || '')
}

// Mois (heure locale) d'un horodatage, 'AAAA-MM'.
function localMonthOf(value) {
  const date = value ? new Date(value) : new Date()
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

const SUBSCRIPTION_HISTORY_FIELDS = 'id, group_id, subject_id, teacher_id, pricing_type, monthly_price, started_at'

// Matières retirées par cet enregistrement : gardées dans l'historique avec
// leur prix et leur date de début, pour que les mois d'avant le retrait les
// affichent encore (page Frais de scolarité). `changedAt` : moment du
// retrait — la matière n'est plus due à partir de ce mois-là.
//
// Une matière remise au plus tard le mois de son retrait (retrait par erreur)
// reprend sa date de début d'origine, et ce retrait est effacé : rien n'a
// changé pour elle. `newSubs` est complété en place (started_at).
// Renvoie la fonction qui efface ces retraits, à appeler une fois les
// matières enregistrées.
async function recordRemovedSubjects(studentId, existing, newSubs, changedAt) {
  const keptIds = new Set(newSubs.map((sub) => sub.subject_id))
  const existingIds = new Set((existing || []).map((row) => row.subject_id))
  const removed = (existing || []).filter((row) => row.subject_id && !keptIds.has(row.subject_id))
  const added = newSubs.filter((sub) => sub.subject_id && !existingIds.has(sub.subject_id))
  const noop = async () => {}

  let undoneIds = []
  if (added.length > 0) {
    const { data: ends, error } = await supabase
      .from(SUBSCRIPTION_ENDS)
      .select('id, subject_id, started_at, ended_at')
      .eq('student_id', studentId)
      .in('subject_id', added.map((sub) => sub.subject_id))
    if (error && !isMissingTableError(error)) throw new Error(error.message)
    for (const sub of added) {
      const startMonth = sub.started_at ? localMonthOf(sub.started_at) : ''
      const end = (ends || [])
        .filter((row) => row.subject_id === sub.subject_id && (!startMonth || startMonth <= localMonthOf(row.ended_at)))
        .sort((a, b) => new Date(b.ended_at) - new Date(a.ended_at))[0]
      if (!end) continue
      sub.started_at = end.started_at ?? null
      undoneIds.push(end.id)
    }
  }

  if (removed.length > 0) {
    const endedAt = changedAt || new Date().toISOString()
    const { error } = await supabase.from(SUBSCRIPTION_ENDS).insert(
      removed.map((row) => ({
        student_id: studentId,
        subject_id: row.subject_id,
        started_at: row.started_at ?? null,
        ended_at: endedAt,
        pricing_type: row.pricing_type || 'standard',
        monthly_price: row.monthly_price ?? null,
        group_id: row.group_id || null,
        teacher_id: row.teacher_id || null,
      }))
    )
    if (error && !isMissingTableError(error)) throw new Error(error.message)
  }

  if (undoneIds.length === 0) return noop
  return async () => {
    const { error } = await supabase.from(SUBSCRIPTION_ENDS).delete().in('id', undoneIds)
    if (error && !isMissingTableError(error)) throw new Error(error.message)
  }
}

export async function syncSubscriptions(studentId, form, catalog, { startedAt } = {}) {
  const { data: existing, error: fetchError } = await supabase
    .from('student_subscriptions')
    .select(SUBSCRIPTION_HISTORY_FIELDS)
    .eq('student_id', studentId)
  if (fetchError) throw new Error(fetchError.message)

  const newSubs = withStartDates(
    form.chosen.map((name) => ({ student_id: studentId, ...subjectDetailsFor(form, catalog, name) })),
    existing,
    startedAt
  )
  // Une matière retirée depuis la modale d'un mois l'est à partir de ce
  // mois-là, comme une matière ajoutée y commence (startedAt).
  const clearUndoneEnds = await recordRemovedSubjects(studentId, existing, newSubs, startedAt)
  const newGroupIds = newSubs.map((sub) => sub.group_id).filter(Boolean)

  const oldGroupIds = (existing || []).map((row) => row.group_id).filter(Boolean)
  const toRemove = oldGroupIds.filter((id) => !newGroupIds.includes(id))
  const toAdd = newGroupIds.filter((id) => !oldGroupIds.includes(id))

  if (toRemove.length > 0) {
    const { error } = await supabase
      .from('group_students')
      .delete()
      .eq('student_id', studentId)
      .in('group_id', toRemove)
    if (error) throw new Error(error.message)
  }
  if (toAdd.length > 0) {
    const { error } = await supabase
      .from('group_students')
      .insert(toAdd.map((group_id) => ({ student_id: studentId, group_id })))
    if (error) throw new Error(error.message)
  }

  if ((existing || []).length > 0) {
    const { error } = await supabase.from('student_subscriptions').delete().eq('student_id', studentId)
    if (error) throw new Error(error.message)
  }

  if (newSubs.length > 0) {
    const { error } = await supabase.from('student_subscriptions').insert(newSubs)
    if (error) throw new Error(error.message)
  }
  await clearUndoneEnds()

  await syncGroupSubjectRows(
    studentId,
    newSubs
      .filter((sub) => sub.group_id && sub.subject_id)
      .map((sub) => ({ student_id: studentId, group_id: sub.group_id, subject_id: sub.subject_id }))
  )
}

export async function syncGroupSelections(studentId, form, catalog) {
  const selections = form.groupSelections || []

  const groupSubjectRows = []
  for (const sel of selections) {
    for (const name of sel.subjectNames) {
      const subject = catalog.subjectsByName?.[name]
      if (!subject) continue
      groupSubjectRows.push({ student_id: studentId, group_id: sel.groupId, subject_id: subject.id })
    }
  }

  const newGroupIds = [...new Set(selections.map((sel) => sel.groupId))]
  const { data: gsExisting } = await supabase
    .from('group_students')
    .select('group_id')
    .eq('student_id', studentId)
  const oldGroupIds = new Set((gsExisting || []).map((r) => r.group_id))
  for (const groupId of oldGroupIds) {
    if (!newGroupIds.includes(groupId)) {
      const { error } = await supabase
        .from('group_students')
        .delete()
        .eq('student_id', studentId)
        .eq('group_id', groupId)
      if (error) throw new Error(error.message)
    }
  }
  for (const groupId of newGroupIds) {
    if (!oldGroupIds.has(groupId)) {
      const { error } = await supabase
        .from('group_students')
        .insert({ student_id: studentId, group_id: groupId })
      if (error) throw new Error(error.message)
    }
  }

  await syncGroupSubjectRows(studentId, groupSubjectRows)

  const { data: existingSubs, error: subsError } = await supabase
    .from('student_subscriptions')
    .select(SUBSCRIPTION_HISTORY_FIELDS)
    .eq('student_id', studentId)
  if (subsError) throw new Error(subsError.message)

  const newSubs = withStartDates(
    form.chosen.map((name) => ({ student_id: studentId, ...subjectDetailsFor(form, catalog, name) })),
    existingSubs
  )
  // Retrait depuis la fiche de l'élève : à partir de maintenant.
  const clearUndoneEnds = await recordRemovedSubjects(studentId, existingSubs, newSubs, new Date().toISOString())

  const { error: delError } = await supabase
    .from('student_subscriptions')
    .delete()
    .eq('student_id', studentId)
  if (delError) throw new Error(delError.message)

  if (newSubs.length > 0) {
    const { error } = await supabase.from('student_subscriptions').insert(newSubs)
    if (error) throw new Error(error.message)
  }
  await clearUndoneEnds()
}

async function resolveCycleId(form, catalog) {
  const level = catalog.levelByName[form.level]
  if (!level) return null
  if (level.cycle_id) {
    const cycle = catalog.cycleById?.[level.cycle_id]
    return cycle?.id || level.cycle_id
  }
  const { data, error } = await supabase
    .from('levels')
    .select('cycle_id')
    .eq('id', level.id)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data?.cycle_id || null
}

export function computeDuMois(form, catalog) {
  // Au forfait le prix couvre le niveau entier : il ne se cumule pas par matière.
  if (isPackageLevel(catalog, form.level)) return packageAmount(form, catalog)
  return (form.chosen || []).reduce((sum, name) => {
    const price = subjectDetailsFor(form, catalog, name).monthly_price
    return sum + (Number.isFinite(price) ? price : 0)
  }, 0)
}

// Frais d'inscription saisis à l'inscription : montant dû (modifiable, par
// défaut celui des réglages) et somme encaissée tout de suite selon le choix
// « tout payer », « avance » ou « plus tard ». error est vide si la saisie est valide.
export function enrollmentRegistrationFee(form, defaultAmount) {
  const dueText = form.registrationFeeAmount ?? String(defaultAmount ?? '')
  const due = Number(dueText)
  if (String(dueText).trim() === '' || !Number.isFinite(due) || due < 0) {
    return { due: 0, paid: 0, error: "Saisissez un montant de frais d'inscription valide." }
  }
  const mode = form.registrationFeeMode || 'full'
  if (mode === 'later') return { due, paid: 0, error: '' }
  if (mode === 'full') return { due, paid: due, error: '' }
  const advance = Number(form.registrationFeeAdvance)
  if (!String(form.registrationFeeAdvance || '').trim() || !Number.isFinite(advance) || advance <= 0 || advance > due) {
    return { due, paid: 0, error: `Saisissez une avance comprise entre 1 et ${due.toLocaleString('fr-FR')} DH.` }
  }
  return { due, paid: advance, error: '' }
}

function studentPayload(form, catalog, filiereId, cycleId, status = 'active') {
  const level = catalog.levelByName[form.level]
  return {
    branch_id: form.branch_id || catalog.defaultBranchId,
    first_name: form.firstName,
    last_name: form.lastName,
    cycle_id: cycleId,
    level_id: level?.id || null,
    filiere_id: filiereId,
    registration_number: form.code,
    phone1: form.phone || null,
    phone2: form.phone2 || null,
    registration_date: form.registrationDate || null,
    payment_day: normalizePaymentDay(form.paymentDay),
    address: form.address || null,
    school_origin: form.school || null,
    class_in_school: form.schoolClass || null,
    medical_notes: form.alerts || null,
    du_mois: computeDuMois(form, catalog),
    status,
  }
}

export async function createEnrollment(form, catalog) {
  let filiereId = null
  const level = catalog.levelByName[form.level]
  if (form.track && level?.id) filiereId = await ensureFiliere(level.id, form.track)
  const cycleId = await resolveCycleId(form, catalog)

  const { data, error } = await supabase
    .from('students')
    .insert(studentPayload(form, catalog, filiereId, cycleId))
    .select('id')
    .single()
  if (error) throw new Error(error.message)

  await syncGroupSelections(data.id, form, catalog)
  await syncStudentFormations(data.id, formationRowsOf(form), { enrolledAt: form.registrationDate || null })

  let photoUrl = null
  if (form.photoFile) {
    photoUrl = await uploadImage({ entity: 'students', id: data.id, file: form.photoFile })
    if (photoUrl) {
      const { error: photoError } = await supabase
        .from('students')
        .update({ photo_url: photoUrl })
        .eq('id', data.id)
      if (photoError) throw new Error(photoError.message)
    }
  }

  return { id: data.id, photoUrl }
}

export async function updateEnrollment(studentId, form, catalog, status = 'active') {
  let filiereId = null
  const level = catalog.levelByName[form.level]
  if (form.track && level?.id) filiereId = await ensureFiliere(level.id, form.track)
  const cycleId = await resolveCycleId(form, catalog)

  const { error } = await supabase
    .from('students')
    .update(studentPayload(form, catalog, filiereId, cycleId, status))
    .eq('id', studentId)
  if (error) throw new Error(error.message)

  await syncGroupSelections(studentId, form, catalog)
  // Une formation ajoutée en modifiant l'élève commence le jour de l'ajout, pas
  // à sa date d'inscription scolaire : sinon les mois déjà passés ressortiraient
  // impayés. Une date d'inscription à venir (pré-inscription) reste le départ.
  const today = accountingDayBucket(new Date())
  const formationStart = form.registrationDate && form.registrationDate > today ? form.registrationDate : today
  await syncStudentFormations(studentId, formationRowsOf(form), { enrolledAt: formationStart })

  if (form.photoFile) {
    const photoUrl = await uploadImage({ entity: 'students', id: studentId, file: form.photoFile })
    if (photoUrl) {
      const { error: photoError } = await supabase
        .from('students')
        .update({ photo_url: photoUrl })
        .eq('id', studentId)
      if (photoError) throw new Error(photoError.message)
    }
  }

  return { id: studentId }
}

// Suppression définitive d'un élève, avec tout ce qui lui est rattaché.
//
// Les lignes filles sont retirées explicitement, dans l'ordre, plutôt que de
// compter sur un ON DELETE CASCADE : selon que la migration 030 a été appliquée
// ou non, les clés étrangères sont en cascade ou en NO ACTION, et dans le second
// cas PostgreSQL refuserait la suppression. Cette façon de faire marche dans les
// deux cas.
//
// student_formations est supprimée en dernier des filles : ses paiements
// (formation_payments) partent en cascade avec elle, comme le déclare la
// migration 031.
const STUDENT_CHILD_TABLES = [
  'student_events',
  'student_grades',
  'payment_reminders',
  'student_payments',
  'registration_fee_payments',
  'registration_fees',
  'student_group_subjects',
  'student_subscriptions',
  'group_students',
  'student_formations',
]

// Succursales assignées à un utilisateur (page Utilisateurs). Une secrétaire
// ne peut supprimer que les élèves de ces succursales (voir StudentsPage).
export async function fetchUserBranchIds(userId) {
  if (!userId) return []
  const { data, error } = await supabase.from('user_branches').select('branch_id').eq('user_id', userId)
  if (error) throw new Error(error.message)
  return (data || []).map((row) => row.branch_id).filter(Boolean)
}

export async function deleteStudentCompletely(studentId) {
  if (!studentId) throw new Error('Élève introuvable.')

  for (const table of STUDENT_CHILD_TABLES) {
    const { error } = await supabase.from(table).delete().eq('student_id', studentId)
    // Une table absente (migration non passée) ne doit pas bloquer la
    // suppression ; toute autre erreur, si.
    if (error && !/does not exist|schema cache/i.test(error.message)) {
      throw new Error(`Suppression impossible (${table}) : ${error.message}`)
    }
  }

  const { error } = await supabase.from('students').delete().eq('id', studentId)
  if (error) throw new Error(error.message)
}

// Recherche destinée à l'écran de suppression : on renvoie de quoi distinguer
// deux homonymes — matricule, niveau, succursale, date d'inscription.
export async function searchStudentsForDeletion(term) {
  const cleaned = String(term || '').trim()
  if (cleaned.length < 2) return []

  // `%` et `_` sont les jokers de ILIKE : on les neutralise pour qu'une
  // recherche contenant un souligné ne renvoie pas n'importe quoi.
  const escaped = cleaned.replace(/[%_]/g, (char) => '\\' + char)
  const { data, error } = await supabase
    .from('students')
    .select('id, first_name, last_name, registration_number, registration_date, created_at, status, levels(name), branches(name)')
    .or(`first_name.ilike.%${escaped}%,last_name.ilike.%${escaped}%,registration_number.ilike.%${escaped}%`)
    .order('last_name')
    .limit(25)
  if (error) throw new Error(error.message)

  return (data || []).map((row) => ({
    id: row.id,
    name: `${row.first_name || ''} ${row.last_name || ''}`.trim(),
    code: row.registration_number || '',
    level: row.levels?.name || '',
    branch: row.branches?.name || '',
    active: row.status === 'active',
    registeredAt: row.registration_date || (row.created_at || '').slice(0, 10),
  }))
}

export async function setStudentStatus(studentId, status) {
  const { error } = await supabase.from('students').update({ status }).eq('id', studentId)
  if (error) throw new Error(error.message)
}

async function setAllStudentsStatus(status, branchId = null) {
  let query = supabase.from('students').update({ status }).neq('status', status)
  if (branchId && branchId !== 'all') query = query.eq('branch_id', branchId)
  const { error } = await query
  if (error) throw new Error(error.message)
}

export async function deactivateAllStudents(branchId = null) {
  await setAllStudentsStatus('inactive', branchId)
}

export async function reactivateAllStudents(branchId = null) {
  await setAllStudentsStatus('active', branchId)
}

// Groupes et formations de chaque élève, par identifiant d'élève : de quoi le
// retrouver dans les filtres (voir useStudentFilters).
export async function fetchStudentMemberships() {
  // Appartenance reelle aux groupes. `groupSelections` ci-dessous est deduit des
  // abonnements par matiere (student_subscriptions) : il sert au formulaire
  // d'inscription et ne doit pas changer. Mais un eleve ajoute a un groupe
  // depuis la page Groupes n'a pas d'abonnement, il etait donc introuvable par
  // le filtre « groupe » de la liste des eleves. group_students fait foi sur la
  // question « qui est dans ce groupe ».
  const { data: memberships, error: membershipsError } = await fetchAllRows(() =>
    supabase
      .from('group_students')
      .select('group_id, student_id')
      .order('student_id')
      .order('group_id')
  )
  if (membershipsError) throw new Error(membershipsError.message)

  const groupIdsByStudent = {}
  for (const row of memberships || []) {
    if (!groupIdsByStudent[row.student_id]) groupIdsByStudent[row.student_id] = new Set()
    groupIdsByStudent[row.student_id].add(row.group_id)
  }

  // Inscriptions aux formations, remises dans la forme attendue par
  // FormationPicker pour que la modification d'un élève les restitue telles
  // quelles. Absentes tant que la migration 031 n'a pas été passée : l'erreur
  // est absorbée, la fiche élève reste utilisable sans son volet formations.
  const { data: studentFormations, error: formationsError } = await fetchAllRows(() =>
    supabase
      .from('student_formations')
      .select('student_id, formation_level_id, group_id, teacher_id, pricing_type, monthly_price, status, formation_levels(name, price, formation_id, formations(name))')
      .order('id')
  )
  if (formationsError) console.error(formationsError)

  const formationsByStudent = {}
  for (const row of studentFormations || []) {
    // Une formation arrêtée garde sa ligne pour ses paiements passés, mais
    // l'élève ne la suit plus : elle ne doit pas revenir cochée dans sa fiche.
    if (row.status === 'inactive') continue
    if (!formationsByStudent[row.student_id]) formationsByStudent[row.student_id] = []
    formationsByStudent[row.student_id].push({
      formationLevelId: row.formation_level_id,
      // Sert au filtre « Formations » de la liste des élèves ; ignoré à
      // l'enregistrement (syncStudentFormations ne lit que le niveau).
      formationId: row.formation_levels?.formation_id || '',
      formationName: row.formation_levels?.formations?.name || '',
      levelName: row.formation_levels?.name || '',
      standardPrice: Number(row.formation_levels?.price || 0),
      groupId: row.group_id || '',
      teacherId: row.teacher_id || '',
      priceType: row.pricing_type === 'manual' ? 'manual' : 'standard',
      manualPrice: row.pricing_type === 'manual' ? String(row.monthly_price ?? '') : '',
    })
  }

  return { groupIdsByStudent, formationsByStudent }
}

export async function fetchStudents(branchId = null) {
  // Les lectures ci-dessous passent par fetchAllRows : ces tables dépassent ou
  // approchent la limite de 1000 lignes de Supabase, au-delà de laquelle les
  // élèves les plus récents disparaissaient sans erreur.
  const { data, error } = await fetchAllRows(() => {
    const query = supabase
      .from('students')
      .select('*, branches(name), levels(name, cycle_id, fixed_price, cycles(name, has_fixed_price)), cycles(name), study_branches(name)')
      .order('created_at', { ascending: false })
      .order('id')
    return branchId && branchId !== 'all' ? query.eq('branch_id', branchId) : query
  })
  if (error) throw new Error(error.message)

  const { data: subs, error: subsError } = await fetchAllRows(() =>
    supabase
      .from('student_subscriptions')
      .select('student_id, subject_id, teacher_id, group_id, pricing_type, monthly_price, subjects(name), teachers(first_name,last_name), groups(name, filiere_id)')
      .order('id')
  )
  if (subsError) throw new Error(subsError.message)

  const { data: filieres, error: filieresError } = await supabase
    .from('study_branches')
    .select('id, name')
  if (filieresError) throw new Error(filieresError.message)
  const filiereNameById = Object.fromEntries((filieres || []).map((f) => [f.id, f.name]))

  const subsByStudent = {}
  for (const sub of subs || []) {
    if (!subsByStudent[sub.student_id]) subsByStudent[sub.student_id] = []
    subsByStudent[sub.student_id].push(sub)
  }

  const { groupIdsByStudent, formationsByStudent } = await fetchStudentMemberships()

  return (data || []).map((s) => {
    const list = subsByStudent[s.id] || []
    const chosen = list.map((x) => x.subjects?.name).filter(Boolean)
    const subjectDetails = {}
    const groupSelections = []
    let groupFiliere = ''
    for (const x of list) {
      const subjectName = x.subjects?.name
      if (subjectName) {
        subjectDetails[subjectName] = {
          teacher: x.teachers ? `${x.teachers.first_name} ${x.teachers.last_name}` : '',
          group_id: x.group_id || '',
          group: x.groups?.name || '',
          priceType: x.pricing_type,
          manualPrice: x.pricing_type === 'manual' ? Number(x.monthly_price) : undefined,
        }
      }
      if (!x.group_id) continue
      if (!groupFiliere) groupFiliere = filiereNameById[x.groups?.filiere_id] || ''
      let entry = groupSelections.find((g) => g.groupId === x.group_id)
      if (!entry) {
        entry = { groupId: x.group_id, groupName: x.groups?.name || '', subjectIds: [], subjectNames: [] }
        groupSelections.push(entry)
      }
      if (x.subject_id && !entry.subjectIds.includes(x.subject_id)) entry.subjectIds.push(x.subject_id)
      if (subjectName && !entry.subjectNames.includes(subjectName)) entry.subjectNames.push(subjectName)
    }
    return {
      id: s.id,
      name: `${s.first_name} ${s.last_name}`.trim(),
      code: s.registration_number,
      photoUrl: s.photo_url || '',
      cycle: s.cycles?.name || s.levels?.cycles?.name || '',
      level: s.levels?.name || '',
      track: s.study_branches?.name || '',
      branch: s.branches?.name || '',
      subjects: list.length,
      // Au forfait le dû mensuel ne se déduit pas des matières : il est porté
      // par l'élève, et une valeur différente du prix du niveau est une remise.
      isPackage: Boolean(s.levels?.cycles?.has_fixed_price),
      packagePrice: s.levels?.fixed_price != null ? Number(s.levels.fixed_price) : 0,
      du_mois: Number(s.du_mois) || 0,
      payment: 'N/A',
      active: s.status === 'active',
      status: s.status,
      phone: s.phone1 || '',
      phone2: s.phone2 || '',
      registrationDate: s.registration_date || '',
      paymentDay: s.payment_day ?? null,
      address: s.address || '',
      school: s.school_origin || '',
      schoolClass: s.class_in_school || '',
      alerts: s.medical_notes || '',
      chosen,
      subjectDetails,
      groupSelections,
      // Union de l'appartenance reelle et des groupes deduits des abonnements :
      // c'est la liste sur laquelle filtrer, jamais groupSelections seul.
      groupIds: [
        ...new Set([
          ...(groupIdsByStudent[s.id] || []),
          ...groupSelections.map((selection) => selection.groupId),
        ]),
      ].filter(Boolean),
      groupFiliere,
      formations: formationsByStudent[s.id] || [],
      // Sans niveau scolaire, l'élève n'existe que par ses formations.
      formationOnly: !s.level_id,
      cycle_id: s.cycle_id,
      level_id: s.level_id,
      filiere_id: s.filiere_id,
      branch_id: s.branch_id,
    }
  })
}
