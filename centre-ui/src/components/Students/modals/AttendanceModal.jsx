import { useEffect, useMemo, useState } from 'react'
import Icon from '../../Icon'
import { attendanceItems } from '../data/mockStudents'
import { fetchAttendancePlaces, saveAttendanceEvents } from '../attendanceApi'
import { reserveWhatsAppWindow, whatsappLink } from '../../Accounting/delinquenciesApi'
import { today } from '../utils/studentHelpers'

const formatDate = (value) => {
  const [year, month, day] = String(value || '').split('-')
  return year && month && day ? `${day}/${month}/${year}` : String(value || '')
}

const ARABIC_LABELS = Object.fromEntries(attendanceItems.map((item) => [item.id, item.ar]))

const buildWhatsAppMessage = (student, date, groupLabel, lines) => {
  const list = lines.map((line) => `• ${line}`).join('\n')
  const groupLine = groupLabel ? `\nMatière / groupe : *${groupLabel}*\n` : ''
  return (
    `مرحباً،\n\n` +
    `تقرير المتابعة للتلميذ(ة) *${student.name}* بتاريخ *${formatDate(date)}* :\n` +
    `${groupLine}${list}\n\n` +
    `يرجى التواصل مع إدارة مركز أوسكار عند الحاجة.\n\n` +
    `مع تحياتنا،\n*مركز أوسكار*`
  )
}

