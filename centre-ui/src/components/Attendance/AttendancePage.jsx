import { useCallback, useEffect, useMemo, useState } from 'react'
import Header from '../shared/Header'
import Icon from '../Icon'
import { reserveWhatsAppWindow, whatsappLink, WHATSAPP_BLOCKED_MESSAGE } from '../Accounting/delinquenciesApi'
import { eventPlaceLabel, fetchDayEvents, markEventsNotified } from '../Students/attendanceApi'
import { attendanceLine, buildAttendanceMessage } from '../Students/attendanceMessage'
import { attendanceItems } from '../Students/data/mockStudents'
import { today } from '../Students/utils/studentHelpers'
import './AttendancePage.css'

const REFRESH_MS = 60 * 1000
const itemById = Object.fromEntries(attendanceItems.map((item) => [item.id, item]))

// Les pointages sans auteur datent d'avant le suivi des envois : le message
// partait alors à l'enregistrement. On ne les redemande pas.
const isSent = (event) => Boolean(event.parents_notified_at) || !event.created_by

const timeOf = (value) =>
  value ? new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : ''

// Regroupe des pointages par matière / groupe, dans l'ordre d'arrivée.
function byPlace(events) {
  const places = new Map()
  for (const event of events) {
    const label = eventPlaceLabel(event)
    if (!places.has(label)) places.set(label, [])
    places.get(label).push(event)
  }
  return [...places.entries()].map(([label, list]) => ({ label, events: list }))
}

function groupByStudent(events) {
  const students = new Map()
  for (const event of events) {
    if (!students.has(event.student_id)) {
      students.set(event.student_id, { id: event.student_id, name: event.studentName, phone: event.phone, events: [] })
    }
    students.get(event.student_id).events.push(event)
  }
  return [...students.values()]
    .map((student) => {
      const pending = student.events.filter((event) => !isSent(event))
      const latest = student.events.reduce((max, event) => (event.created_at > max ? event.created_at : max), '')
      return { ...student, pending, latest }
    })
    .sort((a, b) => b.latest.localeCompare(a.latest) || a.name.localeCompare(b.name, 'fr'))
}

