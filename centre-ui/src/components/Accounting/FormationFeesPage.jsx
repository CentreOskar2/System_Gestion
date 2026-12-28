import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import Header from '../shared/Header'
import { Banknote, Search, TrendingUp, Users, Wallet } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import { useBranch } from '../../context/BranchContext'
import { fetchFormationFeesData, recordFormationPayment, cancelFormationPayment } from '../Formations/formationsApi'
import {
  accountingDayBucket,
  billingDueDate,
  formatFrenchDate,
  monthLabelOf,
  normalizeMonthKey,
  parseLocalDate,
  receiptDateFromRegistration,
  schoolYearOptions,
  schoolYearLabel,
  currentMonthKey,
  schoolYearStartOfMonth,
} from './monthUtils'
import { fetchAppSettings } from '../../appSettings'
import { fetchRegistrationFees, fetchRegistrationFeeRevenue, recordRegistrationFeePayment } from './registrationFeesApi'
import { formationCashPayments, formationMonthSummary, receivedIn, registrationCashOf } from './revenueSummary'
import RegistrationFeeModal from './RegistrationFeeModal'
import RegistrationFeeBadge from './RegistrationFeeBadge'
import { printPdfDocument } from '../pdf/downloadPdf'
import RegistrationFeeReceiptPdf from '../pdf/RegistrationFeeReceiptPdf'
import FormationFeeReceiptPdf from '../pdf/FormationFeeReceiptPdf'
import DailyHistoryPanel from './DailyHistoryPanel'
import './FeesPage.css'
import './FormationFeesPage.css'

// Mêmes rôles « centre » que le calendrier de scolarité : eux seuls voient la
// caisse entière, les autres ne voient que leurs propres encaissements.
const CENTER_WIDE_ROLES = ['super_admin', 'admin', 'director']

function buildSchoolMonths(startYear) {
  const year = Number(startYear)
  if (!Number.isFinite(year)) return []
  return Array.from({ length: 12 }, (_, index) => {
    const monthNumber = ((index + 8) % 12) + 1
    const monthYear = index >= 4 ? year + 1 : year
    const monthKey = `${monthYear}-${String(monthNumber).padStart(2, '0')}-01`
    return { key: monthKey, label: monthLabelOf(monthKey) }
  })
}

function toNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

// Valeur saisie dans la modale ; une case vide ou invalide retombe sur le prix habituel.
function enteredAmount(value, fallback) {
  const amount = Number(String(value ?? '').replace(',', '.'))
  return String(value ?? '').trim() !== '' && Number.isFinite(amount) && amount >= 0 ? amount : fallback
}

