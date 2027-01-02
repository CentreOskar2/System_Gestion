import { useEffect, useState } from 'react'
import Icon from '../../Icon'
import { attendanceItems } from '../data/mockStudents'
import { initials, today } from '../utils/studentHelpers'
import { supabase } from '../../../supabaseClient'
import { academicMonths, normalizeMonthKey, paymentDayOf } from '../../Accounting/monthUtils'
import { isBlockPayment } from '../../Accounting/feesApi'
import { safeFilename } from '../../../utils/exportToPdf'
import { downloadPdfDocument } from '../../pdf/downloadPdf'
import StudentSheetPdf from '../../pdf/StudentSheetPdf'
import { waPhoneNumber } from '../../Accounting/delinquenciesApi'
import AddGradeModal from './AddGradeModal'
import EditAttendanceModal from './EditAttendanceModal'
import { formationRowPrice } from '../../Formations/formationsApi'
import { eventPlaceLabel, fetchStudentEvents } from '../attendanceApi'
import { fetchStudentGrades, formatGrade, GRADE_MAX, GRADE_SLOTS } from '../gradesApi'

const formatAmount = (value) => `${Number(value || 0).toLocaleString('fr-FR')} DH`

const formatDate = (value) => {
  const [year, month, day] = String(value || '').split('-')
  return year && month && day ? `${day}/${month}/${year}` : String(value || '—')
}

const NO_GRADES = { semesters: [], others: [] }

// Instant enregistré → « 02/01/2027 à 14:05 ».
const formatMoment = (value) => {
  const date = new Date(value)
  const time = date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  return `${date.toLocaleDateString('fr-FR')} à ${time}`
}

// Une note d'un professeur, avec qui l'a saisie, et qui l'a changée ou effacée.
function SlotGrade({ grade }) {
  if (!grade) return <td>—</td>
  return (
    <td>
      <span>{grade.value === null ? '—' : formatGrade(grade.value)}</span>
      {grade.authorName && <small>Saisie par {grade.authorName} le {formatMoment(grade.created_at)}</small>}
      {grade.updated_at && (
        <small className="is-edited">
          {grade.value === null ? 'Effacée' : 'Modifiée'}{grade.editorName && ` par ${grade.editorName}`} le {formatMoment(grade.updated_at)}
          {' '}(avant : {grade.previous_value === null ? 'vide' : formatGrade(grade.previous_value)})
        </small>
      )}
    </td>
  )
}

function monthsBetween(from, to) {
  return (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth()) + 1
}

const MONTHS = academicMonths()

const labelOf = (type) => attendanceItems.find((meta) => meta.id === type)?.text || type
const codeOf = (type) => attendanceItems.find((meta) => meta.id === type)?.code

const sumAmounts = (rows) => rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0)

// Sommes réellement encaissées pour l'élève, comptées comme la caisse
// (feesApi.js, cashPayments) : chaque matière réglée, plus chaque mois payé en
// bloc. Le résumé d'un mois réglé matière par matière n'est pas recompté.
function cashTotalsOf({ monthPayments, subjectRows, registrationPayments, registrationRefunds = [], formationPayments }) {
  const rowsByMonth = {}
  for (const row of subjectRows) {
    const month = normalizeMonthKey(row.month)
    if (!rowsByMonth[month]) rowsByMonth[month] = []
    rowsByMonth[month].push(row)
  }
  const blockPayments = monthPayments.filter(
    (payment) =>
      (!payment.status || payment.status === 'paid' || payment.status === 'validé') &&
      isBlockPayment(payment, rowsByMonth[normalizeMonthKey(payment.month)])
  )
  const tuition = sumAmounts(subjectRows) + sumAmounts(blockPayments)
  // Frais d'inscription gardés par le centre : versés moins remboursés.
  const registration = sumAmounts(registrationPayments) - sumAmounts(registrationRefunds)
  const formations = sumAmounts(formationPayments)
  return { tuition, registration, formations, total: tuition + registration + formations }
}