// Tout ce qui a été pointé un jour donné, par les professeurs comme par
// l'administration. Les professeurs ne contactent jamais les parents : c'est
// ici que l'administration choisit à qui envoyer le message.
export default function AttendancePage() {
  const [date, setDate] = useState(today)
  const [tab, setTab] = useState('pending')
  const [place, setPlace] = useState('')
  // Résultat gardé avec son jour : pendant un changement de date, l'ancien jour
  // ne doit pas s'afficher (ni s'envoyer) sous la nouvelle date.
  const [result, setResult] = useState(null) // { date, events }
  const [error, setError] = useState('')
  const [sendingId, setSendingId] = useState(null)

  const load = useCallback(
    () =>
      fetchDayEvents(date)
        .then((events) => {
          setResult({ date, events })
          setError('')
        })
        .catch((err) => setError(err.message)),
    [date]
  )

  // Les professeurs pointent pendant la journée : la liste se tient à jour.
  useEffect(() => {
    load()
    const refresh = () => {
      if (document.visibilityState === 'visible') load()
    }
    const timer = setInterval(refresh, REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [load])

  const events = result?.date === date ? result.events : null
  const places = useMemo(
    () => [...new Set((events || []).map(eventPlaceLabel))].sort((a, b) => a.localeCompare(b, 'fr')),
    [events]
  )
  const activePlace = places.includes(place) ? place : ''
  // Le filtre choisit les élèves ; leur carte garde tous leurs pointages du
  // jour, puisque le message les réunit.
  const students = useMemo(
    () =>
      groupByStudent(events || []).filter(
        (student) => !activePlace || student.events.some((event) => eventPlaceLabel(event) === activePlace)
      ),
    [events, activePlace]
  )
  const pendingStudents = students.filter((student) => student.pending.length > 0)
  const tabs = [
    { id: 'pending', label: 'À envoyer', list: pendingStudents },
    { id: 'sent', label: 'Envoyés', list: students.filter((student) => student.pending.length === 0) },
    { id: 'all', label: 'Tous', list: students },
  ]
  const shown = tabs.find((item) => item.id === tab).list

  // Ce qui n'a pas encore été envoyé ; si tout l'a été, le message complet repart.
  const send = async (student) => {
    if (sendingId) return
    const sent = student.pending.length > 0 ? student.pending : student.events
    const message = buildAttendanceMessage(
      student.name,
      date,
      byPlace(sent).map((group) => ({
        label: group.label === '—' ? '' : group.label,
        lines: group.events.map((event) => attendanceLine(event.event_type, event.detail)),
      }))
    )
    const link = whatsappLink(student.phone, message)
    // Dans le geste du clic : après un await, la fenêtre serait bloquée.
    const whatsapp = reserveWhatsAppWindow()
    if (whatsapp.blocked) {
      setError(WHATSAPP_BLOCKED_MESSAGE)
      return
    }
    setSendingId(student.id)
    setError('')
    try {
      await markEventsNotified(sent)
      whatsapp.open(link)
      await load()
    } catch (err) {
      whatsapp.cancel()
      await load()
      setError(err.message)
    } finally {
      setSendingId(null)
    }
  }

  return (
    <div className="pointages-page">
      <Header />
      <main className="pointages-content">
        <div className="pointages-heading">
          <div>
            <h1>Pointages</h1>
            <p>Ce que les professeurs et l’administration ont pointé. Choisissez à quels parents envoyer le message.</p>
          </div>
          <label>
            <span>Jour</span>
            <input type="date" value={date} max={today()} onChange={(event) => event.target.value && setDate(event.target.value)} />
          </label>
          <label>
            <span>Matière / groupe</span>
            <select value={activePlace} onChange={(event) => setPlace(event.target.value)}>
              <option value="">Toutes les classes</option>
              {places.map((label) => <option key={label} value={label}>{label}</option>)}
            </select>
          </label>
        </div>

        <div className="pointages-tabs" role="group" aria-label="Filtrer par envoi">
          {tabs.map((item) => (
            <button key={item.id} type="button" aria-pressed={tab === item.id} onClick={() => setTab(item.id)}>
              {item.label} <b>{events ? item.list.length : '–'}</b>
            </button>
          ))}
        </div>

        {error && <p className="pointages-error" role="alert">{error}</p>}

        {!events ? (
          !error && <p className="pointages-empty">Chargement des pointages...</p>
        ) : shown.length === 0 ? (
          <p className="pointages-empty">
            {students.length === 0
              ? 'Aucun pointage pour ce jour.'
              : tab === 'pending'
                ? 'Aucun message à envoyer : tous les pointages affichés ont été traités.'
                : 'Aucun message envoyé pour ce jour.'}
          </p>
        ) : (
          <ul className="pointages-list">
            {shown.map((student) => (
              <li key={student.id}>
                <div className="pointages-student">
                  <h2>{student.name}</h2>
                  {byPlace(student.events).map((group) => (
                    <div key={group.label} className="pointages-place">
                      <p>
                        <b>{group.label}</b>
                        {[...new Set(group.events.map((event) =>
                          [event.authorName, timeOf(event.created_at)].filter(Boolean).join(' à ')))].filter(Boolean).join(', ')}
                      </p>
                      <div>
                        {group.events.map((event) => (
                          <span key={event.event_type} className={`pointages-event is-${event.event_type}`}>
                            <i className="attendance-code">{itemById[event.event_type]?.code || '?'}</i>
                            {itemById[event.event_type]?.text || event.event_type}
                            {event.detail && ` : ${event.detail}${event.event_type === 'retard' ? ' min' : ''}`}
                            {isSent(event) && <small title="Déjà envoyé aux parents">✓ envoyé</small>}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                {student.phone ? (
                  <button
                    type="button"
                    className={`pointages-send ${student.pending.length === 0 ? 'is-again' : ''}`}
                    disabled={Boolean(sendingId)}
                    aria-label={`${student.pending.length > 0 ? 'Envoyer aux parents' : 'Renvoyer'} — ${student.name}`}
                    onClick={() => send(student)}
                  >
                    <Icon name="whatsapp" /> {student.pending.length > 0 ? 'Envoyer aux parents' : 'Renvoyer'}
                  </button>
                ) : (
                  <span className="pointages-nophone">Pas de numéro sur la fiche</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  )
}