export default function FormationFeesPage() {
  const { user, role } = useAuth()
  const { selectedBranch } = useBranch()
  const isCenterWide = CENTER_WIDE_ROLES.includes(role)

  const [rows, setRows] = useState([])
  const [paymentsByEnrollment, setPaymentsByEnrollment] = useState({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [schoolYearStart, setSchoolYearStart] = useState(() => String(schoolYearStartOfMonth(currentMonthKey())))
  const [selected, setSelected] = useState(null)
  // Montant saisi dans la modale d'encaissement (demi-mois, remise...).
  const [amountInput, setAmountInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [nowTick, setNowTick] = useState(() => Date.now())
  const [activeView, setActiveView] = useState('calendar')
  const [appSettings, setAppSettings] = useState(null)
  const [registrationFees, setRegistrationFees] = useState({})
  const [registrationCash, setRegistrationCash] = useState([])
  // Mois consulté pour les cartes, comme sur la page Frais de scolarité.
  const [statsMonthKey, setStatsMonthKey] = useState(() => currentMonthKey())
  const [feeModal, setFeeModal] = useState(null)

  const schoolYearKeyLabel = schoolYearLabel(schoolYearStart)
  const reload = useMemo(() => ({ branch: selectedBranch }), [selectedBranch])

  useEffect(() => {
    let active = true
    fetchFormationFeesData(reload.branch)
      .then((data) => {
        if (!active) return
        setRows(data.rows)
        setPaymentsByEnrollment(data.paymentsByEnrollment)
        setError('')
      })
      .catch((err) => {
        console.error(err)
        if (active) setError(err.message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [reload])

  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 60000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    let active = true
    fetchAppSettings()
      .then((settings) => {
        if (active) setAppSettings(settings)
      })
      .catch((err) => console.error(err))
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    fetchRegistrationFees(schoolYearKeyLabel)
      .then((fees) => {
        if (active) setRegistrationFees(fees)
      })
      .catch((err) => console.error(err))
    return () => {
      active = false
    }
  }, [schoolYearKeyLabel])

  // Caisse des frais d'inscription, relue quand ils changent (versement enregistré).
  useEffect(() => {
    let active = true
    fetchRegistrationFeeRevenue()
      .then((data) => {
        if (active) setRegistrationCash(data)
      })
      .catch((err) => {
        console.error(err)
        if (active) setError(err.message)
      })
    return () => {
      active = false
    }
  }, [registrationFees])

  const schoolMonths = useMemo(() => buildSchoolMonths(schoolYearStart), [schoolYearStart])
  const changeSchoolYear = (value) => {
    setSchoolYearStart(value)
    const months = buildSchoolMonths(value)
    const key = currentMonthKey()
    setStatsMonthKey(months.some((month) => month.key === key) ? key : months[0]?.key || key)
  }
  const today = useMemo(() => parseLocalDate(accountingDayBucket(new Date(nowTick))), [nowTick])
  const currentDayKey = accountingDayBucket(new Date(nowTick))

  const formationData = useMemo(() => ({ rows, paymentsByEnrollment }), [rows, paymentsByEnrollment])
  // Caisse de cette page : les mensualités de formation, et les frais
  // d'inscription des élèves sans niveau scolaire (la page Scolarité compte ceux
  // des autres). Chaque versement compte le jour où il a été reçu.
  const formationPayments = useMemo(() => formationCashPayments(formationData), [formationData])
  const registrationPayments = useMemo(
    () => registrationCashOf(registrationCash, selectedBranch).formation,
    [registrationCash, selectedBranch]
  )
  const allPayments = useMemo(() => [...formationPayments, ...registrationPayments], [formationPayments, registrationPayments])

  const scopedPayments = useMemo(
    () => (isCenterWide ? allPayments : allPayments.filter((payment) => payment.paid_by === user?.id)),
    [allPayments, isCenterWide, user?.id]
  )

  const dayTotal = useMemo(
    () =>
      scopedPayments
        .filter((payment) => accountingDayBucket(payment.paid_at) === currentDayKey)
        .reduce((sum, payment) => sum + toNumber(payment.amount), 0),
    [scopedPayments, currentDayKey]
  )
  // Chiffres du mois consulté : calcul partagé avec le Tableau de bord.
  const monthCash = useMemo(
    () => ({ formation: receivedIn(formationPayments, statsMonthKey), registration: receivedIn(registrationPayments, statsMonthKey) }),
    [formationPayments, registrationPayments, statsMonthKey]
  )
  const monthSummary = useMemo(() => formationMonthSummary(formationData, statsMonthKey), [formationData, statsMonthKey])
  const mySettledCount = useMemo(
    () =>
      new Set(
        formationPayments
          .filter((p) => p.paid_by === user?.id && normalizeMonthKey(p.month) === statsMonthKey && monthSummary.settled.has(p.student_id))
          .map((p) => p.student_id)
      ).size,
    [formationPayments, user?.id, statsMonthKey, monthSummary]
  )
  const statsMonthLabel = monthLabelOf(statsMonthKey)

  const shown = useMemo(
    () =>
      rows.filter((row) =>
        `${row.studentName} ${row.code} ${row.formationName} ${row.levelName}`
          .toLowerCase()
          .includes(query.toLowerCase())
      ),
    [rows, query]
  )

  const paymentFor = (row, monthKey) =>
    (paymentsByEnrollment[row.id] || []).find((payment) => normalizeMonthKey(payment.month) === monthKey)
  const selectedPayment = selected ? paymentFor(selected.row, schoolMonths[selected.index]?.key) : null

  const stateOf = (row, index) => {
    const monthKey = schoolMonths[index]?.key
    if (!monthKey) return 'disabled'
    // Avant son inscription à la formation, le mois n'a pas à être facturé.
    const enrolledMonth = normalizeMonthKey(row.enrolledAt)
    if (enrolledMonth && monthKey < enrolledMonth) return 'disabled'
    if (paymentFor(row, monthKey)) return 'paid'
    if (!row.active) return 'inactive'
    // L'échéance suit le jour de paiement de l'élève (à défaut le jour
    // d'inscription à la formation), jamais avant le début de la formation.
    const dueDate = billingDueDate(row.enrolledAt, monthKey, row.paymentDay)
    if (dueDate && today && today < dueDate) return 'pending'
    return 'unpaid'
  }

  const rowsById = useMemo(() => Object.fromEntries(rows.map((row) => [row.id, row])), [rows])
  const rowsByStudent = useMemo(() => {
    const map = {}
    for (const row of rows) {
      if (!map[row.studentId]) map[row.studentId] = []
      map[row.studentId].push(row)
    }
    return map
  }, [rows])

  // Détail d'une ligne de l'historique journalier : par élève, ce qui a été
  // encaissé ce jour-là et ce qui restait dû, à la fin de ce jour, sur les mois
  // concernés — les autres formations de l'élève pas encore réglées, à leur
  // prix mensuel. Un mois réglé en demi-mois compte comme réglé.
  const describeDayPayments = (dayPayments, dayKey) => {
    const byStudent = new Map()
    for (const payment of dayPayments) {
      if (!byStudent.has(payment.student_id)) byStudent.set(payment.student_id, [])
      byStudent.get(payment.student_id).push(payment)
    }
    return [...byStudent.entries()]
      .map(([studentId, list]) => {
        const enrollments = rowsByStudent[studentId] || []
        const first = enrollments[0]
        const lines = []
        const months = new Set()
        for (const payment of list) {
          const amount = toNumber(payment.amount)
          if (String(payment.id).startsWith('registration-')) {
            lines.push({ label: payment.label || "Frais d'inscription", month: '', amount })
            continue
          }
          const monthKey = normalizeMonthKey(payment.month)
          months.add(monthKey)
          const row = rowsById[payment.enrollment_id]
          lines.push({
            label: row ? `${row.formationName} · ${row.levelName}` : 'Formation',
            month: monthLabelOf(monthKey),
            amount,
          })
        }
        const paidBy = (row, monthKey) =>
          (paymentsByEnrollment[row.id] || []).some(
            (payment) =>
              normalizeMonthKey(payment.month) === monthKey &&
              (!payment.paid_at || accountingDayBucket(payment.paid_at) <= dayKey)
          )
        let remaining = 0
        for (const monthKey of months) {
          for (const row of enrollments) {
            if (row.stopped) continue
            const enrolledMonth = normalizeMonthKey(row.enrolledAt)
            if (enrolledMonth && monthKey < enrolledMonth) continue
            if (!paidBy(row, monthKey)) remaining += row.monthlyPrice
          }
        }
        return {
          id: studentId,
          // Sans formation (inscription seule) : le nom vient du versement.
          name: first?.studentName || list.find((payment) => payment.studentName)?.studentName || 'Élève supprimé',
          code: first?.code || '',
          registrationDate: first?.registrationDate || '',
          lines,
          total: lines.reduce((sum, line) => sum + line.amount, 0),
          remaining: months.size > 0 ? remaining : null,
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  }

  const openCell = (row, index) => {
    const status = stateOf(row, index)
    if (status === 'disabled' || status === 'inactive') return
    setSelected({ row, index, status })
    setAmountInput(String(row.monthlyPrice))
  }

  const validatePayment = async () => {
    if (!selected || saving) return
    setSaving(true)
    setError('')
    try {
      const { row, index } = selected
      const monthKey = schoolMonths[index].key
      const amount = enteredAmount(amountInput, row.monthlyPrice)
      const saved = await recordFormationPayment({
        enrollmentId: row.id,
        month: monthKey,
        amount,
        userId: user?.id || null,
      })
      setPaymentsByEnrollment((prev) => ({
        ...prev,
        [row.id]: [
          ...(prev[row.id] || []).filter((payment) => normalizeMonthKey(payment.month) !== monthKey),
          {
            id: saved.id,
            month: monthKey,
            amount: Number(saved.amount || 0),
            status: 'paid',
            paid_at: saved.paid_at,
            paid_by: saved.paid_by,
          },
        ],
      }))
      setSelected(null)
      await printFormationReceipt(row, schoolMonths[index], amount)
    } catch (err) {
      console.error(err)
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const undoPayment = async () => {
    if (!selected || saving) return
    const { row, index } = selected
    const monthKey = schoolMonths[index].key
    const payment = paymentFor(row, monthKey)
    if (!payment?.id) return
    setSaving(true)
    setError('')
    try {
      await cancelFormationPayment(payment.id)
      setPaymentsByEnrollment((prev) => ({
        ...prev,
        [row.id]: (prev[row.id] || []).filter((item) => item.id !== payment.id),
      }))
      setSelected(null)
    } catch (err) {
      console.error(err)
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  // Le reçu est imprimé APRÈS l'enregistrement du paiement, et son échec ne doit
  // jamais laisser croire que l'encaissement a échoué : d'où le message distinct.
  // Comme pour la scolarité, le reçu est daté de l'échéance du mois.
  const printFormationReceipt = async (row, month, amount) => {
    try {
      await printPdfDocument(
        <FormationFeeReceiptPdf
          student={{ name: row.studentName, code: row.code, photoUrl: row.photoUrl }}
          formationName={row.formationName}
          levelName={row.levelName}
          groupName={row.groupName}
          monthLabel={month.label}
          amount={amount}
          dateLabel={formatFrenchDate(receiptDateFromRegistration(row.enrolledAt, month.key, row.paymentDay))}
        />
      )
    } catch (err) {
      console.error(err)
      setError("Le paiement est bien enregistré, mais le reçu n'a pas pu être imprimé.")
    }
  }

  const registrationFeeOf = (row) => registrationFees[row.studentId] || null

  // dueAmount : montant des frais (ajustable) ; paidAmount : tout le reste ou
  // une avance saisie par la secrétaire.
  const validateRegistrationFee = async ({ dueAmount, paidAmount }) => {
    if (!feeModal || saving) return
    setSaving(true)
    setError('')
    try {
      const { row } = feeModal
      const paidBefore = registrationFeeOf(row)?.paidTotal || 0
      const { fee, paidNow, paidAt } = await recordRegistrationFeePayment({
        studentId: row.studentId,
        schoolYear: schoolYearKeyLabel,
        dueAmount,
        paidAmount,
        userId: user?.id || null,
      })
      setRegistrationFees((prev) => ({ ...prev, [row.studentId]: fee }))
      setFeeModal(null)
      try {
        await printPdfDocument(
          <RegistrationFeeReceiptPdf
            student={{ name: row.studentName, code: row.code, level: row.formationName, photoUrl: row.photoUrl }}
            amount={paidNow}
            dueAmount={fee.amount}
            paidBefore={paidBefore}
            remaining={fee.remaining}
            schoolYear={schoolYearKeyLabel}
            dateLabel={formatFrenchDate(accountingDayBucket(paidAt || new Date()))}
          />
        )
      } catch (err) {
        console.error(err)
        setError("Les frais sont bien encaissés, mais le reçu n'a pas pu être imprimé.")
      }
    } catch (err) {
      console.error(err)
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  // La colonne « Frais d'inscription » se lit par ÉLÈVE, pas par inscription :
  // un élève suivant deux formations ne doit pas voir deux fois le même bouton.
  // On ne l'affiche donc que sur sa première ligne du tableau.
  const firstRowIdByStudent = useMemo(() => {
    const seen = new Map()
    for (const row of shown) {
      if (!seen.has(row.studentId)) seen.set(row.studentId, row.id)
    }
    return seen
  }, [shown])

  return (
    <div className="fees-page">
      <Header />
      <main className="fees-content">
        <div className="fees-heading">
          <h1>Comptabilité</h1>
          <p>Gestion financière du centre.</p>
        </div>
        <nav className="accounting-tabs">
          <Link to="/accounting/fees">Frais de scolarité</Link>
          <Link to="/accounting/registration-fees">Frais d'inscription</Link>
          <Link className="active" to="/accounting/formations">Frais de formation</Link>
          <Link to="/accounting/delinquencies">Retards & Impayés</Link>
          <Link to="/accounting/salaries">Salaires Profs</Link>
          <Link to="/accounting/expenses">Charges</Link>
          <Link to="/accounting/profit">Bénéfice net</Link>
        </nav>

        <div className="fees-toolbar">
          <label className="fees-year-select">
            <span>Année scolaire</span>
            <select value={schoolYearStart} onChange={(e) => changeSchoolYear(e.target.value)}>
              {schoolYearOptions().map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className="fees-year-select">
            <span>Mois consulté</span>
            <select value={statsMonthKey} onChange={(e) => setStatsMonthKey(e.target.value)}>
              {schoolMonths.map((month) => <option key={month.key} value={month.key}>{month.label}</option>)}
            </select>
          </label>
          <div className="fees-view-switch">
            <button className={activeView === 'calendar' ? 'active' : ''} onClick={() => setActiveView('calendar')}>Calendrier</button>
            <button className={activeView === 'history' ? 'active' : ''} onClick={() => setActiveView('history')}>Historique journalier</button>
          </div>
        </div>

        <section className="fee-stats">
          <article>
            <span>{isCenterWide ? "Encaissé aujourd'hui" : "Mes encaissements aujourd'hui"}</span>
            <strong>{dayTotal.toLocaleString('fr-FR')} DH</strong>
            <small className="fee-stat-sub">Formations et frais d’inscription « formation seule »</small>
            <i className="fee-stat-icon fee-stat-icon--green"><TrendingUp size={20} /></i>
          </article>
          {isCenterWide && (
            <article>
              <span>Encaissé en {statsMonthLabel}</span>
              <strong>{(monthCash.formation + monthCash.registration).toLocaleString('fr-FR')} DH</strong>
              <small className="fee-stat-sub">
                Formations {monthCash.formation.toLocaleString('fr-FR')} DH · Inscription {monthCash.registration.toLocaleString('fr-FR')} DH
              </small>
              <i className="fee-stat-icon fee-stat-icon--green"><Banknote size={20} /></i>
            </article>
          )}
          <article>
            <span>Reste à payer pour {statsMonthLabel}</span>
            <strong>{monthSummary.remaining.toLocaleString('fr-FR')} DH</strong>
            {isCenterWide && (
              <small className="fee-stat-sub">
                Payé {monthSummary.paid.toLocaleString('fr-FR')} DH sur {monthSummary.expected.toLocaleString('fr-FR')} DH attendus
              </small>
            )}
            <i className="fee-stat-icon"><Wallet size={20} /></i>
          </article>
          <article>
            <span>{isCenterWide ? 'Élèves ayant tout réglé' : 'Mes élèves encaissés'} — {statsMonthLabel}</span>
            <strong>{isCenterWide ? monthSummary.settled.size : mySettledCount}</strong>
            {isCenterWide && <small className="fee-stat-sub">sur {monthSummary.billable.size} élève{monthSummary.billable.size > 1 ? 's' : ''} à facturer</small>}
            <i className="fee-stat-icon"><Users size={20} /></i>
          </article>
        </section>

        {error && <div className="fees-error">Erreur : {error}</div>}

        <label className="fees-search">
          <Search size={22} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher un élève ou une formation..." />
        </label>

        {activeView === 'history' ? (
          <DailyHistoryPanel
            payments={scopedPayments}
            schoolMonths={schoolMonths}
            schoolYearStart={schoolYearStart}
            branchId={selectedBranch}
            isCenterWide={isCenterWide}
            currentDayKey={currentDayKey}
            sheetName="Historique formations"
            filePrefix="historique-formations"
            describePayments={describeDayPayments}
          />
        ) : loading ? (
          <div className="fees-loading">Chargement des frais de formation...</div>
        ) : rows.length === 0 ? (
          <div className="fees-loading">
            Aucune inscription en formation. Créez vos formations dans Paramètres &gt; Formations,
            puis inscrivez un élève depuis la page Étudiants.
          </div>
        ) : (
          <div className="fees-table-wrap">
            <table className="fees-table">
              <thead>
                <tr>
                  <th>Élève</th>
                  <th>Formation</th>
                  <th>Niveau</th>
                  <th>Groupe</th>
                  <th>Dû/mois</th>
                  <th>Frais d'inscription</th>
                  {schoolMonths.map((month) => <th key={month.key}>{month.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <div className="fee-student">
                        <span><b>{row.studentName}</b><small>{row.code}</small></span>
                      </div>
                    </td>
                    <td>
                      {row.formationName}
                      {row.stopped && <span className="formation-stopped" title="Formation retirée à l'élève : seuls ses paiements passés restent affichés.">Arrêtée</span>}
                    </td>
                    <td>{row.levelName}</td>
                    <td>{row.groupName || <span className="formation-no-group">—</span>}</td>
                    <td><b>{row.monthlyPrice.toLocaleString('fr-FR')} DH</b></td>
                    <td>
                      {!row.formationOnly ? (
                        // L'élève suit aussi un cursus : ses frais d'inscription
                        // se règlent sur le calendrier de scolarité, où il figure.
                        <span className="registration-elsewhere" title="Cet élève est inscrit à un cycle : ses frais d'inscription se règlent sur la page Frais de scolarité.">
                          Sur la scolarité
                        </span>
                      ) : firstRowIdByStudent.get(row.studentId) !== row.id ? (
                        <span className="registration-elsewhere">—</span>
                      ) : (
                        <RegistrationFeeBadge fee={registrationFeeOf(row)} onOpen={() => setFeeModal({ row })} />
                      )}
                    </td>
                    {schoolMonths.map((month, index) => {
                      const status = stateOf(row, index)
                      return (
                        <td key={month.key}>
                          <button
                            aria-label={`${month.label} : ${status}`}
                            className={`payment-dot ${status}`}
                            disabled={status === 'inactive' || status === 'disabled'}
                            onClick={() => openCell(row, index)}
                          />
                        </td>
                      )
                    })}
                  </tr>
                ))}
                {shown.length === 0 && (
                  <tr><td colSpan={6 + schoolMonths.length} className="daily-history-empty">Aucun résultat pour cette recherche.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </main>

      {selected && (
        <div className="fee-modal-bg" onMouseDown={() => !saving && setSelected(null)}>
          <section className="fee-modal" onMouseDown={(e) => e.stopPropagation()}>
            <h2>{selected.status === 'paid' ? 'Annuler le paiement' : 'Valider le paiement'}</h2>
            <p>
              <b>{selected.row.studentName}</b> — {selected.row.formationName} · {selected.row.levelName}
              <br />
              {schoolMonths[selected.index]?.label}
            </p>
            {selected.status === 'paid' ? (
              <div className="payment-amount">
                <span>Montant payé</span>
                <strong>{toNumber(selectedPayment?.amount).toLocaleString('fr-FR')} DH</strong>
                {selectedPayment?.paid_at && (
                  <small>Encaissé le {formatFrenchDate(accountingDayBucket(selectedPayment.paid_at))}</small>
                )}
              </div>
            ) : (
              <div className="payment-amount">
                <span>Montant à encaisser ce mois-ci</span>
                <span className="payment-amount-field payment-amount-field--block">
                  <button
                    type="button"
                    title="Demi-mois : la moitié du prix mensuel"
                    onClick={() => setAmountInput(String(Math.round(selected.row.monthlyPrice / 2)))}
                  >
                    ½
                  </button>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    inputMode="decimal"
                    aria-label="Montant à encaisser ce mois-ci"
                    value={amountInput}
                    onChange={(event) => setAmountInput(event.target.value)}
                  />
                  <b>DH</b>
                </span>
                {enteredAmount(amountInput, selected.row.monthlyPrice) !== selected.row.monthlyPrice && (
                  <small>Prix mensuel habituel : {selected.row.monthlyPrice.toLocaleString('fr-FR')} DH</small>
                )}
              </div>
            )}
            <footer>
              <button type="button" onClick={() => setSelected(null)} disabled={saving}>Fermer</button>
              {selected.status === 'paid' ? (
                <button type="button" className="fee-danger" onClick={undoPayment} disabled={saving}>
                  {saving ? 'Annulation...' : 'Annuler le paiement'}
                </button>
              ) : (
                <button type="button" className="fee-validate" onClick={validatePayment} disabled={saving}>
                  {saving ? 'Validation...' : 'Valider le paiement'}
                </button>
              )}
            </footer>
          </section>
        </div>
      )}

      {feeModal && (
        <RegistrationFeeModal
          name={feeModal.row.studentName}
          code={feeModal.row.code}
          schoolYear={schoolYearKeyLabel}
          studentId={feeModal.row.studentId}
          userId={user?.id || null}
          fee={registrationFeeOf(feeModal.row)}
          defaultAmount={toNumber(appSettings?.registrationFee)}
          onUpdated={(fee) => {
            if (fee) setRegistrationFees((prev) => ({ ...prev, [feeModal.row.studentId]: fee }))
          }}
          note="Cet élève ne suit aucun cycle : ses frais d'inscription se règlent ici. Ils ne seront plus demandés cette année, même s'il rejoint un cycle plus tard."
          error={error}
          saving={saving}
          onClose={() => setFeeModal(null)}
          onSubmit={validateRegistrationFee}
        />
      )}
    </div>
  )
}
