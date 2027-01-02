import { supabase } from '../../supabaseClient'

// Un professeur ne lit et n'écrit aucune table : tout passe par ces fonctions
// de la base (migrations 051 et 053), qui ne connaissent que ses classes.

function failure(error) {
  // Migration 053 pas encore passée.
  if (error.code === 'PGRST202' && /grades/.test(error.message || '')) {
    return new Error("Les notes ne sont pas encore disponibles. Contactez l'administration.")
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

export async function fetchClassAttendance(item) {
  const { data, error } = await supabase.rpc('teacher_class_attendance', {
    p_group: item.group_id,
    p_subject: item.subject_id,
  })
  if (error) throw failure(error)
  return data
}

// entries : [{ student_id, events: [{ type, detail }] }], élèves modifiés seulement.
export async function saveClassAttendance(item, date, entries) {
  const { error } = await supabase.rpc('teacher_save_attendance', {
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
