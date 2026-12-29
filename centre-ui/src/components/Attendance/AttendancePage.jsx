import { useCallback, useEffect, useMemo, useState } from 'react'
import Header from '../shared/Header'
import Icon from '../Icon'
import { useAuth } from '../../context/AuthContext'
import { useBranch } from '../../context/BranchContext'
import { fetchAppSettings, saveAppSettings } from '../../appSettings'
import { reserveWhatsAppWindow, whatsappLink, WHATSAPP_BLOCKED_MESSAGE } from '../Accounting/delinquenciesApi'
import {
  confirmEvents, eventPlaceLabel, fetchDayEvents, fetchUnconfirmedEvents, markEventsNotified, reopenEvents,
} from '../Students/attendanceApi'
import { attendanceLine, buildAttendanceMessage } from '../Students/attendanceMessage'
import { attendanceItems } from '../Students/data/mockStudents'
import { fetchUserBranchIds } from '../Students/enrollment/enrollmentApi'
import { today } from '../Students/utils/studentHelpers'
import { deadlineOf, isUrgent, LIMIT_HOURS, LONGEST_WAIT_MS, statusOf } from './attendanceStatus'
import './AttendancePage.css'

const REFRESH_MS = 60 * 1000
const CENTER_WIDE_ROLES = ['super_admin', 'admin', 'director']
const itemById = Object.fromEntries(attendanceItems.map((item) => [item.id, item]))

const inCenter = (options) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Casablanca', ...options })
const timeFormat = inCenter({ hour: '2-digit', minute: '2-digit' })
const dayTimeFormat = inCenter({ weekday: 'long', hour: '2-digit', minute: '2-digit' })
const dateTimeFormat = inCenter({ day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
// Une date seule n'a pas de fuseau : lue et affichée en UTC, elle ne glisse pas.
const dayFormat = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })

const timeOf = (value) => (value ? timeFormat.format(new Date(value)) : '')
const by = (name) => (name ? ` par ${name}` : '')
const plain = (text) => String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

function dayLabel(date) {
  const day = new Date(`${date}T00:00:00Z`)
  const label = dayFormat.format(day)
  const gap = Math.round((new Date(`${today()}T00:00:00Z`) - day) / 86400000)
  return gap === 0 ? `Aujourd’hui, ${label}` : gap === 1 ? `Hier, ${label}` : label[0].toUpperCase() + label.slice(1)
}

// Une carte par élève et par jour : ses professeurs du jour réunis.
function cardsOf(events, countSunday) {
  const cards = new Map()
  for (const event of events) {
    const id = `${event.student_id}:${event.event_date}`
    if (!cards.has(id)) {
      cards.set(id, { id, name: event.studentName, phone: event.phone, date: event.event_date, events: [] })
    }
    cards.get(id).events.push(event)
  }
  return [...cards.values()]
    .map((card) => ({
      ...card,
      events: card.events.sort((a, b) => a.created_at.localeCompare(b.created_at)),
      deadline: Math.min(...card.events.map((event) => deadlineOf(event.created_at, countSunday))),
    }))
    .sort((a, b) => a.deadline - b.deadline || a.name.localeCompare(b.name, 'fr'))
}

function byPlace(events) {
  const places = new Map()
  for (const event of events) {
    const label = eventPlaceLabel(event)
    if (!places.has(label)) places.set(label, [])
    places.get(label).push(event)
  }
  return [...places.entries()].map(([label, list]) => ({ label, events: list }))
}

// Dans la liste : les plus urgents d'abord, puis jour par jour, du plus récent
// au plus ancien.
function sectionsOf(cards, now) {
  const urgent = cards.filter((card) => isUrgent(card.deadline, now))
  const others = cards.filter((card) => !isUrgent(card.deadline, now))
  const days = [...new Set(others.map((card) => card.date))].sort().reverse()
  return [
    ...(urgent.length > 0 ? [{ id: 'urgent', title: 'Bientôt retirés de la liste', cards: urgent }] : []),
    ...days.map((date) => ({ id: date, title: dayLabel(date), cards: others.filter((card) => card.date === date) })),
  ]
}

function remainingLabel(deadline, now) {
  if (!isUrgent(deadline, now)) return `Jusqu’à ${dayTimeFormat.format(new Date(deadline))}`
  const minutes = Math.max(1, Math.round((deadline - now) / 60000))
  return minutes < 60 ? `Reste ${minutes} min` : `Reste ${Math.round(minutes / 60)} h`
}

