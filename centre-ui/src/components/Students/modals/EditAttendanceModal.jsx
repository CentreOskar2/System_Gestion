import { useEffect, useState } from 'react'
import Icon from '../../Icon'
import { attendanceItems } from '../data/mockStudents'
import {
  deleteAttendanceEvent,
  eventPlaceId,
  eventPlaceLabel,
  fetchAttendancePlaces,
  updateAttendanceEvent,
} from '../attendanceApi'

const formatDate = (value) => {
  const [year, month, day] = String(value || '').split('-')
  return year && month && day ? `${day}/${month}/${year}` : String(value || '')
}

// Option « matière / groupe » d'origine du pointage.
const placeOfEvent = (event) => ({
  id: eventPlaceId(event),
  groupId: event.group_id == null ? '' : String(event.group_id),
  subjectId: event.subject_id ? String(event.subject_id) : null,
  label: eventPlaceLabel(event) + (event.subject_id ? '' : ' (matière non précisée)'),
})

// Corriger un pointage déjà enregistré (ouvert depuis la fiche élève) : la
// secrétaire s'est trompée de matière, de jour, d'événement ou de détail, ou
// le pointage n'aurait pas dû être fait (Supprimer).
export default function EditAttendanceModal({ student, event, close, onSaved }) {
  const [places, setPlaces] = useState(() => [placeOfEvent(event)])
  const currentPlaceId = eventPlaceId(event)
  const [placeId, setPlaceId] = useState(currentPlaceId)
  const [date, setDate] = useState(event.event_date || '')
  const [type, setType] = useState(event.event_type)
  const [detail, setDetail] = useState(event.detail || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    fetchAttendancePlaces(student.id)
      .then((options) => {
        if (!active) return
        // Le pointage garde sa matière / son groupe d'origine, même si
        // l'élève ne les suit plus (ou si la matière n'était pas précisée).
        const current = placeOfEvent(event)
        const known = options.some((option) => option.id === current.id)
        setPlaces(known ? options : [current, ...options])
      })
      .catch((err) => console.error(err))
    return () => { active = false }
  }, [student.id, event])

  const place = places.find((option) => option.id === placeId) || null
  const typeLabel = attendanceItems.find((item) => item.id === event.event_type)?.text || event.event_type

  const handleSave = async () => {
    if (saving) return
    setError('')
    if (!place) return setError('Choisissez la matière / le groupe.')
    if (!date) return setError('Choisissez une date.')
    setSaving(true)
    try {
      await updateAttendanceEvent(event, {
        date,
        type,
        groupId: place.groupId,
        subjectId: place.subjectId,
        detail,
      })
      onSaved()
      close()
    } catch (err) {
      console.error(err)
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (saving) return
    const ok = window.confirm(
      `Supprimer ce pointage de ${student.name} ?\n\n${typeLabel} — ${formatDate(event.event_date)} — ${eventPlaceLabel(event)}`
    )
    if (!ok) return
    setError('')
    setSaving(true)
    try {
      await deleteAttendanceEvent(event)
      onSaved()
      close()
    } catch (err) {
      console.error(err)
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    // Ouverte dans la fiche élève : le clic sur le fond ne ferme qu'elle, pas la fiche.
    <div className="student-overlay" onMouseDown={(e) => { e.stopPropagation(); close() }}>
      <section className="attendance-modal" onMouseDown={(e) => e.stopPropagation()}>
        <button className="student-close" onClick={close}><Icon name="close" /></button>
        <h2>Modifier le pointage — {student.name}</h2>
        <p>
          Pointage du {formatDate(event.event_date)} : {typeLabel}. Corrigez ce qui est faux, ou
          supprimez-le s'il n'aurait pas dû être fait.
        </p>

        <label className="attendance-group">
          <span>Matière / Groupe concerné *</span>
          <select value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
            {places.map((option) => (
              <option key={option.id} value={option.id}>{option.label}</option>
            ))}
          </select>
        </label>

        <label className="attendance-date">
          <span>Date</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>

        <label className="attendance-group attendance-edit-type">
          <span>Événement</span>
          <select value={type} onChange={(e) => setType(e.target.value)}>
            {attendanceItems.map((item) => (
              <option key={item.id} value={item.id}>{item.code} — {item.text}</option>
            ))}
          </select>
        </label>

        <label className="attendance-group">
          <span>{type === 'retard' ? 'Nombre de minutes' : 'Détail (optionnel)'}</span>
          {type === 'retard' ? (
            <input type="number" min="0" value={detail} onChange={(e) => setDetail(e.target.value)} />
          ) : (
            <textarea placeholder="Détail (optionnel)..." value={detail} onChange={(e) => setDetail(e.target.value)} />
          )}
        </label>

        {error && <p className="sheet-empty" style={{ marginTop: 14 }}>{error}</p>}
        <footer>
          <button type="button" className="attendance-delete" onClick={handleDelete} disabled={saving}>
            Supprimer
          </button>
          <button type="button" onClick={close}>Annuler</button>
          <button type="button" onClick={handleSave} disabled={saving}>
            {saving ? 'Enregistrement...' : 'Enregistrer'}
          </button>
        </footer>
      </section>
    </div>
  )
}
