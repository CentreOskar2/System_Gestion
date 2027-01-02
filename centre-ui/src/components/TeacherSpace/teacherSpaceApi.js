import { supabase } from '../../supabaseClient'

// Un professeur ne lit et n'écrit aucune table : tout passe par ces fonctions
// de la base (migrations 051 à 054), qui ne connaissent que ses classes.

function failure(error) {
  // Migration 053 ou 054 pas encore passée.
  if (error.code === 'PGRST202') {
    if (/grades/.test(error.message)) {
      return new Error("Les notes ne sont pas encore disponibles. Contactez l'administration.")
    }
    if (/day_attendance/.test(error.message)) {
      return new Error("Le choix de la date n'est pas encore disponible. Contactez l'administration.")
    }
  }
  if (/fetch|network|load failed/i.test(error.message || '')) {
    return new Error('Pas de connexion internet. Votre saisie est gardée : réessayez.')
  }
  return new Error(error.message)
}

// Au forfait (sans matière), le groupe seul désigne la classe.
export function classKey(item) {
  return `${item.group_id}:${item.subject_id || ''}`
}

export async function fetchTeacherClasses() {
  const { data, error } = await supabase.rpc('teacher_classes')
  if (error) throw failure(error)
  return data || []
}

// day : 'AAAA-MM-JJ', ou null pour aujourd'hui (le jour du centre, donné par la base).
export async function fetchClassAttendance(item, day = null) {
  const place = { p_group: item.group_id, p_subject: item.subject_id }
  const { data, error } = await (day
    ? supabase.rpc('teacher_day_attendance', { ...place, p_date: day })
    : supabase.rpc('teacher_class_attendance', place))
  if (error) throw failure(error)
  return data
}

// entries : [{ student_id, events: [{ type, detail }] }], élèves modifiés seulement.
// dayChosen : le professeur a choisi ce jour. Sinon la base refuse un écran resté
// ouvert depuis la veille, qui pointerait le mauvais jour sans le dire.
export async function saveClassAttendance(item, date, entries, dayChosen) {
  const { error } = await supabase.rpc(dayChosen ? 'teacher_save_day_attendance' : 'teacher_save_attendance', {
    p_group: item.group_id,
    p_subject: item.subject_id,
    p_date: date,
    p_entries: entries,
  })
  if (error) throw failure(error)
}

// Au forfait et en formation, la classe n'a pas de matière : pas de notes.
export function hasGrades(item) {
  return Boolean(item.subject_id)
}

export async function fetchClassGrades(item) {
  const { data, error } = await supabase.rpc('teacher_class_grades', {
    p_group: item.group_id,
    p_subject: item.subject_id,
  })
  if (error) throw failure(error)
  return data
}

// entries : [{ student_id, session, slot, value, was }], notes changées seulement.
export async function saveClassGrades(item, year, entries) {
  const { error } = await supabase.rpc('teacher_save_grades', {
    p_group: item.group_id,
    p_subject: item.subject_id,
    p_year: year,
    p_entries: entries,
  })
  if (error) throw failure(error)
}
