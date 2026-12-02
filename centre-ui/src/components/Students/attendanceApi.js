import { supabase } from '../../supabaseClient'

// Pointage des élèves (student_events), par groupe ET par matière
// (migration 046). Avant cette migration, seul le groupe était enregistré :
// tant qu'elle n'est pas appliquée, on enregistre et on lit comme avant.

// Colonne subject_id absente : 42703 (Postgres) ou PGRST204 (PostgREST).
function isMissingSubjectColumn(error) {
  return Boolean(error) && (error.code === '42703' || error.code === 'PGRST204') && /subject_id/.test(error.message || '')
}

// Enregistre les événements cochés d'un élève, un jour, dans un groupe et une
// matière (subjectId null : groupe au forfait, toutes matières). Un événement
// déjà pointé pour cette même matière est remplacé (ex. nouveau détail) ;
// ceux des autres matières ne sont pas touchés.
export async function saveAttendanceEvents({ studentId, groupId, subjectId = null, date, events }) {
  const types = events.map((event) => event.type)
  const legacyRows = events.map((event) => ({
    student_id: studentId,
    group_id: groupId,
    event_date: date,
    event_type: event.type,
    detail: event.detail || null,
    created_at: new Date().toISOString(),
  }))
  const rows = legacyRows.map((row) => ({ ...row, subject_id: subjectId }))

  let remove = supabase
    .from('student_events')
    .delete()
    .eq('student_id', studentId)
    .eq('group_id', groupId)
    .eq('event_date', date)
    .in('event_type', types)
  remove = subjectId ? remove.eq('subject_id', subjectId) : remove.is('subject_id', null)
  const { error: deleteError } = await remove

  if (isMissingSubjectColumn(deleteError)) {
    const { error } = await supabase
      .from('student_events')
      .upsert(legacyRows, { onConflict: 'student_id,event_date,event_type,group_id' })
    if (error) throw new Error(error.message)
    return
  }
  if (deleteError) throw new Error(deleteError.message)

  const { error } = await supabase.from('student_events').insert(rows)
  if (error) throw new Error(error.message)
}

// Matières / groupes où l'élève peut être pointé : une option par couple
// (groupe, matière). Au forfait l'élève n'a pas de ligne par matière : le
// suivi se fait au niveau de son groupe, qui couvre toutes les matières.
// option = { id: 'groupe::matière', groupId, subjectId, label }
export async function fetchAttendancePlaces(studentId) {
  const { data, error } = await supabase
    .from('student_subscriptions')
    .select('group_id, subject_id, groups(name), subjects(name)')
    .eq('student_id', studentId)
  if (error) throw new Error(error.message)

  const places = new Map()
  for (const row of data || []) {
    if (!row.group_id || !row.subject_id) continue
    const id = `${row.group_id}::${row.subject_id}`
    if (places.has(id)) continue
    const groupName = row.groups?.name || `Groupe ${row.group_id}`
    places.set(id, {
      id,
      groupId: String(row.group_id),
      subjectId: String(row.subject_id),
      label: `${row.subjects?.name || 'Matière'} — ${groupName}`,
    })
  }

  if (places.size === 0) {
    const { data: memberships, error: groupsError } = await supabase
      .from('group_students')
      .select('group_id, groups(name)')
      .eq('student_id', studentId)
    if (groupsError) throw new Error(groupsError.message)
    for (const row of memberships || []) {
      if (!row.group_id) continue
      const id = `${row.group_id}::`
      if (places.has(id)) continue
      places.set(id, {
        id,
        groupId: String(row.group_id),
        subjectId: null,
        label: row.groups?.name || `Groupe ${row.group_id}`,
      })
    }
  }

  return [...places.values()].sort((a, b) => a.label.localeCompare(b.label, 'fr'))
}

// Option (fetchAttendancePlaces) d'un pointage déjà enregistré.
export function eventPlaceId(event) {
  return `${event.group_id ?? ''}::${event.subject_id ?? ''}`
}

