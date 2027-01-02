import { useCallback, useEffect, useState } from 'react'
import Icon from '../Icon'
import { attendanceItems } from '../Students/data/mockStudents'
import { fetchClassAttendance, saveClassAttendance } from './teacherSpaceApi'

const itemById = Object.fromEntries(attendanceItems.map((item) => [item.id, item]))
// Les deux motifs de presque tous les pointages : un seul geste.
const QUICK = [itemById.absence, itemById.retard]
// Un élève absent n'est pas en retard : cocher l'un décoche l'autre.
const OPPOSITE = { absence: 'retard', retard: 'absence' }

const sameEvents = (a, b) => {
  const flat = (events) => events.map((event) => `${event.type}:${event.detail.trim()}`).sort().join('|')
  return flat(a) === flat(b)
}

const ownEvents = (student) =>
  student.events.filter((event) => event.mine).map(({ type, detail }) => ({ type, detail }))

// Pointage du jour d'une classe. `draft` : { [élève]: événements saisis }, pour
// les seuls élèves modifiés depuis le dernier enregistrement. `tabs` : onglets de
// la classe, sous son nom.
export default function ClassAttendance({ item, draft, setDraft, draftKey, onBack, tabs }) {
  const [sheet, setSheet] = useState(null)
  const [error, setError] = useState('')
  const [openId, setOpenId] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  const load = useCallback(
    () =>
      fetchClassAttendance(item).then((data) => {
        setSheet(data)
        setError('')
      }),
    [item]
  )
  useEffect(() => {
    load().catch((err) => setError(err.message))
  }, [load])

  const students = sheet?.students || []
  const eventsOf = (student) => draft[student.id] || ownEvents(student)
  const pending = Object.keys(draft).length

  const change = (student, events) => {
    setSaved(false)
    setDraft(draftKey, (current) => {
      const next = { ...current }
      if (sameEvents(events, ownEvents(student))) delete next[student.id]
      else next[student.id] = events
      return next
    })
  }
  const toggle = (student, type) => {
    const events = eventsOf(student)
    change(
      student,
      events.some((event) => event.type === type)
        ? events.filter((event) => event.type !== type)
        : [...events.filter((event) => event.type !== OPPOSITE[type]), { type, detail: '' }]
    )
  }
  const setDetail = (student, type, detail) =>
    change(student, eventsOf(student).map((event) => (event.type === type ? { type, detail } : event)))

  const save = async () => {
    if (saving || pending === 0) return
    const sent = draft
    setSaving(true)
    setError('')
    try {
      await saveClassAttendance(
        item,
        sheet.date,
        Object.entries(sent).map(([student_id, events]) => ({ student_id, events }))
      )
      // Enregistré : l'écran le reflète sans attendre la relecture, qui peut
      // échouer si le réseau vient de tomber.
      setSheet((current) => ({
        ...current,
        students: current.students.map((student) =>
          sent[student.id]
            ? {
                ...student,
                events: [
                  ...student.events.filter((event) => !event.mine),
                  ...sent[student.id].map((event) => ({ ...event, mine: true })),
                ],
              }
            : student
        ),
      }))
      setDraft(draftKey, () => ({}))
      setSaved(true)
      setOpenId(null)
      load().catch(() => {})
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const countOf = (type) =>
    students.filter(
      (student) =>
        eventsOf(student).some((event) => event.type === type) ||
        student.events.some((event) => !event.mine && event.type === type)
    ).length

  return (
    <div className="prof-space">
      <header className="prof-top">
        <button type="button" onClick={onBack} aria-label="Retour à mes classes">←</button>
        <div>
          <h1>{item.group_name}</h1>
          <p>{[item.subject_name, item.level_name].filter(Boolean).join(' · ')}</p>
        </div>
        {sheet && <time dateTime={sheet.date}>{sheet.date.split('-').reverse().slice(0, 2).join('/')}</time>}
      </header>
      {tabs}

      <main className="prof-main">
        {!sheet && !error && <p className="prof-message">Chargement des élèves...</p>}
        {!sheet && error && (
          <div className="prof-message is-error" role="alert">
            <p>{error}</p>
            <button type="button" onClick={() => load().catch((err) => setError(err.message))}>Réessayer</button>
          </div>
        )}
        {sheet && students.length === 0 && <p className="prof-message">Aucun élève actif dans cette classe.</p>}
        {students.length > 0 && (
          <p className="prof-summary">
            <b>{students.length}</b> élèves · <b>{countOf('absence')}</b> absent(s) · <b>{countOf('retard')}</b> en retard
          </p>
        )}

        <ul className="prof-students">
          {students.map((student, index) => {
            const events = eventsOf(student)
            const isOn = (type) => events.some((event) => event.type === type)
            // Saisi, envoyé aux parents ou confirmé par l'administration : visible, mais
            // pas modifiable ici.
            const locked = student.events.filter((event) => !event.mine)
            const isLocked = (type) => locked.some((event) => event.type === type)
            const others = [...locked, ...events].filter((event) => !QUICK.some((quick) => quick.id === event.type))
            const open = openId === student.id
            const name = `${student.last_name} ${student.first_name}`
            return (
              <li key={student.id} className={draft[student.id] ? 'is-changed' : ''}>
                <div className="prof-row">
                  <button
                    type="button"
                    className="prof-name"
                    aria-expanded={open}
                    onClick={() => setOpenId(open ? null : student.id)}
                  >
                    <small>{index + 1}</small>
                    <span>
                      <b>{name}</b>
                      {others.length > 0 && (
                        <span className="prof-badges">
                          {others.map((event) => (
                            <i key={event.type} className={`attendance-code is-${event.type}`}>
                              {itemById[event.type]?.code || event.type}
                            </i>
                          ))}
                        </span>
                      )}
                    </span>
                  </button>
                  {QUICK.map((quick) => (
                    <button
                      key={quick.id}
                      type="button"
                      className={`prof-code is-${quick.id}`}
                      aria-pressed={isOn(quick.id) || isLocked(quick.id)}
                      aria-label={`${quick.text} — ${name}`}
                      disabled={isLocked(quick.id) || saving}
                      onClick={() => toggle(student, quick.id)}
                    >
                      {quick.code}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`prof-more ${open ? 'is-open' : ''}`}
                    aria-label={`Autres motifs — ${name}`}
                    aria-expanded={open}
                    onClick={() => setOpenId(open ? null : student.id)}
                  >
                    <Icon name="chevron-down" />
                  </button>
                </div>

                {open && (
                  <div className="prof-panel">
                    <div className="prof-reasons">
                      {attendanceItems.map((reason) => (
                        <button
                          key={reason.id}
                          type="button"
                          className={`is-${reason.id}`}
                          aria-pressed={isOn(reason.id) || isLocked(reason.id)}
                          disabled={isLocked(reason.id) || saving}
                          onClick={() => toggle(student, reason.id)}
                        >
                          <i className="attendance-code">{reason.code}</i>
                          <span>{reason.text}<small lang="ar" dir="rtl">{reason.ar}</small></span>
                        </button>
                      ))}
                    </div>
                    {events.map((event) => (
                      <label key={event.type} className="prof-detail">
                        <span>{event.type === 'retard' ? 'Minutes de retard' : `Détail — ${itemById[event.type]?.text || event.type}`}</span>
                        <input
                          type={event.type === 'retard' ? 'number' : 'text'}
                          inputMode={event.type === 'retard' ? 'numeric' : undefined}
                          min="0"
                          maxLength={300}
                          placeholder="Optionnel"
                          value={event.detail}
                          disabled={saving}
                          onChange={(input) => setDetail(student, event.type, input.target.value)}
                        />
                      </label>
                    ))}
                    {locked.length > 0 && (
                      <p className="prof-locked">
                        Saisi ou déjà traité par l’administration, non modifiable ici : {locked.map((event) => itemById[event.type]?.text || event.type).join(', ')}.
                      </p>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      </main>

      {students.length > 0 && (
        <footer className="prof-save">
          {error && <p className="is-error" role="alert">{error}</p>}
          {saved && pending === 0 && <p className="is-saved" role="status">✓ Pointage enregistré</p>}
          <button type="button" onClick={save} disabled={saving || pending === 0}>
            {saving
              ? 'Enregistrement...'
              : pending > 0
                ? `Enregistrer (${pending} élève${pending > 1 ? 's' : ''})`
                : 'Aucun changement à enregistrer'}
          </button>
        </footer>
      )}
    </div>
  )
}
