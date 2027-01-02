import { supabase } from '../../supabaseClient'
import { fetchPeople } from './attendanceApi'

// Notes des élèves (student_grades). Deux sortes de lignes : les notes 1 à 3 de
// chaque semestre, saisies par les professeurs (slot, migration 053), et les
// notes libres ajoutées par l'administration (slot vide).

export const GRADE_MAX = 20
export const GRADE_SLOTS = [1, 2, 3]

export const formatGrade = (value) => Number(value).toLocaleString('fr-FR', { maximumFractionDigits: 2 })

// Moyenne des notes déjà saisies ; null s'il n'y en a aucune.
export function averageOf(values) {
  const known = values.filter((value) => value !== null && value !== undefined && !Number.isNaN(Number(value)))
  return known.length > 0 ? known.reduce((sum, value) => sum + Number(value), 0) / known.length : null
}

// { semesters: [{ key, subject, session, year, slots: { 1: note, … }, average }], others: [note] }
export async function fetchStudentGrades(studentId) {
  const query = (fields) =>
    supabase
      .from('student_grades')
      .select(fields)
      .eq('student_id', studentId)
      .order('grade_date', { ascending: false })
  const base = 'id, value, exam, session, grade_date, subject_id, subjects(name)'
  let { data, error } = await query(
    `${base}, school_year, slot, created_at, created_by, updated_at, updated_by, previous_value`
  )
  // Migration 053 pas encore passée : les notes libres seulement.
  if (error?.code === '42703') ({ data, error } = await query(base))
  if (error) throw new Error(error.message)

  const rows = data || []
  const { names } = await fetchPeople(
    rows.filter((row) => row.slot).flatMap((row) => [row.created_by, row.updated_by])
  )
  const semesters = new Map()
  for (const row of rows) {
    if (!row.slot) continue
    const key = `${row.subject_id}:${row.school_year}:${row.session}`
    if (!semesters.has(key)) {
      semesters.set(key, {
        key,
        subject: row.subjects?.name || '—',
        session: row.session,
        year: row.school_year,
        slots: {},
      })
    }
    semesters.get(key).slots[row.slot] = {
      ...row,
      authorName: names[row.created_by] || '',
      editorName: names[row.updated_by] || '',
    }
  }
  return {
    semesters: [...semesters.values()]
      .map((semester) => ({
        ...semester,
        average: averageOf(Object.values(semester.slots).map((grade) => grade.value)),
      }))
      .sort(
        (a, b) =>
          b.year.localeCompare(a.year) || a.session.localeCompare(b.session) || a.subject.localeCompare(b.subject, 'fr')
      ),
    others: rows.filter((row) => !row.slot),
  }
}