// Un pointage n'a pas d'identifiant connu : il est retrouvé par sa clé
// unique (élève, jour, type, groupe, matière — migration 046).
function matchEvent(request, event) {
  let query = request
    .eq('student_id', event.student_id)
    .eq('event_date', event.event_date)
    .eq('event_type', event.event_type)
  query = event.group_id == null ? query.is('group_id', null) : query.eq('group_id', event.group_id)
  if ('subject_id' in event) {
    query = event.subject_id ? query.eq('subject_id', event.subject_id) : query.is('subject_id', null)
  }
  return query
}

// Supprime un pointage (`event` tel que fetchStudentEvents le renvoie).
// Renvoie les lignes supprimées.
export async function deleteAttendanceEvent(event) {
  const { data, error } = await matchEvent(supabase.from('student_events').delete(), event).select()
  if (error) throw new Error(error.message)
  if (!data || data.length === 0) {
    throw new Error('Pointage introuvable : il a peut-être déjà été modifié ou supprimé. Rechargez la fiche.')
  }
  return data
}

// Corrige un pointage déjà enregistré : matière / groupe, jour, type ou
// détail. La ligne est remplacée (supprimée puis réinsérée avec ses
// nouvelles valeurs) ; si la réinsertion échoue, l'ancienne est remise.
export async function updateAttendanceEvent(event, { date, type, groupId, subjectId = null, detail = '' }) {
  const next = {
    student_id: event.student_id,
    event_date: date,
    event_type: type,
    group_id: groupId,
    ...('subject_id' in event ? { subject_id: subjectId || null } : {}),
  }
  const sameKey =
    next.event_date === event.event_date &&
    next.event_type === event.event_type &&
    String(next.group_id ?? '') === String(event.group_id ?? '') &&
    String(next.subject_id ?? '') === String(event.subject_id ?? '')

  // Un pointage identique (même jour, type, matière) existe déjà : on ne
  // l'écrase pas sans le dire.
  if (!sameKey) {
    const { data: existing, error } = await matchEvent(supabase.from('student_events').select('event_type'), next)
    if (error) throw new Error(error.message)
    if (existing && existing.length > 0) {
      throw new Error('Ce pointage existe déjà pour ce jour et cette matière : modifiez ou supprimez plutôt celui-là.')
    }
  }

  // Sans l'identifiant éventuel : la base en donne un nouveau (une colonne
  // auto-générée refuserait l'ancien).
  const withoutId = (row) => {
    const copy = { ...row }
    delete copy.id
    return copy
  }
  const removed = (await deleteAttendanceEvent(event)).map(withoutId)
  const row = { ...removed[0], ...next, detail: String(detail || '').trim() || null }
  const { error: insertError } = await supabase.from('student_events').insert(row)
  if (insertError) {
    await supabase.from('student_events').insert(removed)
    throw new Error(insertError.message)
  }
}

// Pointages d'un élève, avec leur matière et leur groupe. `month` : 'AAAA-MM'
// pour un seul mois, rien pour toute l'année.
export async function fetchStudentEvents(studentId, month = null) {
  const query = (fields) => {
    let request = supabase
      .from('student_events')
      .select(fields)
      .eq('student_id', studentId)
      .order('event_date', { ascending: true })
    if (month) request = request.like('event_date', `${month}-%`)
    return request
  }
  let { data, error } = await query('event_type, detail, event_date, group_id, subject_id, subjects(name), groups(name)')
  if (isMissingSubjectColumn(error) || (error && /subjects/.test(error.message || ''))) {
    ;({ data, error } = await query('event_type, detail, event_date, group_id, groups(name)'))
  }
  if (error) throw new Error(error.message)
  return (data || []).map((event) => ({
    ...event,
    student_id: studentId,
    subjectName: event.subjects?.name || '',
    groupName: event.groups?.name || '',
  }))
}

// « Maths — 3AC G1 », « 3AC G1 » (forfait ou pointage d'avant la matière).
export function eventPlaceLabel(event) {
  return [event.subjectName, event.groupName].filter(Boolean).join(' — ') || '—'
}