export default function StudentSheetModal({ student, close, catalog = null }) {
  const [subscriptions, setSubscriptions] = useState(null)
  const [payments, setPayments] = useState(null)
  const [cashTotals, setCashTotals] = useState(null)
  const [grades, setGrades] = useState(null)
  const [gradeModalOpen, setGradeModalOpen] = useState(false)
  const [selectedMonth, setSelectedMonth] = useState('all')
  // Matière / groupe du suivi ('all' : tous).
  const [selectedPlace, setSelectedPlace] = useState('all')
  const [events, setEvents] = useState(null)
  // Pointage en cours de modification, et compteur qui recharge le suivi
  // après une modification ou une suppression.
  const [editingEvent, setEditingEvent] = useState(null)
  const [eventsVersion, setEventsVersion] = useState(0)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const [subsRes, paymentsRes, studentGrades, subjectRowsRes, registrationRes, formationRes, refundsRes] = await Promise.all([
          supabase
            .from('student_subscriptions')
            .select('subject_id, group_id, teacher_id, pricing_type, monthly_price, subjects(name), groups(name)')
            .eq('student_id', student.id),
          supabase
            .from('student_payments')
            .select('month, amount, status, paid_at')
            .eq('student_id', student.id),
          // Des notes illisibles n'empêchent pas d'afficher le reste de la fiche.
          fetchStudentGrades(student.id).catch((err) => {
            console.error(err)
            return NO_GRADES
          }),
          supabase
            .from('student_payment_subjects')
            .select('month, amount, paid_at')
            .eq('student_id', student.id),
          supabase
            .from('registration_fee_payments')
            .select('amount')
            .eq('student_id', student.id),
          supabase
            .from('formation_payments')
            .select('amount, student_formations!inner(student_id)')
            .eq('student_formations.student_id', student.id),
          // Absente avant la migration 047 : l'erreur laisse simplement data vide.
          supabase
            .from('registration_fee_refunds')
            .select('amount')
            .eq('student_id', student.id),
        ])
        if (cancelled) return
        setSubscriptions(subsRes.data || [])
        setPayments(paymentsRes.data || [])
        setGrades(studentGrades)
        setCashTotals(cashTotalsOf({
          monthPayments: paymentsRes.data || [],
          subjectRows: subjectRowsRes.data || [],
          registrationPayments: registrationRes.data || [],
          registrationRefunds: refundsRes.data || [],
          formationPayments: formationRes.data || [],
        }))
      } catch (err) {
        if (cancelled) {
          console.error(err)
          setSubscriptions([])
          setPayments([])
          setGrades(NO_GRADES)
        }
      }
    }
    load()
    return () => { cancelled = true }
  }, [student.id])

  useEffect(() => {
    let cancelled = false
    async function loadEvents() {
      try {
        const data = await fetchStudentEvents(student.id, selectedMonth !== 'all' ? selectedMonth.slice(0, 7) : null)
        if (!cancelled) setEvents(data)
      } catch (err) {
        console.error(err)
        if (!cancelled) setEvents([])
      }
    }
    loadEvents()
    return () => { cancelled = true }
  }, [student.id, selectedMonth, eventsVersion])

  // Matières / groupes des pointages, pour vérifier une matière à la fois.
  const eventPlaces = [...new Set((events || []).map(eventPlaceLabel))].sort((a, b) => a.localeCompare(b, 'fr'))
  const placeFilter = eventPlaces.includes(selectedPlace) ? selectedPlace : 'all'
  const shownEvents = (events || []).filter((event) => placeFilter === 'all' || eventPlaceLabel(event) === placeFilter)

  const eventCounts = Object.fromEntries(attendanceItems.map((meta) => [meta.id, 0]))
  for (const event of shownEvents) {
    if (eventCounts[event.event_type] !== undefined) eventCounts[event.event_type] += 1
  }
  const totalRetardMinutes = shownEvents.reduce(
    (sum, event) => (event.event_type === 'retard' ? sum + (Number(event.detail) || 0) : sum),
    0
  )
  const logEvents = [...shownEvents].sort((a, b) =>
    String(a.event_date || '').localeCompare(String(b.event_date || ''))
  )

  const totalMonths = student.registrationDate
    ? Math.max(1, monthsBetween(new Date(student.registrationDate), new Date()))
    : 0
  const paidMonths = payments ? new Set(payments.map((p) => p.month?.slice(0, 7))).size : 0
  // Tout ce que l'élève a réellement versé : scolarité, frais d'inscription et
  // formations (avant, seuls les mois de scolarité soldés étaient comptés).
  const totalPaid = cashTotals?.total || 0

  const periodLabel =
    (selectedMonth === 'all'
      ? 'Bilan annuel'
      : MONTHS.find((month) => month.key === selectedMonth)?.label || selectedMonth) +
    (placeFilter !== 'all' ? ` — ${placeFilter}` : '')

  const stopPropagation = (e) => e.stopPropagation()

  const downloadPdf = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const eventStats = attendanceItems.map((meta) => ({
        id: meta.id,
        label: `${meta.code} · ${meta.text}`,
        count: eventCounts[meta.id],
        note: meta.id === 'retard' && totalRetardMinutes > 0 ? `${totalRetardMinutes} min` : undefined,
      }))
      const pdfLogEvents = logEvents.map((event) => ({ ...event, label: labelOf(event.event_type), place: eventPlaceLabel(event) }))
      // Au forfait, la fiche présente une ligne unique au lieu du détail par matière.
      const pdfSubscriptions = student.isPackage
        ? [{
            subject_id: 'forfait',
            subjects: { name: `Forfait ${student.level} — toutes matières` },
            groups: { name: student.groupSelections?.[0]?.groupName || 'Non assigné' },
            monthly_price: student.du_mois,
          }]
        : subscriptions || []
      await downloadPdfDocument(
        <StudentSheetPdf
          data={{
            student,
            subscriptions: pdfSubscriptions,
            grades: grades || NO_GRADES,
            logEvents: pdfLogEvents,
            eventStats,
            periodLabel,
            totalMonths,
            paidMonths,
            totalPaid,
            cashTotals,
            formatAmount,
            formatDate,
            generatedDate: formatDate(today()),
          }}
        />,
        `fiche-eleve-${safeFilename(student.name)}.pdf`
      )
    } catch (err) {
      console.error(err)
    } finally {
      setExporting(false)
    }
  }

  const openWhatsApp = () => {
    const phone = student.phone1 || student.phone2 || student.phone
    const number = waPhoneNumber(phone)
    if (!number) {
      alert('Aucun numéro de téléphone disponible')
      return
    }
    window.open(`https://wa.me/${number}`, '_blank', 'noopener,noreferrer')
  }

  const refreshGrades = async () => {
    try {
      setGrades(await fetchStudentGrades(student.id))
    } catch (err) {
      console.error(err)
    }
  }

  return (
    <div className="student-overlay sheet-overlay" onMouseDown={close}>
      <section className="student-sheet" onMouseDown={stopPropagation}>
        <button className="student-close" onClick={close}>
          <Icon name="close" />
        </button>
        <aside>
          <div className="sheet-profile">
            {student.photoUrl ? (
              <img className="sheet-profile-avatar-img" src={student.photoUrl} alt={student.name} />
            ) : (
              <span>{initials(student.name)}</span>
            )}
            <h2>{student.name}</h2>
            <small>{student.code}</small>
            <b>{student.level || (student.formations?.length ? 'Formation' : '')}</b>
          </div>
          <p>♟ &nbsp; Inscrit le {student.registrationDate || '—'}</p>
          <p>⏱ &nbsp; Paiement : {paymentDayOf(student) ? `le ${paymentDayOf(student)} de chaque mois` : '—'}</p>
          <p>⌖ &nbsp; {student.address || student.branch || '—'}</p>
          <p>♧ &nbsp; {student.phone || '—'}</p>
          {student.phone2 && <p>☎ &nbsp; {student.phone2}</p>}
          <p>♜ &nbsp; {[student.school, student.schoolClass].filter(Boolean).join(' · ') || student.level || '—'}</p>
          <section className="sheet-alerts">
            <h3>Alertes médicales / comportementales</h3>
            <p>{student.alerts || 'Aucune alerte enregistrée.'}</p>
          </section>
          <div className="sheet-contact">
            <button className="sheet-download" onClick={downloadPdf} disabled={exporting}>
              {exporting ? 'Génération du PDF…' : 'Télécharger Fiche Élève PDF'}
            </button>
            <button>⌕ &nbsp; Appeler</button>
            <button onClick={openWhatsApp}>◯ &nbsp; WhatsApp</button>
          </div>
        </aside>
        <main>
          <div className="paid-card">
            <small>MOIS PAYÉS</small>
            <strong>{totalMonths ? `${paidMonths}/${totalMonths}` : '—'}</strong>
            {totalPaid > 0 && <small>{formatAmount(totalPaid)} réglés</small>}
            {totalPaid > 0 && (
              <span className="paid-card-detail">
                {[
                  ['Scolarité', cashTotals.tuition],
                  ['Inscription', cashTotals.registration],
                  ['Formations', cashTotals.formations],
                ]
                  .filter(([, amount]) => amount > 0)
                  .map(([label, amount]) => `${label} : ${formatAmount(amount)}`)
                  .join(' · ')}
              </span>
            )}
          </div>
          <section className="monthly">
            <header>
              <h3>⌁ &nbsp; Suivi mensuel</h3>
              <div>
                <select value={selectedMonth} onChange={(event) => setSelectedMonth(event.target.value)}>
                  <option value="all">Tous les mois (Bilan Annuel)</option>
                  {MONTHS.map((month) => (
                    <option key={month.key} value={month.key}>{month.label}</option>
                  ))}
                </select>
                {eventPlaces.length > 1 && (
                  <select
                    aria-label="Filtrer le suivi par matière"
                    value={placeFilter}
                    onChange={(event) => setSelectedPlace(event.target.value)}
                  >
                    <option value="all">Toutes les matières</option>
                    {eventPlaces.map((place) => (
                      <option key={place} value={place}>{place}</option>
                    ))}
                  </select>
                )}
              </div>
            </header>
            <div className="monthly-stats">
              {attendanceItems.map((meta) => (
                <div key={meta.id} className={`is-${meta.id} ${eventCounts[meta.id] ? 'has-count' : ''}`} title={meta.text}>
                  <small><i className="attendance-code">{meta.code}</i> {meta.text}</small>
                  <b>{eventCounts[meta.id]}</b>
                  <span>
                    {meta.id === 'retard'
                      ? `${totalRetardMinutes} min`
                      : `événement${eventCounts[meta.id] > 1 ? 's' : ''}`}
                  </span>
                </div>
              ))}
            </div>
            {events === null ? (
              <p className="sheet-empty">Chargement du suivi...</p>
            ) : logEvents.length === 0 ? (
              <p className="sheet-empty">Aucun événement enregistré pour cette période.</p>
            ) : (
              <div className="sheet-events-log">
                <table>
                  <thead>
                    <tr><th>Date</th><th>Matière / Groupe</th><th>Événement</th><th>Note / Détail</th><th aria-label="Actions" /></tr>
                  </thead>
                  <tbody>
                    {logEvents.map((event, index) => (
                      <tr key={`${event.event_date}-${event.event_type}-${index}`}>
                        <td>{formatDate(event.event_date)}</td>
                        <td>{eventPlaceLabel(event)}</td>
                        <td className={`is-${event.event_type}`}>
                          {codeOf(event.event_type) && <i className="attendance-code">{codeOf(event.event_type)}</i>} {labelOf(event.event_type)}
                        </td>
                        <td>{event.detail || '—'}{event.authorName && <small className="sheet-event-author">Pointé par {event.authorName}</small>}</td>
                        <td className="sheet-event-actions">
                          <button
                            type="button"
                            title="Modifier ou supprimer ce pointage"
                            onClick={() => setEditingEvent(event)}
                          >
                            ✎ Modifier
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="grades">
            <header>
              <h3>Notes scolaires</h3>
              <button onClick={() => setGradeModalOpen(true)}>+ Ajouter une note</button>
            </header>
            {grades === null ? (
              <p className="sheet-empty">Chargement des notes...</p>
            ) : (
              <>
                {grades.semesters.length === 0 && grades.others.length === 0 && (
                  <p className="sheet-empty">Aucune note enregistrée.</p>
                )}
                {grades.semesters.length > 0 && (
                  <div className="sheet-grades-scroll">
                    <table className="sheet-semester-grades">
                      <thead>
                        <tr>
                          <th>Matière</th>
                          <th>Semestre</th>
                          {GRADE_SLOTS.map((slot) => <th key={slot}>Note {slot} /{GRADE_MAX}</th>)}
                          <th>Moyenne</th>
                        </tr>
                      </thead>
                      <tbody>
                        {grades.semesters.map((semester) => (
                          <tr key={semester.key}>
                            <td>{semester.subject}</td>
                            <td>{semester.session}<small>{semester.year}</small></td>
                            {GRADE_SLOTS.map((slot) => <SlotGrade key={slot} grade={semester.slots[slot]} />)}
                            <td><b>{semester.average === null ? '—' : formatGrade(semester.average)}</b></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {grades.others.length > 0 && (
                  <div className="sheet-grades-scroll">
                    {grades.semesters.length > 0 && <h4>Autres notes, ajoutées par l’administration</h4>}
                    <table>
                      <thead>
                        <tr><th>Matière</th><th>Note /20</th><th>N° examen</th><th>Session</th><th>Date</th></tr>
                      </thead>
                      <tbody>
                        {grades.others.map((grade) => (
                          <tr key={grade.id}>
                            <td>{grade.subjects?.name || '—'}</td>
                            <td><span>{Number(grade.value)}</span></td>
                            <td>{grade.exam || '—'}</td>
                            <td>{grade.session}</td>
                            <td>{formatDate(grade.grade_date)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>
          {/* Élève « formation seule » : pas de matière, la section serait vide. */}
          {!(student.formationOnly && student.formations?.length) && (
            <section className="enrolled-subjects">
              <h3>{student.isPackage ? 'Scolarité' : 'Matières inscrites'}</h3>
              <div>
                {student.isPackage ? (
                  // Au forfait l'élève n'a pas de ligne par matière : il suit tout le niveau.
                  <article>
                    <b>Forfait {student.level} — toutes matières</b>
                    <small>Groupe : {student.groupSelections?.[0]?.groupName || 'Non assigné'}</small>
                    <span>{formatAmount(student.du_mois)}</span>
                  </article>
                ) : subscriptions === null ? (
                  <p className="sheet-empty">Chargement des matières...</p>
                ) : subscriptions.length === 0 ? (
                  <p className="sheet-empty">Aucune matière inscrite.</p>
                ) : (
                  subscriptions.map((sub, index) => (
                    <article key={sub.subject_id || index}>
                      <b>{sub.subjects?.name || 'Matière inconnue'}</b>
                      <small>Groupe : {sub.groups?.name || 'Non assigné'}</small>
                      <span>{formatAmount(sub.monthly_price)}</span>
                    </article>
                  ))
                )}
              </div>
            </section>
          )}
          {student.formations?.length > 0 && (
            <section className="enrolled-subjects enrolled-formations">
              <h3>Formations inscrites</h3>
              <div>
                {student.formations.map((formation) => (
                  <article key={formation.formationLevelId}>
                    <b>{[formation.formationName, formation.levelName].filter(Boolean).join(' · ') || 'Formation'}</b>
                    <small>Groupe : {catalog?.groupsById?.[formation.groupId]?.name || 'Non assigné'}</small>
                    <span>{formatAmount(formationRowPrice(formation))}</span>
                  </article>
                ))}
              </div>
            </section>
          )}
        </main>
      </section>

      {editingEvent && (
        <EditAttendanceModal
          student={student}
          event={editingEvent}
          onSaved={() => setEventsVersion((version) => version + 1)}
          close={() => setEditingEvent(null)}
        />
      )}

      {gradeModalOpen && (
        <AddGradeModal
          student={student}
          onSaved={refreshGrades}
          close={() => setGradeModalOpen(false)}
        />
      )}
    </div>
  )
}
