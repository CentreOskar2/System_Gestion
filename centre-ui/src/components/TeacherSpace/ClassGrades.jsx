import { useCallback, useEffect, useState } from 'react'
import { averageOf, formatGrade, GRADE_MAX, GRADE_SLOTS } from '../Students/gradesApi'
import { fetchClassGrades, saveClassGrades } from './teacherSpaceApi'

const SESSIONS = [
  { id: 'S1', label: '1er semestre' },
  { id: 'S2', label: '2e semestre' },
]

const cellKey = (studentId, session, slot) => `${studentId}:${session}:${slot}`

// Saisie « 14,5 » → 14.5 ; vide → null (note effacée) ; invalide → NaN.
function parseGrade(text) {
  const clean = text.trim().replace(',', '.')
  if (clean === '') return null
  if (!/^\d{1,2}(\.\d{0,2})?$/.test(clean)) return NaN
  const value = Number(clean)
  return value <= GRADE_MAX ? value : NaN
}

const gradeText = (value) => (value === null ? '' : formatGrade(value))

const savedGrade = (student, session, slot) =>
  student.grades.find((grade) => grade.session === session && grade.slot === slot)?.value ?? null

// Notes d'une classe : trois par semestre. `draft` : { 'élève:semestre:note':
// texte saisi }, pour les seules notes changées depuis le dernier enregistrement.
export default function ClassGrades({ item, draft, setDraft, draftKey, onBack, tabs }) {
  const [sheet, setSheet] = useState(null)
  const [session, setSession] = useState(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  const load = useCallback(
    () =>
      fetchClassGrades(item).then((data) => {
        setSheet(data)
        setSession((current) => current || data.session)
      }),
    [item]
  )
  useEffect(() => {
    load().catch((err) => setError(err.message))
  }, [load])

  const retry = () => {
    setError('')
    load().catch((err) => setError(err.message))
  }

  const students = sheet?.students || []
  // Les notes changées, tous semestres confondus : un seul bouton les enregistre.
  const changes = students.flatMap((student) =>
    SESSIONS.flatMap(({ id }) =>
      GRADE_SLOTS.filter((slot) => cellKey(student.id, id, slot) in draft).map((slot) => ({
        student_id: student.id,
        session: id,
        slot,
        value: parseGrade(draft[cellKey(student.id, id, slot)]),
        was: savedGrade(student, id, slot),
      }))
    )
  ).filter((change) => change.value !== change.was)
  const invalid = changes.filter((change) => Number.isNaN(change.value))
  const invalidElsewhere = invalid.length > 0 && invalid.every((change) => change.session !== session)

  const change = (student, slot, text) => {
    const key = cellKey(student.id, session, slot)
    setSaved(false)
    setDraft(draftKey, (current) => {
      const next = { ...current }
      if (text === gradeText(savedGrade(student, session, slot))) delete next[key]
      else next[key] = text
      return next
    })
  }
  // En quittant le champ seulement : « 14, » vaut 14, mais « 14,5 » est peut-être
  // en train d'être tapé.
  const settle = (student, slot) => {
    const text = draft[cellKey(student.id, session, slot)]
    const before = savedGrade(student, session, slot)
    if (text !== undefined && parseGrade(text) === before) change(student, slot, gradeText(before))
  }

  const save = async () => {
    if (saving || changes.length === 0 || invalid.length > 0) return
    setSaving(true)
    setError('')
    try {
      await saveClassGrades(item, sheet.year, changes)
      // Enregistré : l'écran le reflète sans attendre la relecture, qui peut
      // échouer si le réseau vient de tomber.
      setSheet((current) => ({
        ...current,
        students: current.students.map((student) => {
          const mine = changes.filter((entry) => entry.student_id === student.id)
          const kept = student.grades.filter(
            (grade) => !mine.some((entry) => entry.session === grade.session && entry.slot === grade.slot)
          )
          return { ...student, grades: [...kept, ...mine.filter((entry) => entry.value !== null)] }
        }),
      }))
      setDraft(draftKey, () => ({}))
      setSaved(true)
    } catch (err) {
      setError(err.message)
    } finally {
      // Après un refus aussi : une note changée ailleurs s'affiche alors sous
      // celle que le professeur vient de saisir.
      load().catch(() => {})
      setSaving(false)
    }
  }

  const complete = students.filter((student) =>
    GRADE_SLOTS.every((slot) => savedGrade(student, session, slot) !== null)
  ).length

  return (
    <div className="prof-space">
      <header className="prof-top">
        <button type="button" onClick={onBack} aria-label="Retour à mes classes">←</button>
        <div>
          <h1>{item.group_name}</h1>
          <p>{[item.subject_name, item.level_name].filter(Boolean).join(' · ')}</p>
        </div>
        {sheet && <time>{sheet.year}</time>}
      </header>
      {tabs}

      <main className="prof-main">
        {!sheet && !error && <p className="prof-message">Chargement des notes...</p>}
        {!sheet && error && (
          <div className="prof-message is-error" role="alert">
            <p>{error}</p>
            <button type="button" onClick={retry}>Réessayer</button>
          </div>
        )}
        {sheet && students.length === 0 && <p className="prof-message">Aucun élève actif dans cette classe.</p>}

        {students.length > 0 && (
          <>
            <div className="prof-sessions" role="group" aria-label="Semestre">
              {SESSIONS.map(({ id, label }) => (
                <button key={id} type="button" aria-pressed={session === id} onClick={() => setSession(id)}>
                  {label}
                </button>
              ))}
            </div>
            <p className="prof-summary">
              Notes sur {GRADE_MAX} · <b>{complete}</b> élève{complete > 1 ? 's' : ''} sur <b>{students.length}</b> avec les 3 notes
            </p>

            <ul className="prof-students">
              {students.map((student, index) => {
                const name = `${student.last_name} ${student.first_name}`
                const cells = GRADE_SLOTS.map((slot) => {
                  const text = draft[cellKey(student.id, session, slot)]
                  const before = savedGrade(student, session, slot)
                  return { slot, text, before, changed: text !== undefined, value: text === undefined ? before : parseGrade(text) }
                })
                const average = averageOf(cells.map((cell) => cell.value))
                return (
                  <li key={student.id} className={cells.some((cell) => cell.changed) ? 'is-changed' : ''}>
                    <div className="prof-grade-head">
                      <small>{index + 1}</small>
                      <b>{name}</b>
                      <span>Moy. <strong>{average === null ? '—' : formatGrade(average)}</strong></span>
                    </div>
                    <div className="prof-grades">
                      {cells.map(({ slot, text, before, changed, value }) => (
                        <label key={slot}>
                          <span>Note {slot}</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            autoComplete="off"
                            maxLength={5}
                            aria-label={`Note ${slot} — ${name}`}
                            aria-invalid={Number.isNaN(value)}
                            className={changed ? 'is-changed' : ''}
                            value={text ?? gradeText(before)}
                            disabled={saving}
                            onChange={(event) => change(student, slot, event.target.value)}
                            onBlur={() => settle(student, slot)}
                          />
                          {changed && before !== null && <small>avant : {formatGrade(before)}</small>}
                        </label>
                      ))}
                    </div>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </main>

      {students.length > 0 && (
        <footer className="prof-save">
          {invalid.length > 0 ? (
            <p className="is-error" role="alert">
              Une note doit être entre 0 et {GRADE_MAX}{invalidElsewhere ? ' (voir l’autre semestre)' : ''}.
            </p>
          ) : (
            error && <p className="is-error" role="alert">{error}</p>
          )}
          {saved && changes.length === 0 && <p className="is-saved" role="status">✓ Notes enregistrées</p>}
          <button type="button" onClick={save} disabled={saving || changes.length === 0 || invalid.length > 0}>
            {saving
              ? 'Enregistrement...'
              : changes.length > 0
                ? `Enregistrer (${changes.length} note${changes.length > 1 ? 's' : ''})`
                : 'Aucun changement à enregistrer'}
          </button>
        </footer>
      )}
    </div>
  )
}