const RESULT_LABELS = {
  confirmed: (event) => `Confirmé${by(event.confirmedByName)}, ${dateTimeFormat.format(new Date(event.confirmed_at))}`,
  auto: () => `Confirmé automatiquement après ${LIMIT_HOURS} h`,
  direct: () => 'Saisi et envoyé par l’administration',
  old: () => 'Pointage d’avant le suivi',
}

function EventCard({ card, history, now, countSunday, busy, onSend, onConfirm, onReopen }) {
  const notified = card.events.filter((event) => event.parents_notified_at)
  const last = notified.reduce((a, b) => (!a || b.parents_notified_at > a.parents_notified_at ? b : a), null)
  const allSent = notified.length === card.events.length
  const results = history
    ? [...new Set(card.events.map((event) => RESULT_LABELS[statusOf(event, now, countSunday)]?.(event)).filter(Boolean))]
    : []
  const reopenable = card.events.filter((event) => event.confirmed_at && now < deadlineOf(event.created_at, countSunday))

  return (
    <li>
      <div className="pointages-student">
        <h3>
          {card.name}
          {!history && (
            <small className={isUrgent(card.deadline, now) ? 'is-urgent' : ''}>{remainingLabel(card.deadline, now)}</small>
          )}
        </h3>
        {byPlace(card.events).map((group) => (
          <div key={group.label} className="pointages-place">
            <p>
              <b>{group.label}</b>
              {[...new Set(group.events.map((event) =>
                [event.authorName, timeOf(event.created_at)].filter(Boolean).join(' à ')))].filter(Boolean).join(', ')}
            </p>
            <div>
              {group.events.map((event) => (
                <span key={event.id} className={`pointages-event is-${event.event_type}`}>
                  <i className="attendance-code">{itemById[event.event_type]?.code || '?'}</i>
                  {itemById[event.event_type]?.text || event.event_type}
                  {event.detail && ` : ${event.detail}${event.event_type === 'retard' ? ' min' : ''}`}
                </span>
              ))}
            </div>
          </div>
        ))}
        {last && (
          <p className="pointages-trace is-sent">
            ✓ WhatsApp ouvert{by(last.notifiedByName)}, {dateTimeFormat.format(new Date(last.parents_notified_at))}
            {!allSent && ' (pas pour tous les motifs)'}
          </p>
        )}
        {results.map((label) => <p key={label} className="pointages-trace">{label}</p>)}
      </div>
      <div className="pointages-actions">
        {card.phone ? (
          <button
            type="button"
            className={`pointages-send ${allSent ? 'is-again' : ''}`}
            disabled={busy}
            aria-label={`${allSent ? 'Renvoyer sur WhatsApp' : 'WhatsApp'} — ${card.name}`}
            onClick={() => onSend(card)}
          >
            <Icon name="whatsapp" /> {allSent ? 'Renvoyer' : 'WhatsApp'}
          </button>
        ) : (
          <span className="pointages-nophone">Pas de numéro sur la fiche</span>
        )}
        {!history && (
          <button type="button" className="pointages-confirm" disabled={busy} aria-label={`Confirmer — ${card.name}`} onClick={() => onConfirm(card)}>
            <Icon name="check" /> Confirmer
          </button>
        )}
        {history && reopenable.length > 0 && (
          <button type="button" className="pointages-reopen" disabled={busy} aria-label={`Remettre dans la liste — ${card.name}`} onClick={() => onReopen(reopenable)}>
            Remettre dans la liste
          </button>
        )}
      </div>
    </li>
  )
}

