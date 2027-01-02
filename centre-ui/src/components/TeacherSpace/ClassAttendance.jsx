import { useCallback, useEffect, useRef, useState } from 'react'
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

const draftId = (day, studentId) => `${day}|${studentId}`

const shortDay = (day) => day.split('-').reverse().slice(0, 2).join('/')
const longDay = (day) =>
  new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(
    new Date(`${day}T12:00`)
  )
// 1er septembre de l'année scolaire : la base refuse les jours d'avant.
const schoolYearStart = (today) => {
  const [year, month] = today.split('-').map(Number)
  return `${month >= 9 ? year : year - 1}-09-01`
}

// Jour du pointage. Ce qui est tapé n'est pris que si c'est un jour permis.
function DayPicker({ day, today, onPick, disabled }) {
  const [text, setText] = useState(day)
  const first = schoolYearStart(today)
  const allowed = (value) => value >= first && value <= today
  return (
    <div className={`prof-day ${day === today ? '' : 'is-past'}`}>
      <label>
        <span>Date du pointage</span>
        <input
          type="date"
          min={first}
          max={today}
          value={text}
          disabled={disabled}
          aria-invalid={!allowed(text)}
          onChange={(event) => {
            setText(event.target.value)
            if (allowed(event.target.value)) onPick(event.target.value)
          }}
          onBlur={() => !allowed(text) && setText(day)}
        />
      </label>
      {day !== today && (
        <button type="button" disabled={disabled} onClick={() => onPick(today)}>Aujourd’hui</button>
      )}
      <p>
        {allowed(text)
          ? `${longDay(day)}${day === today ? ' (aujourd’hui)' : ''}`
          : `Choisissez un jour entre le ${first.split('-').reverse().join('/')} et aujourd’hui.`}
      </p>
    </div>
  )
}

// Pointage d'une classe, aujourd'hui ou un jour choisi. `draft` : { 'jour|élève':
// événements saisis }, pour les seuls élèves modifiés depuis le dernier
// enregistrement : changer de jour ne perd rien et ne mélange rien. `tabs` :
// onglets de la classe, sous son nom.
export default function ClassAttendance({ item, draft, setDraft, draftKey, onBack, tabs }) {
  // Jour choisi ; null : aujourd'hui.
  const [day, setDay] = useState(null)
  const [today, setToday] = useState(null)
  const [sheet, setSheet] = useState(null)
  const [error, setError] = useState('')
  const [openId, setOpenId] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  // Une réponse en retard, pour un jour quitté entre-temps, est ignorée.
  const lastRequest = useRef(0)
  const load = useCallback(() => {
    const request = ++lastRequest.current
    return fetchClassAttendance(item, day).then(
      (data) => {
        if (request !== lastRequest.current) return
        setSheet(data)
        if (!day) setToday(data.date)
        setError('')
      },
      (err) => {
        if (request === lastRequest.current) throw err
      }
    )
  }, [item, day])
  useEffect(() => {
    load().catch((err) => setError(err.message))
  }, [load])

  const pickDay = (value) => {
    const next = value === today ? null : value
    if (next === day) return
    setDay(next)
    setSheet(null)
    setError('')
    setSaved(false)
    setOpenId(null)
  }

  const students = sheet?.students || []
  const draftOf = (student) => draft[draftId(sheet.date, student.id)]
  const eventsOf = (student) => draftOf(student) || ownEvents(student)
  const shownDay = day || today
  const draftDays = [...new Set(Object.keys(draft).map((id) => id.split('|')[0]))].sort()
  const otherDays = draftDays.filter((value) => value !== shownDay)
  const pending = Object.keys(draft).filter((id) => id.startsWith(`${shownDay}|`)).length

  const change = (student, events) => {
    setSaved(false)
    setDraft(draftKey, (current) => {
      const next = { ...current }
      const id = draftId(sheet.date, student.id)
      if (sameEvents(events, ownEvents(student))) delete next[id]
      else next[id] = events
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
    const sent = Object.fromEntries(
      Object.entries(draft)
        .map(([id, events]) => [id.split('|'), events])
        .filter(([[draftDay]]) => draftDay === sheet.date)
        .map(([[, studentId], events]) => [studentId, events])
    )
    setSaving(true)
    setError('')
    try {
      await saveClassAttendance(
        item,
        sheet.date,
        Object.entries(sent).map(([student_id, events]) => ({ student_id, events })),
        Boolean(day)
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
      setDraft(draftKey, (current) =>
        Object.fromEntries(Object.entries(current).filter(([id]) => !id.startsWith(`${sheet.date}|`)))
      )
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
      </header>
      {tabs}

      <main className="prof-main">
        {today && <DayPicker key={shownDay} day={shownDay} today={today} onPick={pickDay} disabled={saving} />}
        {today && otherDays.map((value) => (
          <button key={value} type="button" className="prof-other-day" disabled={saving} onClick={() => pickDay(value)}>
            Pointage du {shortDay(value)} non enregistré : l’ouvrir
          </button>
        ))}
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
            // Saisi, envoyé aux parents ou confirmé par l'administration, ou saisi il y
            // a plus de 48 h : visible, mais pas modifiable ici.
            const locked = student.events.filter((event) => !event.mine)
            const isLocked = (type) => locked.some((event) => event.type === type)
            const others = [...locked, ...events].filter((event) => !QUICK.some((quick) => quick.id === event.type))
            const open = openId === student.id
            const name = `${student.last_name} ${student.first_name}`
            return (
              <li key={student.id} className={draftOf(student) ? 'is-changed' : ''}>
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
                        Saisi ou déjà traité par l’administration, ou passé dans l’historique, non modifiable ici : {locked.map((event) => itemById[event.type]?.text || event.type).join(', ')}.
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
          {saved && pending === 0 && <p className="is-saved" role="status">✓ Pointage du {shortDay(sheet.date)} enregistré</p>}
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