export default function AttendanceModal({ student, close }) {
  const [date, setDate] = useState(today())
  const [selected, setSelected] = useState([])
  const [details, setDetails] = useState({})
  const [selectedGroupId, setSelectedGroupId] = useState('')
  const [groupOptions, setGroupOptions] = useState([])
  const [loadingGroups, setLoadingGroups] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true

    async function fetchGroups() {
      if (!student?.id) return
      setLoadingGroups(true)
      try {
        const nextOptions = await fetchAttendancePlaces(student.id)
        if (!active) return
        setGroupOptions(nextOptions)
        // Choisie d'office seulement s'il n'y en a qu'une : avec plusieurs
        // matières, la première de la liste recevait le pointage sans qu'on
        // l'ait choisie.
        setSelectedGroupId((previous) => previous || (nextOptions.length === 1 ? nextOptions[0].id : ''))
      } catch (err) {
        console.error(err)
        if (active) {
          setGroupOptions([])
          setSelectedGroupId('')
        }
      } finally {
        if (active) setLoadingGroups(false)
      }
    }

    fetchGroups()
    return () => { active = false }
  }, [student?.id])

  const selectedGroupLabel = useMemo(
    () => groupOptions.find((option) => option.id === selectedGroupId)?.label || '',
    [groupOptions, selectedGroupId]
  )
  const selectedGroup = useMemo(
    () => groupOptions.find((option) => option.id === selectedGroupId) || null,
    [groupOptions, selectedGroupId]
  )

  const toggle = (id) => {
    setSelected((items) => {
      const selectedState = items.includes(id)
      if (selectedState) {
        setDetails((map) => {
          const next = { ...map }
          delete next[id]
          return next
        })
        return items.filter((item) => item !== id)
      }
      return [...items, id]
    })
  }

  // Le texte est gardé tel que tapé : le nettoyer à chaque frappe effaçait
  // l'espace qu'on venait de taper, et empêchait d'écrire plus d'un mot. Il
  // n'est nettoyé qu'à l'enregistrement (detailOf).
  const setDetail = (id, value) => {
    setDetails((map) => ({ ...map, [id]: String(value ?? '') }))
  }
  const detailOf = (id) => String(details[id] ?? '').trim()

  const lineOf = (id) => {
    const text = ARABIC_LABELS[id] || id
    const detail = detailOf(id)
    if (id === 'retard' && detail) return `تأخير: ${detail} دقائق`
    if (detail) return `${text} (${detail})`
    return text
  }

  const handleSave = async () => {
    if (saving) return
    setError('')

    if (!selectedGroup) {
      setError('Sélectionnez une matière / groupe concerné avant d’enregistrer.')
      return
    }

    if (selected.length === 0) {
      setError('Cochez au moins un événement avant d’enregistrer.')
      return
    }

    if (!date) {
      setError('Choisissez une date avant d’enregistrer.')
      return
    }

    const message = buildWhatsAppMessage(student, date, selectedGroupLabel, selected.map(lineOf))
    const link = whatsappLink(student.phone, message)
    // Avant l'enregistrement : ouverte après, la fenêtre est bloquée (voir reserveWhatsAppWindow).
    const whatsapp = link ? reserveWhatsAppWindow() : null

    setSaving(true)
    try {
      // Le groupe ET la matière choisis : un même groupe porte souvent
      // plusieurs matières (ex. Maths et PC), qui ont chacune leur pointage.
      await saveAttendanceEvents({
        studentId: student.id,
        groupId: selectedGroup.groupId,
        subjectId: selectedGroup.subjectId,
        date,
        events: selected.map((id) => ({ type: id, detail: detailOf(id) })),
      })
      if (whatsapp?.blocked) {
        setError("Pointage enregistré, mais le navigateur a bloqué WhatsApp : autorisez les fenêtres pop-up pour ce site.")
        return
      }
      whatsapp?.open(link)
      close()
    } catch (err) {
      whatsapp?.cancel()
      console.error(err)
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return <div className="student-overlay" onMouseDown={close}>
    <section className="attendance-modal attendance-modal-wide" onMouseDown={(event) => event.stopPropagation()}>
      <button className="student-close" onClick={close}><Icon name="close" /></button>
      <h2>Pointage — {student.name}</h2>
      <p>Cochez tous les événements applicables (cumulables).</p>

      <div className="attendance-fields">
      <label className="attendance-group">
        <span>Matière / Groupe concerné *</span>
        <select
          value={selectedGroupId}
          onChange={(event) => setSelectedGroupId(event.target.value)}
          disabled={loadingGroups || groupOptions.length === 0}
        >
          {groupOptions.length === 0 ? (
            <option value="">Aucun groupe inscrit</option>
          ) : (
            <>
              <option value="">Sélectionner...</option>
              {groupOptions.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </>
          )}
        </select>
      </label>

      <label className="attendance-date">
        <span>Date</span>
        <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
      </label>

      </div>

      <div className="attendance-grid">
        {attendanceItems.map((item) => {
          const checked = selected.includes(item.id)
          return (
            <div className={`attendance-item is-${item.id} ${checked ? 'checked' : ''}`} key={item.id}>
              <label className="attendance-choice">
                <i className="attendance-code">{item.code}</i>
                <span>
                  <b>{item.text}</b>
                  <small lang="ar" dir="rtl">{item.ar}</small>
                </span>
                <input type="checkbox" checked={checked} onChange={() => toggle(item.id)} />
              </label>
              {checked && (item.id === 'retard' ? (
                <input
                  className="attendance-detail-field"
                  type="number"
                  min="0"
                  aria-label="Nombre de minutes de retard"
                  placeholder="Nombre de minutes"
                  value={details[item.id] || ''}
                  onChange={(event) => setDetail(item.id, event.target.value)}
                />
              ) : (
                <textarea
                  className="attendance-detail-field"
                  rows={2}
                  aria-label={`Détail — ${item.text}`}
                  placeholder="Détail (optionnel)..."
                  value={details[item.id] || ''}
                  onChange={(event) => setDetail(item.id, event.target.value)}
                />
              ))}
            </div>
          )
        })}
      </div>

      {error && <p className="sheet-empty" style={{ marginTop: 14 }}>{error}</p>}
      <footer>
        <span className="attendance-count">{selected.length} événement{selected.length > 1 ? 's' : ''} coché{selected.length > 1 ? 's' : ''}</span>
        <button onClick={close}>Annuler</button>
        <button onClick={handleSave} disabled={saving || loadingGroups || groupOptions.length === 0}>
          {saving ? 'Enregistrement...' : 'Enregistrer'}
        </button>
      </footer>
    </section>
  </div>
}