// Ce que les professeurs ont pointé arrive ici tout seul. Ils ne contactent
// jamais les parents : l'administration envoie le message si elle le juge utile,
// puis confirme. Sans confirmation, le pointage sort de la liste après 48 h.
export default function AttendancePage() {
  const { user, role } = useAuth()
  const { selectedBranch, selectedBranchName } = useBranch()
  const isCenterWide = CENTER_WIDE_ROLES.includes(role)
  const userId = user?.id
  const [tab, setTab] = useState('todo')
  const [date, setDate] = useState(today)
  const [place, setPlace] = useState('')
  const [type, setType] = useState('')
  const [outcome, setOutcome] = useState('')
  const [query, setQuery] = useState('')
  // Résultat gardé avec son jour : pendant un changement de date, l'ancien jour
  // ne doit pas s'afficher (ni s'envoyer) sous la nouvelle date.
  const [result, setResult] = useState(null) // { date, todo, day, countSunday, branchIds, now }
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const [todo, day, settings, branchIds] = await Promise.all([
        fetchUnconfirmedEvents(new Date(Date.now() - LONGEST_WAIT_MS)),
        tab === 'history' ? fetchDayEvents(date) : null,
        fetchAppSettings({ force: true }),
        // Une secrétaire voit les élèves de ses succursales.
        isCenterWide || !userId ? null : fetchUserBranchIds(userId),
      ])
      setResult({ date, todo, day, branchIds, countSunday: settings.attendanceCountSunday, now: Date.now() })
      return true
    } catch (err) {
      setError(err.message)
      return false
    }
  }, [tab, date, isCenterWide, userId])

  // Les professeurs pointent pendant la journée : la liste se tient à jour.
  useEffect(() => {
    let active = true
    const refresh = () => {
      if (document.visibilityState !== 'visible') return
      load().then((done) => {
        if (active && done) setError('')
      })
    }
    refresh()
    const timer = setInterval(refresh, REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [load])

  const history = tab === 'history'
  const now = result?.now || 0
  const countSunday = Boolean(result?.countSunday)

  const { todo, archive } = useMemo(() => {
    const visible = (list) =>
      (list || []).filter((event) => {
        // Élève sans succursale : montré à tous plutôt qu'à personne.
        if (!event.branchId) return true
        if (selectedBranch && selectedBranch !== 'all' && event.branchId !== selectedBranch) return false
        return !result.branchIds?.length || result.branchIds.includes(event.branchId)
      })
    if (!result) return { todo: null, archive: null }
    const status = (event) => statusOf(event, result.now, result.countSunday)
    return {
      todo: visible(result.todo).filter((event) => status(event) === 'pending'),
      archive: result.day && result.date === date ? visible(result.day).filter((event) => status(event) !== 'pending') : null,
    }
  }, [result, selectedBranch, date])

  const events = history ? archive : todo
  const places = useMemo(
    () => [...new Set((events || []).map(eventPlaceLabel))].sort((a, b) => a.localeCompare(b, 'fr')),
    [events]
  )
  const types = attendanceItems.filter((item) => (events || []).some((event) => event.event_type === item.id))
  const activePlace = places.includes(place) ? place : ''
  const activeType = types.some((item) => item.id === type) ? type : ''
  const search = plain(query.trim())

  // Les filtres choisissent les élèves ; leur carte garde tous leurs pointages,
  // puisque le message et la confirmation les réunissent.
  const cards = cardsOf(events || [], countSunday).filter(
    (card) =>
      (!search || plain(card.name).includes(search)) &&
      (!activePlace || card.events.some((event) => eventPlaceLabel(event) === activePlace)) &&
      (!activeType || card.events.some((event) => event.event_type === activeType)) &&
      (!history || !outcome || card.events.some((event) => statusOf(event, now, countSunday) === outcome))
  )
  const sections = history
    ? [{ id: date, title: dayLabel(date), cards: [...cards].sort((a, b) => a.name.localeCompare(b.name, 'fr')) }]
    : sectionsOf(cards, now)
  const todoCount = todo ? new Set(todo.map((event) => `${event.student_id}:${event.event_date}`)).size : null

  // Exécute une action puis relit la liste, même en cas d'échec : elle a pu
  // changer entre-temps.
  const run = async (action, done) => {
    setBusy(true)
    setError('')
    setNotice('')
    let message = ''
    try {
      await action()
      if (done) setNotice(done)
    } catch (err) {
      message = err.message
    }
    await load()
    if (message) setError(message)
    setBusy(false)
  }

  // Ce qui n'a pas encore été envoyé ; si tout l'a été, le message complet repart.
  const send = (card) => {
    if (busy) return
    const fresh = card.events.filter((event) => !event.parents_notified_at)
    const sent = fresh.length > 0 ? fresh : card.events
    const message = buildAttendanceMessage(
      card.name,
      card.date,
      byPlace(sent).map((group) => ({
        label: group.label === '—' ? '' : group.label,
        lines: group.events.map((event) => attendanceLine(event.event_type, event.detail)),
      }))
    )
    const link = whatsappLink(card.phone, message)
    // Dans le geste du clic : après un await, la fenêtre serait bloquée.
    const whatsapp = reserveWhatsAppWindow()
    if (whatsapp.blocked) {
      setError(WHATSAPP_BLOCKED_MESSAGE)
      return
    }
    run(async () => {
      try {
        await markEventsNotified(sent)
      } catch (err) {
        whatsapp.cancel()
        throw err
      }
      whatsapp.open(link)
    })
  }

  const confirm = (card) => run(() => confirmEvents(card.events), `${card.name} : confirmé, déplacé dans l’historique.`)
  const reopen = (list) => run(() => reopenEvents(list), 'Pointage remis dans la liste à traiter.')
  const changeSunday = (value) => run(() => saveAppSettings({ attendanceCountSunday: value }))

  const filtered = Boolean(search || activePlace || activeType || (history && outcome))

  return (
    <div className="pointages-page">
      <Header />
      <main className="pointages-content">
        <div className="pointages-heading">
          <div>
            <h1>Pointages</h1>
            <p>
              {history
                ? 'Les pointages confirmés, ou sortis de la liste après 48 h.'
                : 'Les pointages des professeurs arrivent ici. Envoyez le message aux parents si besoin, puis confirmez.'}
            </p>
          </div>
          <div className="pointages-tabs" role="group" aria-label="Choisir la liste">
            <button type="button" aria-pressed={!history} onClick={() => setTab('todo')}>
              À traiter <b>{todoCount ?? '–'}</b>
            </button>
            <button type="button" aria-pressed={history} onClick={() => setTab('history')}>Historique</button>
          </div>
        </div>

        <div className="pointages-filters">
          {history && (
            <label>
              <span>Jour</span>
              <input type="date" value={date} max={today()} onChange={(event) => event.target.value && setDate(event.target.value)} />
            </label>
          )}
          <label>
            <span>Matière / groupe</span>
            <select value={activePlace} onChange={(event) => setPlace(event.target.value)}>
              <option value="">Toutes les classes</option>
              {places.map((label) => <option key={label} value={label}>{label}</option>)}
            </select>
          </label>
          <label>
            <span>Motif</span>
            <select value={activeType} onChange={(event) => setType(event.target.value)}>
              <option value="">Tous les motifs</option>
              {types.map((item) => <option key={item.id} value={item.id}>{item.text}</option>)}
            </select>
          </label>
          {history && (
            <label>
              <span>Confirmation</span>
              <select value={outcome} onChange={(event) => setOutcome(event.target.value)}>
                <option value="">Toutes</option>
                <option value="confirmed">Par une personne</option>
                <option value="auto">Automatique</option>
              </select>
            </label>
          )}
          <label>
            <span>Élève</span>
            <input type="search" value={query} placeholder="Rechercher un nom" onChange={(event) => setQuery(event.target.value)} />
          </label>
        </div>

        {error && <p className="pointages-error" role="alert">{error}</p>}
        <p className="pointages-notice" role="status">{notice}</p>

        {!events ? (
          !error && <p className="pointages-empty">Chargement des pointages...</p>
        ) : cards.length === 0 ? (
          <p className="pointages-empty">
            {filtered && events.length > 0
              ? 'Aucun pointage ne correspond à ces filtres.'
              : history
                ? 'Rien dans l’historique pour ce jour.'
                : 'Aucun pointage à traiter.'}
            {selectedBranch !== 'all' && ` Succursale affichée : ${selectedBranchName}.`}
          </p>
        ) : (
          sections.map((section) => (
            <section key={section.id} className={`pointages-section ${section.id === 'urgent' ? 'is-urgent' : ''}`}>
              <h2>{section.title} <span>{section.cards.length}</span></h2>
              <ul className="pointages-list">
                {section.cards.map((card) => (
                  <EventCard
                    key={card.id}
                    card={card}
                    history={history}
                    now={now}
                    countSunday={countSunday}
                    busy={busy}
                    onSend={send}
                    onConfirm={confirm}
                    onReopen={reopen}
                  />
                ))}
              </ul>
            </section>
          ))
        )}

        {result && !history && (
          <div className="pointages-rule">
            <p>
              Sans confirmation, un pointage sort de la liste après 48 h et passe dans l’historique.
              {!countSunday && ' Le dimanche ne compte pas.'}
            </p>
            {isCenterWide && (
              <label>
                <input type="checkbox" checked={countSunday} disabled={busy} onChange={(event) => changeSunday(event.target.checked)} />
                Compter aussi le dimanche
              </label>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
