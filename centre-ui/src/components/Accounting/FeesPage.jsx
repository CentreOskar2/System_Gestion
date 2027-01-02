import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import Header from '../shared/Header'
import { Banknote, CalendarPlus, Check, Pencil, Printer, TrendingUp, Users, Wallet } from 'lucide-react'
import { supabase } from '../../supabaseClient'
import { useAuth } from '../../context/AuthContext'
import { useBranch } from '../../context/BranchContext'
import { safeFilename } from '../../utils/exportToPdf'
import { downloadPdfDocument } from '../pdf/downloadPdf'
import { printReceipt } from '../pdf/printReceipt'
import FeeReceiptPdf, { FeeReceiptsPdf } from '../pdf/FeeReceiptPdf'
import StudentsFilters from '../Students/StudentsFilters'
import useStudentFilters from '../Students/useStudentFilters'
import { fetchStudentMemberships, syncSubscriptions, isPackageLevel, packagePrice, teacherForGroupSubject } from '../Students/enrollment/enrollmentApi'
import { initials } from '../Students/utils/studentHelpers'
import {
  accountingDayBucket,
  billingDueDate,
  formatFrenchDate,
  monthLabelOf,
  normalizeMonthKey,
  isEnrolledInMonth,
  parseLocalDate,
  receiptDateFromRegistration,
  schoolYearOptions,
  schoolYearLabel,
  currentMonthKey,
  schoolYearStartOfMonth,
} from './monthUtils'
import { fetchAppSettings } from '../../appSettings'
import { fetchRegistrationFees, fetchRegistrationFeeRevenue, recordRegistrationFeePayment } from './registrationFeesApi'
import { receivedIn, registrationCashOf, tuitionCashPayments, tuitionMonthSummary } from './revenueSummary'
import RegistrationFeeModal from './RegistrationFeeModal'
import RegistrationFeeBadge from './RegistrationFeeBadge'
import { blockSharesOf, forfaitMonthStatus, isSegmentedPayment as isSegmentedPaymentOf, localMonthKey, monthBalanceOf, monthCoverageOf } from './tuitionCoverage'
import {
  allocateAcrossMonths,
  applySubjectPaymentChanges,
  laterSubjectSlots,
  paymentRowsLabel,
  resyncAfterDeletion,
  syncMonthSummaries,
  writeSubjectPaymentChanges,
} from './subjectPaymentsApi'
import DailyHistoryPanel from './DailyHistoryPanel'
import RegistrationFeeReceiptPdf from '../pdf/RegistrationFeeReceiptPdf'
import {
  monthDate,
  priceFor,
  studentLineItems,
  fetchFeesData,
  invalidateFeesCache,
} from './feesApi'
import './FeesPage.css'
import './FeesEditModal.css'
import './Receipt.css'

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

function normalizeDateKey(value) {
  return accountingDayBucket(value)
}

// Début de facturation d'une matière ajoutée depuis la modale d'un mois : ce
// mois-là. Pour le mois en cours on prend l'instant présent, et non le 1er du
// mois, pour qu'un paiement en bloc déjà fait ce mois-ci (1er mois réglé à
// l'inscription, avance) ne soit pas compté comme couvrant la nouvelle matière.
function subjectStartForMonth(monthKey) {
  const now = new Date()
  if (monthKey === localMonthKey(now)) return now.toISOString()
  const [year, month] = monthKey.split('-').map(Number)
  return new Date(year, month - 1, 1).toISOString()
}

// Les rôles qui voient la caisse du centre entier. Les autres (secrétaires) ne
// voient que ce qu'ils ont eux-mêmes encaissé. Même liste que AuthContext.
const CENTER_WIDE_ROLES = ['super_admin', 'admin', 'director']

// amountOf(index) : ce qui reste à payer sur ce mois (moins que le dû mensuel
// si une avance a déjà été versée).
function AdvanceModal({ student, close, onValidate, months, amountOf }) {
  const [selectedMonths, setSelectedMonths] = useState([])

  const payableMonths = student.payments
    .map((status, index) => ({ month: months[index]?.label || '', index, status }))
    .filter((item) => item.status !== 'paid' && item.status !== 'inactive' && item.status !== 'disabled')

  const paidMonths = student.payments
    .map((status, index) => ({ month: months[index]?.label || '', index, status }))
    .filter((item) => item.status === 'paid')

  const toggleMonth = (index) => {
    setSelectedMonths((prev) =>
      prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index]
    )
  }

  const monthly = Number(student.monthly) || 0
  const totalAmount = selectedMonths.reduce((sum, index) => sum + amountOf(index), 0)
  const formatAmount = (value) => `${Number(value || 0).toLocaleString('fr-FR')} DH`

  const handleValidate = () => {
    onValidate(selectedMonths)
    close()
  }

  return (
    <div className="fee-overlay">
      <section className="payment-modal">
        <button className="modal-close" onClick={close}>×</button>
        <h2>Avance de paiement</h2>
        <div className="payment-person">
          <i>{initials(student.name)}</i>
          <span>
            <b>{student.name}</b>
            <small>{student.code}</small>
          </span>
        </div>
        <div className="payment-amount">
          <span>Montant dû/mois</span>
          <strong>{formatAmount(monthly)}</strong>
        </div>

        <div className="advance-months-selection">
          <h3>Mois à payer</h3>
          {payableMonths.length > 0 ? (
            <div className="advance-months-grid">
              {payableMonths.map(({ month, index }) => (
                <label
                  key={index}
                  className={`advance-month-checkbox ${selectedMonths.includes(index) ? 'selected' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={selectedMonths.includes(index)}
                    onChange={() => toggleMonth(index)}
                  />
                  <span>{month}</span>
                </label>
              ))}
            </div>
          ) : (
            <p className="advance-empty">Tous les mois de l'année académique sont déjà réglés.</p>
          )}

          <h3>Mois déjà payés</h3>
          <div className="advance-months-grid">
            {paidMonths.map(({ month, index }) => (
              <label key={index} className="advance-month-checkbox disabled">
                <input type="checkbox" disabled />
                <span>{month}</span>
              </label>
            ))}
          </div>
        </div>

        <div className="advance-total">
          <span>Total à payer</span>
          <strong>{formatAmount(totalAmount)}</strong>
        </div>

        <div className="advance-actions">
          <button className="advance-cancel" onClick={close}>Annuler</button>
          <button
            className="validate-button"
            onClick={handleValidate}
            disabled={selectedMonths.length === 0}
          >
            Valider l'avance
          </button>
        </div>
      </section>
    </div>
  )
}

function Receipt({ receipts, close, catalog }) {
  const [isExporting, setIsExporting] = useState(false)
  const [printError, setPrintError] = useState('')

  const allReceipts = useMemo(() => {
    const list = Array.isArray(receipts) ? receipts : [receipts]
    return list.map((r) => ({
      month: r.month,
      monthKey: r.monthKey || '',
      student: r.student,
      // Montants réellement encaissés quand ils sont connus (prix du mois
      // modifié à la validation, ex. demi-mois) ; sinon les prix de l'élève.
      lines: r.lines || studentLineItems(r.student, catalog),
      total: r.total ?? (r.student.du_mois || 0),
      // Avance : ce qui reste dû sur le mois après ce paiement.
      remaining: r.remaining || 0,
    }))
  }, [receipts, catalog])

  const dateLabelFor = (receipt) => formatFrenchDate(receiptDateFromRegistration(receipt.student.registrationDate, receipt.monthKey, receipt.student.paymentDay))

  const many = allReceipts.length > 1

  const handlePrint = async () => {
    setIsExporting(true)
    setPrintError('')
    try {
      await printReceipt(<FeeReceiptsPdf receipts={allReceipts} dateLabelFor={dateLabelFor} />)
    } catch (err) {
      console.error(err)
      setPrintError("L'impression n'a pas pu être lancée. Réessayez ou téléchargez le reçu.")
    } finally {
      setIsExporting(false)
    }
  }

  const handleDownload = async () => {
    setIsExporting(true)
    try {
      for (const receipt of allReceipts) {
        await downloadPdfDocument(
          <FeeReceiptPdf receipt={receipt} dateLabel={dateLabelFor(receipt)} />,
          `recu-paiement-${safeFilename(receipt.student.name)}-${safeFilename(receipt.month)}.pdf`
        )
      }
    } catch (err) {
      console.error(err)
    } finally {
      setIsExporting(false)
    }
  }

  return (
    <main className="fee-receipt">
      <div className="fee-receipt-actions">
        <button onClick={close}>← Retour</button>
        <div className="fee-receipt-buttons">
          <button disabled={isExporting} onClick={handleDownload}>
            {many ? 'Télécharger les PDF' : 'Télécharger le PDF'}
          </button>
          <button className="fee-print" disabled={isExporting} onClick={handlePrint}>
            {isExporting ? 'Préparation…' : <><Printer size={18} /> {many ? 'Imprimer tous les reçus' : 'Imprimer le reçu'}</>}
          </button>
        </div>
      </div>
      {printError && <p className="fee-receipt-error">{printError}</p>}

      <div className="fee-receipts">
        {allReceipts.map((receipt, index) => (
          <article key={index} className="fee-document">
            <header>
              <div className="fee-brand">
                <img src="/oskar-logo.png" alt="Logo Centre Oskar" />
                <div>
                  <strong>Centre Oskar</strong>
                  <span>Cours particuliers — Agadir</span>
                </div>
              </div>
              <div className="fee-ref">
                <span>REÇU DE PAIEMENT MENSUEL</span>
                <b>{receipt.student.code}</b>
                <small>Date : {formatFrenchDate(receiptDateFromRegistration(receipt.student.registrationDate, receipt.monthKey, receipt.student.paymentDay))}</small>
              </div>
            </header>

            <section className="fee-receipt-student">
              <div>{initials(receipt.student.name)}</div>
              <p>
                <strong>{receipt.student.name}</strong>
                <small>Niveau : {receipt.student.level}</small>
                <small>Mois réglé : {receipt.month}</small>
              </p>
            </section>

            <section className="fee-lines">
              <h2>Détail des matières</h2>
              <div className="fee-line fee-line-head">
                <span>Matière</span>
                <span>Prix</span>
              </div>
              {receipt.lines.map((line) => (
                <div className="fee-line" key={line.name}>
                  <span>{line.name}</span>
                  <span>{line.amount.toLocaleString('fr-FR')} DH</span>
                </div>
              ))}
              <div className="fee-total">
                <b>{receipt.remaining > 0 ? 'Avance payée' : 'Montant total payé'}</b>
                <strong>{receipt.total.toLocaleString('fr-FR')} DH</strong>
              </div>
              {receipt.remaining > 0 && (
                <div className="fee-line">
                  <span>Reste à payer sur ce mois</span>
                  <span>{receipt.remaining.toLocaleString('fr-FR')} DH</span>
                </div>
              )}
            </section>

            <div className="fee-confirmation">
              ✓ {receipt.remaining > 0 ? 'Avance reçue' : 'Paiement reçu'} en espèces — Le {formatFrenchDate(receiptDateFromRegistration(receipt.student.registrationDate, receipt.monthKey, receipt.student.paymentDay))}
            </div>

            <footer>
              <span>Signature parent/tuteur</span>
              <span>Signature administration</span>
            </footer>
          </article>
        ))}
      </div>
    </main>
  )
}

// amount = somme encaissée par ce reçu ; dueAmount, paidBefore et remaining
// situent ce versement dans les frais de l'année (paiement en plusieurs fois).
function RegistrationFeeReceipt({ student, amount, dueAmount = amount, paidBefore = 0, remaining = 0, schoolYear, paidAt, close }) {
  const [isExporting, setIsExporting] = useState(false)
  const [printError, setPrintError] = useState('')
  const dateLabel = formatFrenchDate(accountingDayBucket(paidAt || new Date()))
  const receiptPdf = (
    <RegistrationFeeReceiptPdf
      student={student}
      amount={amount}
      dueAmount={dueAmount}
      paidBefore={paidBefore}
      remaining={remaining}
      schoolYear={schoolYear}
      dateLabel={dateLabel}
    />
  )

  const printPdf = async () => {
    setIsExporting(true)
    setPrintError('')
    try {
      await printReceipt(receiptPdf)
    } catch (err) {
      console.error(err)
      setPrintError("L'impression n'a pas pu être lancée. Réessayez ou téléchargez le reçu.")
    } finally {
      setIsExporting(false)
    }
  }

  const downloadPdf = async () => {
    setIsExporting(true)
    try {
      await downloadPdfDocument(receiptPdf, `recu-inscription-${safeFilename(student.name)}-${safeFilename(schoolYear)}.pdf`)
    } catch (err) {
      console.error(err)
    } finally {
      setIsExporting(false)
    }
  }

  return (
    <main className="fee-receipt">
      <div className="fee-receipt-actions">
        <button onClick={close}>← Retour</button>
        <div className="fee-receipt-buttons">
          <button disabled={isExporting} onClick={downloadPdf}>Télécharger le PDF</button>
          <button className="fee-print" disabled={isExporting} onClick={printPdf}>
            {isExporting ? 'Préparation…' : <><Printer size={18} /> Imprimer le reçu</>}
          </button>
        </div>
      </div>
      {printError && <p className="fee-receipt-error">{printError}</p>}

      <div className="fee-receipts">
        <article className="fee-document">
          <header>
            <div className="fee-brand">
              <img src="/oskar-logo.png" alt="Logo Centre Oskar" />
              <div>
                <strong>Centre Oskar</strong>
                <span>Cours particuliers — Agadir</span>
              </div>
            </div>
            <div className="fee-ref">
              <span>REÇU DE FRAIS D'INSCRIPTION</span>
              <b>{student.code}</b>
              <small>Date : {dateLabel}</small>
            </div>
          </header>

          <section className="fee-receipt-student">
            {student.photoUrl
              ? <img className="fee-receipt-photo" src={student.photoUrl} alt="" />
              : <div>{initials(student.name)}</div>}
            <p>
              <strong>{student.name}</strong>
              <small>Niveau : {student.level || '—'}</small>
              <small>Année scolaire : {schoolYear}</small>
            </p>
          </section>

          <section className="fee-lines">
            <h2>Détail</h2>
            <div className="fee-line fee-line-head">
              <span>Désignation</span>
              <span>Montant</span>
            </div>
            <div className="fee-line">
              <span>Frais d'inscription — {schoolYear}</span>
              <span>{Number(dueAmount).toLocaleString('fr-FR')} DH</span>
            </div>
            {paidBefore > 0 && (
              <div className="fee-line">
                <span>Déjà payé avant</span>
                <span>-{Number(paidBefore).toLocaleString('fr-FR')} DH</span>
              </div>
            )}
            <div className="fee-total">
              <b>{remaining > 0 ? 'Avance payée' : 'Montant total payé'}</b>
              <strong>{Number(amount).toLocaleString('fr-FR')} DH</strong>
            </div>
          </section>

          <div className="fee-confirmation">
            {remaining > 0
              ? `✓ Avance reçue le ${dateLabel} — reste à payer : ${Number(remaining).toLocaleString('fr-FR')} DH`
              : `✓ Paiement reçu en espèces — Le ${dateLabel}`}
          </div>

          <footer>
            <span>Signature parent/tuteur</span>
            <span>Signature administration</span>
          </footer>
        </article>
      </div>
    </main>
  )
}

function AdvanceReceiptsModal({ receipts, close, onPrint }) {
  const student = receipts[0]?.student

  if (!student) return null

  return (
    <div className="fee-overlay">
      <section className="advance-receipts-modal" role="dialog" aria-modal="true" aria-labelledby="advance-receipts-title">
        <button className="modal-close" onClick={close} aria-label="Fermer">×</button>
        <h2 id="advance-receipts-title">Paiement d'avance</h2>
        <div className="payment-person">
          <i>{initials(student.name)}</i>
          <span><b>{student.name}</b><small>{student.code}</small></span>
          <strong className="advance-monthly-amount"><small>Dû / mois</small>{student.du_mois} DH</strong>
        </div>
        <div className="validated"><Check size={18} /> Avance validée — {receipts.length} reçu{receipts.length > 1 ? 's générés' : ' généré'}</div>
        <div className="advance-receipt-list">
          {receipts.map((item) => (
            <div className="advance-receipt-item" key={item.month}>
              <span>Reçu — {item.month} · {item.total ?? item.student.du_mois} DH</span>
              <button onClick={() => onPrint(item)}><Printer size={18} /> <b>Imprimer</b></button>
            </div>
          ))}
        </div>
        <footer className="advance-receipts-actions">
          <button className="advance-cancel" onClick={close}>Fermer</button>
          <button className="fee-print" onClick={() => onPrint(receipts)}><Printer size={18} /> &nbsp; Imprimer tous les reçus</button>
        </footer>
      </section>
    </div>
  )
}

export default function FeesPage() {
  const { user, role } = useAuth()
  const { selectedBranch } = useBranch()
  const isCenterWide = CENTER_WIDE_ROLES.includes(role)
  const [students, setStudents] = useState([])
  const [paymentsByStudent, setPaymentsByStudent] = useState({})
  const [paymentSubjectsByStudent, setPaymentSubjectsByStudent] = useState({})
  const [payments, setPayments] = useState([])
  const [cashPayments, setCashPayments] = useState([])
  const [catalog, setCatalog] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [memberships, setMemberships] = useState(null) // groupes et formations des élèves, pour les filtres
  const [schoolYearStart, setSchoolYearStart] = useState(() => String(schoolYearStartOfMonth(currentMonthKey())))
  const [activeView, setActiveView] = useState('calendar')
  const [selected, setSelected] = useState(null)
  const [editing, setEditing] = useState(null)
  const [receipt, setReceipt] = useState(null)
  const [advance, setAdvance] = useState(null)
  const [advanceReceipts, setAdvanceReceipts] = useState(null)
  const [saving, setSaving] = useState(false)
  const [nowTick, setNowTick] = useState(() => Date.now())
  const [appSettings, setAppSettings] = useState(null)
  const [registrationFees, setRegistrationFees] = useState({})
  const [registrationCash, setRegistrationCash] = useState([])
  const [feeModal, setFeeModal] = useState(null)
  const [feeReceipt, setFeeReceipt] = useState(null)
  // Mois consulté pour les cartes de synthèse (Élèves encaissés / Dû mensuel) :
  // permet de vérifier un mois passé ou une avance sur un mois à venir, sans
  // changer d'année scolaire. "Total encaissé aujourd'hui" reste un compteur
  // du jour, indépendant de ce filtre.
  const [statsMonthIndex, setStatsMonthIndex] = useState(() => {
    const key = currentMonthKey()
    const index = buildSchoolMonths(schoolYearStartOfMonth(key)).findIndex((m) => m.key === key)
    return index >= 0 ? index : 0
  })
  const [paidSelection, setPaidSelection] = useState([])
  // Montant de CE mois, saisi dans la modale de paiement : par matière pour un
  // paiement segmenté, `blockAmount` pour un forfait. Pré-rempli avec le prix
  // habituel, il peut être baissé (élève inscrit en milieu de mois...).
  const [paidAmounts, setPaidAmounts] = useState({})
  // Total payé par matière sur ce mois, saisi dans la même modale. Moins que le
  // prix du mois : une avance (matière en orange) ; plus : le surplus va en
  // avance sur les mois suivants.
  const [paidTotals, setPaidTotals] = useState({})
  const [blockAmount, setBlockAmount] = useState('')
  // Forfait payé en dessous de son montant : « advance » (avance, le reste est
  // dû et le mois reste orange) ou « reduced » (prix réduit pour ce mois :
  // demi-mois, remise — le mois est réglé).
  const [blockMode, setBlockMode] = useState('advance')
  // Montant augmenté sur une matière déjà payée : « new » (versement reçu
  // aujourd'hui, par défaut) ou « correction » (le dernier versement, à sa date).
  const [increaseModes, setIncreaseModes] = useState({})

  const schoolYearKeyLabel = schoolYearLabel(schoolYearStart)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await fetchFeesData(selectedBranch)
      setStudents(data.students)
      setPaymentsByStudent(data.paymentsByStudent)
      setPaymentSubjectsByStudent(data.paymentSubjectsByStudent || {})
      setPayments(data.payments || [])
      setCashPayments(data.cashPayments || [])
      setCatalog(data.catalog)
      return data
    } catch (err) {
      console.error(err)
      setError(err.message)
      return null
    } finally {
      setLoading(false)
    }
  }, [selectedBranch])

  useEffect(() => {
    let active = true
    fetchFeesData(selectedBranch)
      .then((data) => {
        if (!active) return
        setStudents(data.students)
        setPaymentsByStudent(data.paymentsByStudent)
        setPaymentSubjectsByStudent(data.paymentSubjectsByStudent || {})
        setPayments(data.payments || [])
        setCashPayments(data.cashPayments || [])
        setCatalog(data.catalog)
      })
      .catch((err) => {
        if (active) {
          console.error(err)
          setError(err.message)
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [selectedBranch])

  // Relu après chaque modification d'un élève, qui a pu changer de groupe. En
  // cas d'échec, seuls les filtres par groupe et par formation sont incomplets.
  const isEditing = Boolean(editing)
  useEffect(() => {
    if (isEditing) return undefined
    let active = true
    fetchStudentMemberships()
      .then((rows) => {
        if (active) setMemberships(rows)
      })
      .catch((err) => console.error(err))
    return () => {
      active = false
    }
  }, [isEditing])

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
      .then((rows) => {
        if (active) setRegistrationFees(rows)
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
      .then((rows) => {
        if (active) setRegistrationCash(rows)
      })
      .catch((err) => {
        console.error(err)
        if (active) setError(err.message)
      })
    return () => {
      active = false
    }
  }, [registrationFees])

  const feesData = useMemo(
    () => ({ students, paymentsByStudent, paymentSubjectsByStudent, cashPayments, catalog }),
    [students, paymentsByStudent, paymentSubjectsByStudent, cashPayments, catalog]
  )
  // Caisse de cette page : les mensualités réellement reçues (voir fetchFeesData,
  // cashPayments : une somme reste comptée le jour où elle a été reçue, quoi
  // qu'on modifie ensuite sur l'élève) et les frais d'inscription des élèves qui
  // ont un niveau scolaire. Ceux des élèves « formation seule » sont sur la page
  // Frais de formation : les deux pages additionnées font le total du centre.
  const tuitionPayments = useMemo(() => tuitionCashPayments(feesData), [feesData])
  const registrationPayments = useMemo(
    () => registrationCashOf(registrationCash, selectedBranch).tuition,
    [registrationCash, selectedBranch]
  )
  const allPayments = useMemo(() => [...tuitionPayments, ...registrationPayments], [tuitionPayments, registrationPayments])

  // Portée des encaissements : un rôle « centre » voit toute la caisse, les autres
  // ne voient que ce qu'ils ont eux-mêmes validé. C'est un filtre d'affichage :
  // les lignes restent lisibles côté base, comme partout ailleurs dans l'app.
  const scopedPayments = useMemo(
    () => (isCenterWide ? allPayments : allPayments.filter((payment) => payment.paid_by === user?.id)),
    [allPayments, isCenterWide, user?.id]
  )

  // Un inscrit « formation seule » n'a pas de niveau scolaire : il n'a donc rien
  // à faire dans le calendrier de scolarité. Sa facturation vit entièrement sur
  // la page Frais de formation.
  const schoolStudents = useMemo(
    () =>
      students
        .filter((s) => s.level_id)
        .map((s) => ({
          ...s,
          groupIds: [
            ...new Set([
              ...(memberships?.groupIdsByStudent[s.id] || []),
              ...s.chosen.map((name) => s.subjectDetails[name]?.group_id).filter(Boolean),
            ]),
          ],
          formations: memberships?.formationsByStudent[s.id] || [],
        })),
    [students, memberships]
  )
  const { shownStudents: shown, filterProps } = useStudentFilters({ items: schoolStudents, catalog, formationsTab: false })

  // Jour comptable courant (rollover à 3h), à minuit : borne les mois déjà exigibles.
  const today = useMemo(() => parseLocalDate(accountingDayBucket(new Date(nowTick))), [nowTick])

  const schoolMonths = useMemo(() => buildSchoolMonths(schoolYearStart), [schoolYearStart])

  // Changer d'année scolaire ramène le mois consulté sur le mois courant s'il
  // y figure (l'utilisateur reste ensuite libre d'en choisir un autre).
  const changeSchoolYear = (value) => {
    setSchoolYearStart(value)
    const key = currentMonthKey()
    const index = buildSchoolMonths(value).findIndex((m) => m.key === key)
    setStatsMonthIndex(index >= 0 ? index : 0)
  }

  const statsMonthKey = schoolMonths[statsMonthIndex]?.key || currentMonthKey()
  const currentDayKey = normalizeDateKey(new Date(nowTick))
  const currentDayPayments = useMemo(
    () => scopedPayments.filter((payment) => normalizeDateKey(payment.paid_at || payment.month) === currentDayKey),
    [scopedPayments, currentDayKey]
  )
  // Chiffres du mois consulté : calcul partagé avec le Tableau de bord.
  const monthCash = useMemo(
    () => ({ tuition: receivedIn(tuitionPayments, statsMonthKey), registration: receivedIn(registrationPayments, statsMonthKey) }),
    [tuitionPayments, registrationPayments, statsMonthKey]
  )
  const monthSummary = useMemo(() => tuitionMonthSummary(feesData, statsMonthKey), [feesData, statsMonthKey])
  // Une secrétaire voit les élèves dont elle a elle-même complété le mois.
  const mySettledCount = useMemo(
    () =>
      new Set(
        payments
          .filter((p) => p.paid_by === user?.id && normalizeMonthKey(p.month) === statsMonthKey && monthSummary.settled.has(p.student_id))
          .map((p) => p.student_id)
      ).size,
    [payments, user?.id, statsMonthKey, monthSummary]
  )
  const dayTotal = useMemo(() => currentDayPayments.reduce((sum, payment) => sum + toNumber(payment.amount), 0), [currentDayPayments])
  const statsMonthLabel = schoolMonths[statsMonthIndex]?.label

  // Un élève au forfait ou sans matière propre (ex. classes de Coran facturées
  // en bloc) garde l'affichage à un seul rond, comme avant. Les autres sont
  // "segmentés" : un repère par matière choisie.
  const isSegmentedPayment = (student) => isSegmentedPaymentOf(catalog, student)

  // Situation d'un mois, matière par matière :
  //   - due     : matières à régler ce mois-ci. Une matière ajoutée en cours
  //               d'année (startedAt) n'est due qu'à partir de son mois d'ajout ;
  //   - rawPaid : matières qui ont une vraie ligne dans student_payment_subjects ;
  //   - blockCovered : matières couvertes par un paiement en bloc ;
  //   - paid    : matières à considérer comme réglées.
  // La ligne student_payments d'un mois réglé matière par matière n'est qu'un
  // résumé « mois complet » : elle ne dit pas quelles matières elle couvrait,
  // et compter toutes les matières actuelles comme payées ferait passer une
  // matière ajoutée après coup pour réglée. Seul un paiement en bloc (avance,
  // 1er mois à l'inscription, paiement ancien — voir isBlockPayment) couvre
  // des matières sans ligne : celles déjà suivies au moment du paiement.
  // asOfDay (jour comptable) : la situation telle qu'elle était à la fin de ce
  // jour, sans les encaissements reçus après (détail de l'historique).
  // La règle elle-même est partagée avec les retards : voir tuitionCoverage.js.
  const monthCoverage = (student, index, asOfDay = null) =>
    monthCoverageOf({
      student,
      monthKey: monthDate(index, Number(schoolYearStart)),
      payments: paymentsByStudent[student.id] || [],
      subjectRows: paymentSubjectsByStudent[student.id] || [],
      asOfDay,
    })

  // Mois réglé en bloc : ce que chaque matière a réellement reçu (voir
  // blockSharesOf). La fenêtre de paiement et le reçu montrent l'argent reçu,
  // pas le prix actuel de la matière, qui a pu changer depuis.
  const monthBlockShares = (student, index, coverage = monthCoverage(student, index)) =>
    blockSharesOf({ student, catalog, coverage })

  // Mois au forfait : réglé, partiel (avance versée) ou dû — voir
  // forfaitMonthStatus. Les versements sont des lignes sans matière.
  const monthForfait = (student, index, asOfDay = null) =>
    forfaitMonthStatus(monthCoverage(student, index, asOfDay), student.du_mois)

  // Tous les mois restent modifiables, par tous les rôles (secrétaires
  // comprises), même une fois terminés. Une correction qui touche la caisse
  // d'un jour passé demande toujours une confirmation.

  const stateOf = (student, index) => {
    const key = monthDate(index, Number(schoolYearStart))
    if (!isEnrolledInMonth(student, key)) return 'disabled'
    if (isSegmentedPayment(student)) {
      // Payé seulement si TOUTES les matières dues ce mois-ci le sont.
      const { payment, paid, due } = monthCoverage(student, index)
      if (due.length > 0 ? due.every((name) => paid.includes(name)) : Boolean(payment)) return 'paid'
    } else if (monthForfait(student, index).settled) {
      // Forfait : réglé quand ce qui a été versé atteint le forfait du mois
      // (une avance laisse le mois partiel, voir forfaitMonthStatus).
      return 'paid'
    }
    if (!student.active) return 'inactive'
    // Un mois n'est exigible qu'à partir du jour de paiement de l'élève
    // (jour 26 → échéance le 26 de chaque mois), et non dès le 1er du mois.
    const dueDate = billingDueDate(student.registrationDate, key, student.paymentDay)
    if (dueDate && today < dueDate) return 'pending'
    return 'unpaid'
  }

  const paymentsOf = (student) => schoolMonths.map((_, index) => stateOf(student, index))

  const studentsById = useMemo(() => Object.fromEntries(students.map((s) => [s.id, s])), [students])

  // Reste à régler sur un mois, à la fin d'un jour donné : les matières dues
  // pas encore payées à leur prix habituel, et le reste des avances. Même règle
  // que le calendrier et les retards (tuitionCoverage.js).
  const monthRemainingAsOf = (student, monthKey, dayKey) => {
    if (!schoolMonths.some((m) => m.key === monthKey)) return null
    return monthBalanceOf({
      student,
      catalog,
      monthKey,
      payments: paymentsByStudent[student.id] || [],
      subjectRows: paymentSubjectsByStudent[student.id] || [],
      asOfDay: dayKey,
    }).remaining
  }

  const subjectNameOf = (student, subjectId) =>
    Object.keys(student.subjectDetails || {}).find((name) => student.subjectDetails[name]?.subject_id === subjectId) ||
    Object.entries(catalog?.subjectsByName || {}).find(([, subject]) => subject?.id === subjectId)?.[0] ||
    'Matière retirée'

  // Détail d'une ligne de l'historique journalier : par élève, ce qui a été
  // encaissé ce jour-là et ce qui restait à régler sur les mois concernés.
  const describeDayPayments = (dayPayments, dayKey) => {
    const byStudent = new Map()
    for (const payment of dayPayments) {
      if (!byStudent.has(payment.student_id)) byStudent.set(payment.student_id, [])
      byStudent.get(payment.student_id).push(payment)
    }
    return [...byStudent.entries()]
      .map(([studentId, list]) => {
        const student = studentsById[studentId]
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
          const month = monthLabelOf(monthKey)
          if (payment.subject_id) {
            lines.push({ label: student ? subjectNameOf(student, payment.subject_id) : 'Matière', month, amount })
          } else if (student && isSegmentedPayment(student)) {
            // Paiement en bloc : les matières qu'il couvrait.
            const index = schoolMonths.findIndex((m) => m.key === monthKey)
            const covered = index >= 0 ? monthCoverage(student, index, dayKey).blockCovered : []
            lines.push({ label: covered.length ? covered.join(', ') : 'Mois complet', month, amount })
          } else {
            lines.push({ label: student ? studentLineItems(student, catalog)[0]?.name || 'Forfait' : 'Forfait', month, amount })
          }
        }
        const remainders = student ? [...months].map((key) => monthRemainingAsOf(student, key, dayKey)) : []
        return {
          id: studentId,
          name: student?.name || 'Élève supprimé',
          code: student?.code || '',
          registrationDate: student?.registrationDate || '',
          lines,
          total: lines.reduce((sum, line) => sum + line.amount, 0),
          remaining: remainders.length && remainders.every((value) => value != null)
            ? remainders.reduce((sum, value) => sum + value, 0)
            : null,
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  }


  const registrationFeeOf = (student) => registrationFees[student.id] || null

  // dueAmount : montant des frais (ajustable) ; paidAmount : tout le reste ou
  // une avance saisie par la secrétaire.
  const validateRegistrationFee = async ({ dueAmount, paidAmount }) => {
    if (!feeModal || saving) return
    setSaving(true)
    setError('')
    try {
      const student = feeModal.student
      const paidBefore = registrationFeeOf(student)?.paidTotal || 0
      const { fee, paidNow, paidAt } = await recordRegistrationFeePayment({
        studentId: student.id,
        schoolYear: schoolYearKeyLabel,
        dueAmount,
        paidAmount,
        userId: user?.id || null,
      })
      setRegistrationFees((prev) => ({ ...prev, [student.id]: fee }))
      invalidateFeesCache()
      setFeeModal(null)
      setFeeReceipt({ student, amount: paidNow, dueAmount: fee.amount, paidBefore, remaining: fee.remaining, paidAt })
    } catch (err) {
      console.error(err)
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const monthPaymentOf = (student, index) => {
    const key = monthDate(index, Number(schoolYearStart))
    return (paymentsByStudent[student.id] || []).find((p) => normalizeMonthKey(p.month) === key) || null
  }

  // Prix de cette matière ce mois-ci : celui enregistré avec ses versements
  // (demi-mois, remise), sinon son prix habituel.
  const monthSubjectAmount = (student, index, name) =>
    monthCoverage(student, index).bySubject[name]?.dueAmount ?? priceFor(catalog, student, name)

  const monthBlockAmount = (student, index) => {
    const payment = monthPaymentOf(student, index)
    return payment ? toNumber(payment.amount) : student.du_mois || 0
  }

  // Valeur saisie dans la modale ; une case vide ou invalide retombe sur le prix habituel.
  const enteredAmount = (value, fallback) => {
    const amount = Number(String(value ?? '').replace(',', '.'))
    return String(value ?? '').trim() !== '' && Number.isFinite(amount) && amount >= 0 ? amount : fallback
  }
  const selectedSubjectAmount = (name) =>
    enteredAmount(paidAmounts[name], priceFor(catalog, selected.student, name))
  // Total payé pour la matière ce mois-ci, tel que saisi (vide = le prix du mois).
  const selectedSubjectPaid = (name) => enteredAmount(paidTotals[name], selectedSubjectAmount(name))
  // Matière pas encore payée : « Payé » suit le prix (payer le mois entier par
  // défaut). Matière déjà encaissée : « Payé » reste la somme réellement reçue,
  // seul le prix change — remonter le prix d'un mois sous-payé (375 DH reçus
  // sur 400) fait apparaître le reste dû au lieu d'encaisser une somme fictive.
  const setSubjectDue = (name, value) => {
    const alreadyPaid = selectedAlreadyPaid(name)
    if (alreadyPaid === 0 && selectedSubjectPaid(name) === selectedSubjectAmount(name)) {
      setPaidTotals((prev) => ({ ...prev, [name]: value }))
    }
    setPaidAmounts((prev) => ({ ...prev, [name]: value }))
  }
  // Saisir ce qui est payé coche la matière.
  const setSubjectPaid = (name, value) => {
    setPaidTotals((prev) => ({ ...prev, [name]: value }))
    setPaidSelection((prev) => (prev.includes(name) ? prev : [...prev, name]))
  }
  // Matières proposées dans la modale de validation : celles dues ce mois-là.
  const selectedCoverage = selected ? monthCoverage(selected.student, selected.index) : null
  // Ce qui est déjà enregistré pour ce mois (pas la saisie en cours) : réglé ou reste dû.
  const selectedSaved = selected && catalog
    ? monthBalanceOf({
        student: selected.student,
        catalog,
        monthKey: monthDate(selected.index, Number(schoolYearStart)),
        payments: paymentsByStudent[selected.student.id] || [],
        subjectRows: paymentSubjectsByStudent[selected.student.id] || [],
      })
    : null
  const selectedDue = selectedCoverage?.due || []
  // Part du paiement en bloc reçue par chaque matière qu'il couvre.
  const selectedBlockShares = selected ? monthBlockShares(selected.student, selected.index, selectedCoverage) : {}
  // Déjà encaissé pour une matière ce mois-ci : ses versements, ou sa part du bloc.
  const selectedAlreadyPaid = (name) =>
    selectedBlockShares[name] ?? selectedCoverage?.bySubject[name]?.paidAmount ?? 0
  // Forfait déjà réglé : corrigeable et annulable, quel que soit le mois.
  const selectedBlockPayment = selected ? monthPaymentOf(selected.student, selected.index) : null
  // Forfait du mois ouvert dans la modale, et ses versements s'il a été payé en
  // plusieurs fois (avance, puis le reste) : « 200 DH le 05/10 · 200 DH le 02/11 ».
  const selectedForfait = selected && !isSegmentedPayment(selected.student) ? monthForfait(selected.student, selected.index) : null
  const selectedForfaitInstallments = Boolean(selectedForfait?.rows.length) && !selectedCoverage?.block
  const selectedForfaitLabel = selectedForfaitInstallments
    ? [...selectedForfait.rows]
        .sort((a, b) => new Date(a.paid_at || 0) - new Date(b.paid_at || 0))
        .map((row) => `${toNumber(row.amount).toLocaleString('fr-FR')} DH le ${formatFrenchDate(normalizeDateKey(row.paid_at))}`)
        .join(' · ')
    : ''
  // Matière retirée à l'élève depuis ce mois-là : elle reste affichée ici.
  const selectedEndedSubject = (name) => Boolean(selected) && !selected.student.chosen.includes(name)

  // Versements déjà reçus pour une matière de la modale, du plus ancien au
  // plus récent : « 75 DH le 18/10 · 75 DH le 05/11 ».
  const selectedPaymentsLabel = (name) =>
    [...(selectedCoverage?.bySubject[name]?.rows || [])]
      .sort((a, b) => new Date(a.paid_at || 0) - new Date(b.paid_at || 0))
      .map((row) => `${toNumber(row.amount).toLocaleString('fr-FR')} DH le ${formatFrenchDate(normalizeDateKey(row.paid_at))}`)
      .join(' · ')

  // Reçu d'un mois déjà payé : les montants enregistrés, pas les prix du moment.
  const receiptFor = (student, index) => {
    const monthKey = monthDate(index, Number(schoolYearStart))
    const base = { student, month: schoolMonths[index]?.label || '', monthKey, catalog }
    // Mois réglé matière par matière, même en partie (avance) : chaque ligne
    // porte ce qui a été payé.
    if (isSegmentedPayment(student) && monthCoverage(student, index).rows.length > 0) {
      return subjectsReceiptFor(student, index)
    }
    // Forfait versé en plusieurs fois : ce qui a été reçu, et le reste dû.
    if (!isSegmentedPayment(student)) {
      const forfait = monthForfait(student, index)
      if (forfait.rows.length > 0 && !monthCoverage(student, index).block) {
        const [line] = studentLineItems(student, catalog)
        return {
          ...base,
          total: forfait.paidAmount,
          lines: [{ name: line?.name || 'Forfait', amount: forfait.paidAmount }],
          remaining: forfait.remaining,
        }
      }
    }
    const payment = monthPaymentOf(student, index)
    if (!payment) return base
    const total = toNumber(payment.amount)

    // Forfait : une seule ligne, au montant encaissé.
    if (!isSegmentedPayment(student)) {
      const [line] = studentLineItems(student, catalog)
      return { ...base, total, lines: [{ name: line?.name || 'Forfait', amount: total }] }
    }

    // Mois payé en bloc (avance, 1er mois à l'inscription) : pas de détail par
    // matière ; chaque matière que ce paiement couvrait porte sa part de la
    // somme encaissée.
    const coverage = monthCoverage(student, index)
    const shares = monthBlockShares(student, index, coverage)
    return {
      ...base,
      total,
      lines: coverage.paid.map((name) => ({ name, amount: shares[name] ?? priceFor(catalog, student, name) })),
    }
  }

  // Reçu d'un mois réglé matière par matière, entièrement ou en partie (avance) :
  // ce qui a été payé par matière, et ce qui reste dû sur le mois.
  const subjectsReceiptFor = (
    student,
    index,
    subjectRows = paymentSubjectsByStudent[student.id] || [],
    extraLines = [],
    payments = paymentsByStudent[student.id] || []
  ) => {
    const monthKey = monthDate(index, Number(schoolYearStart))
    const balance = monthBalanceOf({
      student,
      catalog,
      monthKey,
      payments,
      subjectRows,
    })
    const shares = blockSharesOf({ student, catalog, coverage: balance })
    const lines = [
      ...balance.due
        .map((name) => ({
          name,
          amount: shares[name] ?? balance.bySubject[name].paidAmount,
        }))
        .filter((line) => line.amount > 0 || balance.paid.includes(line.name)),
      ...extraLines,
    ]
    return {
      student,
      month: schoolMonths[index]?.label || '',
      monthKey,
      catalog,
      total: lines.reduce((sum, line) => sum + line.amount, 0),
      lines,
      remaining: balance.settled ? 0 : balance.remaining,
    }
  }

  // Valeurs de départ de la modale d'un mois, pour les matières de CE mois-là
  // (une matière retirée depuis y figure encore) :
  //   - selection : les matières qui ont déjà un versement (soldées ou avance) ;
  //   - amounts   : « Prix » — la part du bloc, le prix enregistré du mois, ou
  //                 le prix habituel ;
  //   - totals    : « Payé » — ce qui a été reçu, ou le prix si rien encore.
  const paymentFormValues = (student, index, payments, subjectRows, priceCatalog = catalog) => {
    const coverage = monthCoverageOf({ student, monthKey: monthDate(index, Number(schoolYearStart)), payments, subjectRows })
    const shares = blockSharesOf({ student, catalog: priceCatalog, coverage })
    const monthAmount = (name) => shares[name] ?? coverage.bySubject[name]?.dueAmount ?? priceFor(priceCatalog, student, name)
    return {
      selection: [...coverage.paid, ...coverage.partial],
      amounts: Object.fromEntries(coverage.subjects.map((name) => [name, String(monthAmount(name))])),
      totals: Object.fromEntries(
        coverage.subjects.map((name) => {
          const paidAmount = shares[name] ?? coverage.bySubject[name]?.paidAmount ?? 0
          return [name, String(paidAmount > 0 ? paidAmount : monthAmount(name))]
        })
      ),
    }
  }

  // Ouvre la modale sur un mois, d'après ces versements.
  const showPaymentForm = (student, index, payments, subjectRows) => {
    const values = paymentFormValues(student, index, payments, subjectRows)
    setSelected({ student, index })
    setPaidSelection(values.selection)
    setPaidAmounts(values.amounts)
    setPaidTotals(values.totals)
    setIncreaseModes({})
  }

  const openPayment = (student, index) => {
    const status = stateOf(student, index)
    if (status === 'inactive' || status === 'disabled') return
    showPaymentForm(student, index, paymentsByStudent[student.id] || [], paymentSubjectsByStudent[student.id] || [])
    // Forfait avec une avance : on propose d'encaisser le reste.
    const forfait = isSegmentedPayment(student) ? null : monthForfait(student, index)
    setBlockAmount(String(forfait?.partial ? forfait.remaining : monthBlockAmount(student, index)))
    setBlockMode('advance')
  }

  // Demi-mois au forfait : la moitié du forfait, comptée comme prix du mois.
  const setHalfForfait = () => {
    setBlockAmount(String(Math.round((selected?.student.du_mois || 0) / 2)))
    setBlockMode('reduced')
  }

  // Dernier versement d'une matière dans la modale (celui qu'une correction
  // modifie). Matière payée en bloc : le paiement en bloc lui-même.
  const latestPaymentOf = (name) =>
    [...(selectedCoverage?.bySubject[name]?.rows || [])].sort((a, b) => new Date(b.paid_at || 0) - new Date(a.paid_at || 0))[0] ||
    (selectedCoverage?.blockCovered.includes(name) ? selectedCoverage.block : null)
  const setIncreaseMode = (name, mode) => setIncreaseModes((prev) => ({ ...prev, [name]: mode }))

  // « Reçu » : la somme que l'élève donne aujourd'hui, ajoutée à ce qui est
  // déjà encaissé sur le mois. Ex. 75 DH reportés de septembre sur octobre,
  // l'élève donne 150 DH : « Reçu » 150 → « Payé » 225, soit 75 DH qui
  // soldent octobre et 75 DH d'avance sur novembre. Taper 150 dans « Payé »
  // (le total du mois) ne laissait que 75 DH de plus : le reste était perdu.
  const setSubjectReceived = (name, value) => {
    const text = String(value ?? '').trim()
    const received = Number(text.replace(',', '.'))
    const extra = text !== '' && Number.isFinite(received) && received > 0 ? received : 0
    setSubjectPaid(name, String(selectedAlreadyPaid(name) + extra))
    setIncreaseMode(name, 'new')
  }

  // Mois qui recevront le surplus d'une matière : « Novembre 2026 », ou
  // « Novembre 2026 et Décembre 2026 » si l'avance couvre plusieurs mois.
  const selectedAdvanceMonthsLabel = (name, surplus) => {
    if (!selected || !(surplus > 0)) return ''
    const { student, index } = selected
    const { parts } = allocateAcrossMonths(
      surplus,
      laterSubjectSlots({
        student,
        catalog,
        name,
        afterMonthKey: monthDate(index, Number(schoolYearStart)),
        payments: paymentsByStudent[student.id] || [],
        subjectRows: paymentSubjectsByStudent[student.id] || [],
      })
    )
    const labels = parts.map((part) => `${monthLabelOf(part.monthKey)} (${part.amount.toLocaleString('fr-FR')} DH)`)
    return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} et ${labels[labels.length - 1]}` : labels[0] || ''
  }

  // Un paiement en bloc ne dit pas ce que chaque matière a reçu. Pour en
  // modifier une, on le détaille : chaque matière couverte reçoit une ligne de
  // sa part du bloc (blockSharesOf), à la date et au nom du paiement d'origine
  // — la caisse ne change pas. Ces lignes ne sont pas encore enregistrées :
  // elles portent un id provisoire (`block:<matière>`), et la validation les
  // insère avec les modifications saisies (voir resolveBlockDetail).
  const blockDetailRows = (student, index, coverage) => {
    const month = monthDate(index, Number(schoolYearStart))
    const shares = monthBlockShares(student, index, coverage)
    return coverage.blockCovered
      .map((name) => {
        const subjectId = student.subjectDetails?.[name]?.subject_id
        if (!subjectId) return null
        const share = shares[name] ?? 0
        return {
          id: `block:${name}`,
          student_id: student.id,
          subject_id: subjectId,
          month,
          amount: share,
          // Le prix du mois affiché dans la modale pour une matière en bloc.
          due_amount: share,
          paid_at: coverage.block.paid_at,
          paid_by: coverage.block.paid_by || null,
        }
      })
      .filter(Boolean)
  }

  // Changements calculés sur des lignes de détail provisoires : celles-ci
  // deviennent des insertions (avec leurs modifications), ou disparaissent si
  // la matière a été décochée. Les autres changements restent tels quels.
  const resolveBlockDetail = (detailRows, changes) => {
    const provisional = new Set(detailRows.map((row) => row.id))
    const updatesById = new Map(changes.updates.map((update) => [update.id, update.changes]))
    const detailInserts = detailRows
      .filter((row) => !changes.deletes.includes(row.id))
      .map(({ id, ...row }) => ({ ...row, ...(updatesById.get(id) || {}) }))
    return {
      inserts: [...detailInserts, ...changes.inserts],
      updates: changes.updates.filter((update) => !provisional.has(update.id)),
      deletes: changes.deletes.filter((id) => !provisional.has(id)),
    }
  }

  const handleValidate = async () => {
    if (!selected || saving) return
    setSaving(true)
    setError('')
    try {
      const { student, index } = selected
      const month = monthDate(index, Number(schoolYearStart))

      if (!isSegmentedPayment(student)) {
        const forfait = monthForfait(student, index)
        const monthly = student.du_mois || 0
        const [line] = studentLineItems(student, catalog)
        const lineName = line?.name || 'Forfait'
        // Avance au forfait : chaque somme reçue est une ligne sans matière,
        // comptée dans la caisse du jour où elle a été reçue. Le mois est
        // réglé (résumé student_payments) quand les versements atteignent le
        // forfait, il reste orange sinon.
        const recordForfaitPayment = async (amount, dueAmount, paidBefore) => {
          const paidAt = new Date().toISOString()
          const { error: rowError } = await supabase.from('student_payment_subjects').insert({
            student_id: student.id,
            subject_id: null,
            month,
            amount,
            due_amount: dueAmount,
            paid_at: paidAt,
            paid_by: user?.id || null,
          })
          if (rowError) {
            throw new Error(
              /subject_id/.test(rowError.message)
                ? "Avance au forfait impossible : la migration 048 (versements au forfait) n'est pas encore appliquée sur la base."
                : rowError.message
            )
          }
          const total = paidBefore + amount
          if (total >= dueAmount) {
            const { error: summaryError } = await supabase.from('student_payments').upsert(
              { student_id: student.id, month, amount: total, status: 'paid', paid_at: paidAt, paid_by: user?.id || null },
              { onConflict: 'student_id,month' }
            )
            if (summaryError) throw summaryError
          }
          invalidateFeesCache()
          await load()
          setReceipt({
            student,
            month: schoolMonths[index]?.label || '',
            monthKey: month,
            catalog,
            total: amount,
            lines: [{ name: paidBefore > 0 ? `${lineName} — reste du mois` : lineName, amount }],
            remaining: Math.max(0, dueAmount - total),
          })
          setSelected(null)
        }

        if (forfait.partial) {
          // Une avance est déjà versée : on encaisse tout ou partie du reste.
          const amount = enteredAmount(blockAmount, forfait.remaining)
          if (!(amount > 0)) throw new Error('Saisissez la somme reçue.')
          if (amount > forfait.remaining) {
            throw new Error(`Il ne reste que ${forfait.remaining.toLocaleString('fr-FR')} DH à payer sur ce mois.`)
          }
          await recordForfaitPayment(amount, forfait.dueAmount, forfait.paidAmount)
          return
        }

        const amount = enteredAmount(blockAmount, monthly)
        if (amount < monthly && blockMode === 'advance') {
          if (!(amount > 0)) throw new Error('Saisissez la somme reçue.')
          await recordForfaitPayment(amount, monthly, 0)
          return
        }

        // Forfait réglé en une fois, au montant saisi (le forfait habituel par
        // défaut, ou un prix réduit pour ce mois : demi-mois, remise).
        const { error: err } = await supabase
          .from('student_payments')
          .upsert(
            {
              student_id: student.id,
              month,
              amount,
              status: 'paid',
              paid_at: new Date().toISOString(),
              paid_by: user?.id || null,
            },
            { onConflict: 'student_id,month' }
          )
        if (err) throw err
        invalidateFeesCache()
        // Recharge : la caisse du jour doit inclure ce paiement tout de suite.
        await load()
        setReceipt({
          student,
          month: schoolMonths[index]?.label || '',
          monthKey: month,
          catalog,
          total: amount,
          lines: [{ name: lineName, amount }],
        })
        setSelected(null)
        return
      }

      // Paiement par matière : chaque somme reçue est une ligne de
      // student_payment_subjects, comptée dans la caisse du jour où elle a été
      // reçue. On compare le total payé saisi à ce qui est déjà encaissé :
      //   - plus : un nouveau versement, ce mois-ci jusqu'à son prix, le
      //     surplus en avance sur les mois suivants ;
      //   - moins : correction, en retirant les versements les plus récents ;
      //   - décochée : tous ses versements du mois sont annulés.
      const studentPayments = paymentsByStudent[student.id] || []
      const savedRows = paymentSubjectsByStudent[student.id] || []
      let coverage = monthCoverage(student, index)
      let subjectRows = savedRows
      let detailRows = []
      // Mois payé en bloc dont une matière a été modifiée (décochée, prix ou
      // payé changé) : le bloc est détaillé par matière, puis la modification
      // s'applique à ces lignes comme à n'importe quel versement. Sans
      // modification, le bloc reste tel quel.
      const shares = monthBlockShares(student, index, coverage)
      const blockEdited = coverage.blockCovered.some(
        (name) =>
          !paidSelection.includes(name) ||
          selectedSubjectAmount(name) !== shares[name] ||
          selectedSubjectPaid(name) !== shares[name]
      )
      if (blockEdited) {
        detailRows = blockDetailRows(student, index, coverage)
        subjectRows = [...savedRows, ...detailRows]
        coverage = monthCoverageOf({ student, monthKey: month, payments: studentPayments, subjectRows })
      }
      const { blockCovered, due } = coverage
      // Seules les matières de ce mois-là comptent : une matière cochée puis
      // disparue entre-temps (retirée à l'élève) n'est pas enregistrée.
      const selection = paidSelection.filter((name) => due.includes(name))
      const nowIso = new Date().toISOString()
      const userId = user?.id || null
      const changes = { inserts: [], updates: [], deletes: [] }
      const touchedMonths = new Set([month])
      const advanceLines = []
      const pastDays = []

      for (const name of due) {
        // Couverte par un paiement en bloc resté tel quel : déjà comptée, en
        // entier, le jour où le bloc a été reçu.
        if (blockCovered.includes(name)) continue
        const subjectId = student.subjectDetails?.[name]?.subject_id
        if (!subjectId) continue
        const status = coverage.bySubject[name]
        const dueAmount = selectedSubjectAmount(name)
        const checked = selection.includes(name)
        const target = checked ? selectedSubjectPaid(name) : 0
        const already = status.paidAmount
        // Montant augmenté sur une matière déjà payée : un nouveau versement
        // reçu aujourd'hui, ou la correction du dernier versement, qui garde sa
        // date et son auteur — l'historique de la caisse ne bouge pas.
        const latestRow = [...status.rows].sort((a, b) => new Date(b.paid_at || 0) - new Date(a.paid_at || 0))[0]
        const correction = target > already && already > 0 && Boolean(latestRow) && increaseModes[name] === 'correction'
        const newRow = (monthKey, amount, dueOfMonth) => ({
          student_id: student.id,
          subject_id: subjectId,
          month: monthKey,
          amount,
          due_amount: dueOfMonth,
          paid_at: correction ? latestRow.paid_at : nowIso,
          paid_by: correction ? latestRow.paid_by ?? userId : userId,
        })

        if (target > already) {
          const extra = target - already
          const forThisMonth = Math.min(extra, Math.max(0, dueAmount - already))
          if (correction) {
            if (forThisMonth > 0) {
              changes.updates.push({ id: latestRow.id, changes: { amount: toNumber(latestRow.amount) + forThisMonth } })
            }
            const day = normalizeDateKey(latestRow.paid_at)
            if (day && day !== currentDayKey) pastDays.push(day)
          } else if (forThisMonth > 0) {
            changes.inserts.push(newRow(month, forThisMonth, dueAmount))
          }
          const surplus = extra - forThisMonth
          if (surplus > 0) {
            const { parts, rest } = allocateAcrossMonths(
              surplus,
              laterSubjectSlots({ student, catalog, name, afterMonthKey: month, payments: studentPayments, subjectRows })
            )
            if (rest > 0) throw new Error(`Le montant payé pour ${name} dépasse ce qui reste à payer jusqu'en août.`)
            for (const part of parts) {
              changes.inserts.push(newRow(part.monthKey, part.amount, part.dueAmount))
              touchedMonths.add(part.monthKey)
              advanceLines.push({ name: `${name} — avance ${monthLabelOf(part.monthKey)}`, amount: part.amount })
            }
          }
        } else if (checked && target === 0 && already === 0 && dueAmount === 0) {
          // Matière offerte ce mois-ci : réglée sans encaissement.
          changes.inserts.push(newRow(month, 0, 0))
        } else if (target < already) {
          let excess = already - target
          for (const row of [...status.rows].sort((a, b) => new Date(b.paid_at || 0) - new Date(a.paid_at || 0))) {
            if (excess <= 0) break
            const amount = toNumber(row.amount)
            if (amount <= excess) changes.deletes.push(row.id)
            else changes.updates.push({ id: row.id, changes: { amount: amount - excess } })
            excess -= Math.min(amount, excess)
            const day = normalizeDateKey(row.paid_at)
            if (day && day !== currentDayKey) pastDays.push(day)
          }
        }

        // Le prix du mois est porté par chacun des versements de la matière.
        // Une ligne ancienne (sans prix) qu'on ne touche pas reste telle quelle.
        const untouched = target === already && dueAmount === status.dueAmount
        for (const row of status.rows) {
          if (changes.deletes.includes(row.id) || row.due_amount === dueAmount) continue
          if (untouched && row.due_amount == null) continue
          const update = changes.updates.find((u) => u.id === row.id)
          if (update) update.changes.due_amount = dueAmount
          else changes.updates.push({ id: row.id, changes: { due_amount: dueAmount } })
        }
      }

      // Corriger un encaissement d'un jour passé change la caisse de ce
      // jour-là : on le dit clairement avant de le faire.
      if (pastDays.length > 0) {
        const days = [...new Set(pastDays)].map((day) => formatFrenchDate(day)).join(', ')
        const ok = window.confirm(
          `Attention : cette correction modifie la caisse déjà enregistrée le ${days}. Continuer ?`
        )
        if (!ok) return
      }

      // Bloc détaillé : ses lignes provisoires sont insérées avec leurs modifications.
      await writeSubjectPaymentChanges(blockEdited ? resolveBlockDetail(detailRows, changes) : changes)
      // student_payments (le résumé "mois complet") suit, pour ce mois et ceux
      // qui ont reçu une avance : présent seulement si TOUTES les matières du
      // mois sont soldées — c'est ce que lisent le Dashboard et les Rapports.
      // Un bloc détaillé n'est plus un paiement en bloc (previousRows contient
      // son détail) : il devient le résumé si le mois reste réglé, et disparaît
      // sinon.
      const nextRows = applySubjectPaymentChanges(subjectRows, changes)
      await syncMonthSummaries({
        student,
        catalog,
        monthKeys: [...touchedMonths],
        payments: studentPayments,
        subjectRows: nextRows,
        previousRows: subjectRows,
        userId,
      })

      invalidateFeesCache()
      await load()
      // Reçu dès qu'une somme a été reçue : mois soldé, ou avance (le reçu
      // indique alors ce qui reste dû sur le mois). Le bloc détaillé ne compte
      // plus comme paiement du mois : le reçu suit les seules lignes.
      const receiptPayments = blockEdited
        ? studentPayments.filter((payment) => normalizeMonthKey(payment.month) !== month)
        : studentPayments
      const nextReceipt = subjectsReceiptFor(student, index, nextRows, advanceLines, receiptPayments)
      if (changes.inserts.some((row) => row.amount > 0) || nextReceipt.remaining === 0) setReceipt(nextReceipt)
      setSelected(null)
    } catch (err) {
      console.error(err)
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  // Corriger (ou annuler) le paiement d'un mois au forfait déjà réglé, ex. un
  // demi-mois saisi sur le mauvais mois. Le paiement garde sa date et son
  // auteur : c'est la caisse de CE jour-là qui est corrigée, après
  // confirmation explicite si ce n'est pas aujourd'hui.
  const correctBlockPayment = async (cancel) => {
    if (!selected || saving) return
    const { student, index } = selected
    const month = monthDate(index, Number(schoolYearStart))
    const forfait = monthForfait(student, index)
    if (forfait.rows.length > 0 && !monthCoverage(student, index).block) {
      // Forfait versé en plusieurs fois (avance, puis le reste) : on annule
      // tous les versements du mois, chacun retiré de la caisse de SON jour.
      if (!cancel) return
      const label = schoolMonths[index]?.label || ''
      const pastDays = [...new Set(forfait.rows.map((row) => normalizeDateKey(row.paid_at)))]
        .filter((day) => day && day !== currentDayKey)
        .sort()
      let message = `Annuler les versements de ${label} (${forfait.paidAmount.toLocaleString('fr-FR')} DH) pour ${student.name} ?`
      if (pastDays.length > 0) {
        message += `\n\nAttention : la caisse ${pastDays.length > 1 ? 'des' : 'du'} ${pastDays.map((day) => formatFrenchDate(day)).join(', ')} sera modifiée.`
      }
      if (!window.confirm(message)) return
      setSaving(true)
      setError('')
      try {
        await writeSubjectPaymentChanges({ deletes: forfait.rows.map((row) => row.id) })
        const { error: err } = await supabase.from('student_payments').delete().eq('student_id', student.id).eq('month', month)
        if (err) throw err
        invalidateFeesCache()
        await load()
        setSelected(null)
      } catch (err) {
        console.error(err)
        setError(err.message)
      } finally {
        setSaving(false)
      }
      return
    }
    const payment = monthPaymentOf(student, index)
    if (!payment) return
    const previous = toNumber(payment.amount)
    const amount = enteredAmount(blockAmount, previous)
    if (!cancel && amount === previous) return

    const label = schoolMonths[index]?.label || ''
    const day = normalizeDateKey(payment.paid_at)
    let message = cancel
      ? `Annuler le paiement de ${label} (${previous.toLocaleString('fr-FR')} DH) pour ${student.name} ?`
      : `Corriger le paiement de ${label} pour ${student.name} : ${previous.toLocaleString('fr-FR')} DH → ${amount.toLocaleString('fr-FR')} DH ?`
    if (day && day !== currentDayKey) message += `\n\nAttention : la caisse du ${formatFrenchDate(day)} sera modifiée.`
    if (!window.confirm(message)) return

    setSaving(true)
    setError('')
    try {
      const query = cancel
        ? supabase.from('student_payments').delete()
        : supabase.from('student_payments').update({ amount })
      const { error: err } = await query.eq('student_id', student.id).eq('month', month)
      if (err) throw err
      invalidateFeesCache()
      await load()
      setSelected(null)
    } catch (err) {
      console.error(err)
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const validateAdvance = async (selectedMonths) => {
    if (!advance || saving) return
    setSaving(true)
    setError('')
    try {
      const student = advance
      const nowIso = new Date().toISOString()
      // Mois sans rien de payé : un paiement en bloc, comme avant. Mois déjà
      // réglé en partie : on complète matière par matière (les matières déjà
      // payées, et un éventuel bloc déjà reçu, ne sont pas touchés).
      const newSubjectRows = []
      const summaryRows = []
      // Forfait complété (avance déjà versée) : le reçu porte le reste encaissé.
      const forfaitRestByIndex = {}
      for (const index of selectedMonths) {
        const month = monthDate(index, Number(schoolYearStart))
        const coverage = isSegmentedPayment(student) ? monthCoverage(student, index) : null
        // Forfait dont une avance est déjà versée : seul le reste est encaissé.
        const forfait = coverage ? null : monthForfait(student, index)
        if (forfait?.partial) {
          forfaitRestByIndex[index] = forfait.remaining
          newSubjectRows.push({
            student_id: student.id,
            subject_id: null,
            month,
            amount: forfait.remaining,
            due_amount: forfait.dueAmount,
            paid_at: nowIso,
            paid_by: user?.id || null,
          })
          summaryRows.push({
            student_id: student.id,
            month,
            amount: forfait.dueAmount,
            status: 'paid',
            paid_at: nowIso,
            paid_by: user?.id || null,
          })
          continue
        }
        if (!coverage || (coverage.rows.length === 0 && !coverage.block)) {
          summaryRows.push({
            student_id: student.id,
            month,
            amount: student.du_mois || 0,
            status: 'paid',
            paid_at: nowIso,
            paid_by: user?.id || null,
          })
          continue
        }
        // Matière partielle (avance déjà versée) : seul le reste est encaissé.
        for (const name of coverage.due.filter((n) => !coverage.paid.includes(n))) {
          const status = coverage.bySubject[name]
          const price = priceFor(catalog, student, name)
          newSubjectRows.push({
            student_id: student.id,
            subject_id: student.subjectDetails?.[name]?.subject_id,
            month,
            amount: status.partial ? status.remaining : price,
            due_amount: status.partial ? status.dueAmount : price,
            paid_at: nowIso,
            paid_by: user?.id || null,
          })
        }
        if (!coverage.block) {
          summaryRows.push({
            student_id: student.id,
            month,
            amount: coverage.due.reduce((sum, name) => sum + monthSubjectAmount(student, index, name), 0),
            status: 'paid',
            paid_at: nowIso,
            paid_by: user?.id || null,
          })
        }
      }
      await writeSubjectPaymentChanges({ inserts: newSubjectRows })
      if (summaryRows.length > 0) {
        const { error: err } = await supabase
          .from('student_payments')
          .upsert(summaryRows, { onConflict: 'student_id,month' })
        if (err) throw err
      }
      await load()
      invalidateFeesCache()
      const generatedReceipts = selectedMonths.map((index) => {
        const receiptBase = {
          student: { ...student, du_mois: student.du_mois || 0 },
          month: schoolMonths[index]?.label || '',
          monthKey: monthDate(index, Number(schoolYearStart)),
        }
        const rest = forfaitRestByIndex[index]
        if (rest == null) return receiptBase
        const [line] = studentLineItems(student, catalog)
        return { ...receiptBase, total: rest, lines: [{ name: `${line?.name || 'Forfait'} — reste du mois`, amount: rest }] }
      })
      setAdvance(null)
      setAdvanceReceipts(generatedReceipts)
    } catch (err) {
      console.error(err)
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  // `paymentIndex` : la modale a été ouverte depuis la validation d'un mois.
  // Les matières ajoutées démarrent alors à ce mois-là, et on revient sur la
  // validation une fois l'enregistrement fait.
  const openEdit = (student, paymentIndex = null) => {
    setError('')
    setEditing({
      ...student,
      chosen: [...student.chosen],
      // Matières d'origine : une matière retirée qui a des versements à partir
      // du mois du retrait demande de les garder ou de les supprimer.
      originalChosen: [...student.chosen],
      removedPayments: {},
      subjectDetails: { ...(student.subjectDetails || {}) },
      // Au forfait il n'y a qu'un montant à revoir, pas une liste de matières.
      packageAmount: String(student.du_mois ?? ''),
      paymentIndex,
    })
  }

  const toggleSubject = (subject) =>
    setEditing((e) => ({
      ...e,
      chosen: e.chosen.includes(subject) ? e.chosen.filter((s) => s !== subject) : [...e.chosen, subject],
      subjectDetails: {
        ...e.subjectDetails,
        [subject]: e.subjectDetails?.[subject] || { teacher: '', group_id: '', group: '', priceType: 'standard', manualPrice: '' },
      },
    }))

  // Les groupes proposés pour une matière, plus celui déjà enregistré s'il n'y
  // figure pas — un groupe sans matière propre n'apparaît sinon nulle part, le
  // menu s'affiche vide, et l'enregistrement détache l'élève de son groupe.
  const groupOptionsFor = (subject, details) => {
    // Les groupes sont organisés par niveau (un groupe enseigne plusieurs
    // matières) et n'ont en général pas de subject_id : chercher par matière
    // ne trouvait rien. On propose donc, comme à l'inscription, les groupes
    // actifs du niveau de l'élève — ceux où un professeur enseigne déjà cette
    // matière en premier.
    const subjectId = catalog?.subjectsByName?.[subject]?.id
    const teachesSubject = (group) =>
      Boolean(subjectId && catalog?.teacherByGroupSubject?.[`${group.id}:${subjectId}`]) || group.subject_id === subjectId
    const byId = new Map()
    for (const group of catalog?.groupsByLevel?.[editing?.level] || []) {
      if (group.status === 'active') byId.set(group.id, group)
    }
    for (const group of catalog?.groupsBySubject?.[subject] || []) byId.set(group.id, group)
    const options = [...byId.values()].sort(
      (a, b) => Number(teachesSubject(b)) - Number(teachesSubject(a)) || a.name.localeCompare(b.name)
    )
    // Le groupe déjà enregistré reste proposé, même s'il ne figure plus dans
    // la liste — sinon le menu s'affiche vide et l'enregistrement détache
    // l'élève de son groupe.
    const current = details?.group_id ? catalog?.groupsById?.[details.group_id] : null
    if (current && !options.some((group) => group.id === current.id)) options.unshift(current)
    return options
  }


  const setSubjectDetails = (subject, changes) =>
    setEditing((e) => ({ ...e, subjectDetails: { ...e.subjectDetails, [subject]: { ...e.subjectDetails?.[subject], ...changes } } }))

  // Préscolaire et primaire : l'élève suit tout le niveau pour un prix unique,
  // il n'y a donc pas de liste de matières à revoir, seulement ce montant.
  const editIsPackage = Boolean(editing && catalog && isPackageLevel(catalog, editing.level))

  const editTotal = useMemo(() => {
    if (!editing || !catalog) return 0
    if (isPackageLevel(catalog, editing.level)) {
      const amount = Number(editing.packageAmount)
      return Number.isFinite(amount) && amount >= 0 ? amount : 0
    }
    return editing.chosen.reduce((sum, name) => {
      const details = editing.subjectDetails?.[name] || {}
      const value =
        details.priceType === 'manual'
          ? Number(details.manualPrice || 0)
          : priceFor(catalog, editing, name, details)
      return sum + (Number.isFinite(value) ? value : 0)
    }, 0)
  }, [editing, catalog])

  const availableSubjects = useMemo(() => {
    if (!editing || !catalog) return []
    const tariffSubjectIds = new Set(Object.keys(catalog.tariffsByLevelSubject?.[editing.level_id] || {}))
    return catalog.subjects
      .filter((s) => tariffSubjectIds.has(s.id) || editing.chosen.includes(s.name) || (editing.originalChosen || []).includes(s.name))
      .map((s) => s.name)
  }, [editing, catalog])

  // Mois à partir duquel « Modifier les matières » s'applique : celui de la
  // modale de paiement d'où l'on vient, sinon le mois en cours. Une matière
  // retirée reste due (et affichée) sur les mois d'avant.
  const editFromMonth = (edit) =>
    edit?.paymentIndex != null ? monthDate(edit.paymentIndex, Number(schoolYearStart)) : localMonthKey(new Date())

  // Versements, à partir du mois du retrait, d'une matière qu'on vient de
  // retirer à l'élève dans « Modifier les matières ». Ceux des mois d'avant
  // restent : la matière y était suivie.
  const removedSubjectRows = (subject) => {
    if (!editing || editing.chosen.includes(subject) || !(editing.originalChosen || []).includes(subject)) return []
    const subjectId = editing.subjectDetails?.[subject]?.subject_id
    const fromMonth = editFromMonth(editing)
    return subjectId
      ? (paymentSubjectsByStudent[editing.id] || []).filter((row) => row.subject_id === subjectId && row.month >= fromMonth)
      : []
  }
  const setRemovedPayments = (subject, choice) =>
    setEditing((current) => ({ ...current, removedPayments: { ...current.removedPayments, [subject]: choice } }))

  const saveEdit = async () => {
    if (!editing || saving) return

    // Une matière sans groupe s'enregistre avec group_id à null. La
    // synchronisation retire alors l'élève de ce groupe : il disparaît de la
    // fiche d'absence et du journal du professeur, sans que rien ne le signale.
    // On refuse donc l'enregistrement plutôt que de le détacher en silence.
    if (!editIsPackage) {
      const sansGroupe = (editing.chosen || []).filter(
        (name) => !editing.subjectDetails?.[name]?.group_id && !editing.subjectDetails?.[name]?.group
      )
      if (sansGroupe.length > 0) {
        setError(`Choisissez un groupe pour : ${sansGroupe.join(', ')}.`)
        return
      }
    }

    // Matière retirée avec des versements à partir du mois du retrait : garder
    // ou supprimer ces versements est un choix explicite.
    const removedWithPayments = editIsPackage
      ? []
      : (editing.originalChosen || []).filter((subject) => removedSubjectRows(subject).length > 0)
    const undecided = removedWithPayments.filter((subject) => !editing.removedPayments?.[subject])
    if (undecided.length > 0) {
      setError(`Choisissez quoi faire des paiements de : ${undecided.join(', ')}.`)
      return
    }
    const rowsToDelete = removedWithPayments
      .filter((subject) => editing.removedPayments[subject] === 'delete')
      .flatMap((subject) => removedSubjectRows(subject))
    if (rowsToDelete.length > 0) {
      const total = rowsToDelete.reduce((sum, row) => sum + toNumber(row.amount), 0)
      const days = [...new Set(rowsToDelete.map((row) => normalizeDateKey(row.paid_at)).filter((day) => day && day !== currentDayKey))]
      let message = `Supprimer ${total.toLocaleString('fr-FR')} DH de paiements : ${paymentRowsLabel(rowsToDelete)} ?`
      if (days.length > 0) message += `\n\nAttention : la caisse du ${days.map((day) => formatFrenchDate(day)).join(', ')} sera modifiée.`
      if (!window.confirm(message)) return
    }

    setSaving(true)
    setError('')
    try {
      // Au forfait il n'y a aucune ligne par matière à synchroniser, et y
      // passer une liste vide retirerait l'élève de son groupe.
      if (!editIsPackage) {
        // Une matière ajoutée ici n'est due qu'à partir du mois validé (ou du
        // mois en cours depuis le crayon) : les mois déjà réglés sans elle ne
        // redeviennent pas impayés. Une matière retirée l'est à partir de ce
        // même mois : elle reste sur les mois d'avant (voir syncSubscriptions).
        const startedAt = editing.paymentIndex != null
          ? subjectStartForMonth(monthDate(editing.paymentIndex, Number(schoolYearStart)))
          : new Date().toISOString()
        await syncSubscriptions(
          editing.id,
          { chosen: editing.chosen, subjectDetails: editing.subjectDetails, level: editing.level },
          catalog,
          { startedAt }
        )
      }
      const { error: duError } = await supabase.from('students').update({ du_mois: editTotal }).eq('id', editing.id)
      if (duError) throw duError
      if (rowsToDelete.length > 0) await writeSubjectPaymentChanges({ deletes: rowsToDelete.map((row) => row.id) })
      let data = await load()
      if (rowsToDelete.length > 0 && data) {
        const updated = data.students.find((s) => s.id === editing.id)
        if (updated) {
          await resyncAfterDeletion({
            student: updated,
            catalog: data.catalog,
            payments: data.paymentsByStudent[updated.id] || [],
            subjectRows: data.paymentSubjectsByStudent[updated.id] || [],
            deletedRows: rowsToDelete,
            userId: user?.id || null,
          })
          data = await load()
        }
      }
      invalidateFeesCache()
      const paymentIndex = editing.paymentIndex
      const fresh = data?.students.find((s) => s.id === editing.id)
      setEditing(null)
      // Retour sur la validation du mois, avec les matières de ce mois à jour.
      // Les cases et montants déjà saisis sont conservés ; une matière ajoutée
      // arrive décochée, à son prix habituel.
      if (paymentIndex != null && fresh) {
        const values = paymentFormValues(
          fresh,
          paymentIndex,
          data.paymentsByStudent[fresh.id] || [],
          data.paymentSubjectsByStudent[fresh.id] || [],
          data.catalog
        )
        const keepTyped = (prev, initial) =>
          Object.fromEntries(Object.entries(initial).map(([name, value]) => [name, prev[name] ?? value]))
        setSelected({ student: fresh, index: paymentIndex })
        setPaidAmounts((prev) => keepTyped(prev, values.amounts))
        setPaidTotals((prev) => keepTyped(prev, values.totals))
      } else if (paymentIndex != null) {
        setSelected(null)
      }
    } catch (err) {
      console.error(err)
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  if (receipt) return <Receipt receipts={receipt} close={() => setReceipt(null)} catalog={catalog} />
  if (feeReceipt) {
    return (
      <RegistrationFeeReceipt
        student={feeReceipt.student}
        amount={feeReceipt.amount}
        dueAmount={feeReceipt.dueAmount}
        paidBefore={feeReceipt.paidBefore}
        remaining={feeReceipt.remaining}
        paidAt={feeReceipt.paidAt}
        schoolYear={schoolYearKeyLabel}
        close={() => setFeeReceipt(null)}
      />
    )
  }

  return (
    <div className="fees-page">
      <Header />
      <main className="fees-content">
        <div className="fees-heading">
          <h1>Comptabilité</h1>
          <p>Gestion financière du centre.</p>
        </div>
        <nav className="accounting-tabs">
          <Link className="active" to="/accounting/fees">Frais de scolarité</Link>
          <Link to="/accounting/registration-fees">Frais d'inscription</Link>
          <Link to="/accounting/formations">Frais de formation</Link>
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
            <select value={statsMonthIndex} onChange={(e) => setStatsMonthIndex(Number(e.target.value))}>
              {schoolMonths.map((m, i) => <option key={m.key} value={i}>{m.label}</option>)}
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
            <small className="fee-stat-sub">Mensualités et frais d’inscription</small>
            <i className="fee-stat-icon fee-stat-icon--green"><TrendingUp size={20} /></i>
          </article>
          {isCenterWide && (
            <article>
              <span>Encaissé en {statsMonthLabel}</span>
              <strong>{(monthCash.tuition + monthCash.registration).toLocaleString('fr-FR')} DH</strong>
              <small className="fee-stat-sub">
                Mensualités {monthCash.tuition.toLocaleString('fr-FR')} DH · Inscription {monthCash.registration.toLocaleString('fr-FR')} DH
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
        {activeView === 'calendar' && !loading && <StudentsFilters {...filterProps} />}
        {activeView === 'history' ? (
          <DailyHistoryPanel
            payments={scopedPayments}
            schoolMonths={schoolMonths}
            schoolYearStart={schoolYearStart}
            branchId={selectedBranch}
            isCenterWide={isCenterWide}
            currentDayKey={currentDayKey}
            describePayments={describeDayPayments}
          />
        ) : loading ? (
          <div className="fees-loading">Chargement des frais de scolarité...</div>
        ) : (
          <div className="fees-table-wrap">
            <table className="fees-table">
              <thead>
                <tr>
                  <th>Élève</th>
                  <th>Niveau</th>
                  <th>Matières</th>
                  <th>Dû/mois</th>
                  <th>Frais d'inscription</th>
                  {schoolMonths.map((m) => <th key={m.key}>{m.label}</th>)}
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {shown.map((student) => (
                  <tr key={student.id}>
                    <td>
                      <div className="fee-student">
                        <i>{initials(student.name)}</i>
                        <span><b>{student.name}</b><small>{student.code}</small></span>
                      </div>
                    </td>
                    <td>{student.level}</td>
                    <td>{student.chosen.length}</td>
                    <td><b>{student.du_mois.toLocaleString('fr-FR')} DH</b></td>
                    <td>
                      <RegistrationFeeBadge fee={registrationFeeOf(student)} onOpen={() => setFeeModal({ student })} />
                    </td>
                    {schoolMonths.map((month, index) => {
                      const status = stateOf(student, index)
                      const disabled = status === 'inactive' || status === 'disabled'
                      if (!isSegmentedPayment(student)) {
                        // Orange : une avance a été versée sur le forfait, il reste à payer.
                        const forfait = disabled ? null : monthForfait(student, index)
                        const dotStatus = forfait?.partial ? 'partial' : status
                        return (
                          <td key={index}>
                            <button
                              aria-label={`${month.label} : ${dotStatus}`}
                              title={forfait?.partial
                                ? `Avance ${forfait.paidAmount.toLocaleString('fr-FR')} DH, reste ${forfait.remaining.toLocaleString('fr-FR')} DH`
                                : undefined}
                              className={`payment-dot ${dotStatus}`}
                              disabled={disabled}
                              onClick={() => openPayment(student, index)}
                            />
                          </td>
                        )
                      }
                      // Un repère par matière due CE mois-ci : une matière ajoutée
                      // en cours d'année n'apparaît qu'à partir de son mois d'ajout.
                      // Orange : une avance a été versée, il reste à payer.
                      const coverage = monthCoverage(student, index)
                      const paidNames = disabled ? [] : coverage.paid
                      const partialNames = disabled ? [] : coverage.partial
                      const segmentNames = coverage.due.length > 0 ? coverage.due : student.chosen
                      const segmentClass = (name) =>
                        paidNames.includes(name) ? 'paid' : partialNames.includes(name) ? 'partial' : status
                      return (
                        <td key={index}>
                          <button
                            aria-label={`${month.label} : ${status} (${paidNames.length}/${segmentNames.length} matières${partialNames.length ? `, ${partialNames.length} en avance` : ''})`}
                            className={`payment-segments ${status}`}
                            disabled={disabled}
                            onClick={() => openPayment(student, index)}
                          >
                            {segmentNames.map((name) => (
                              <span
                                key={name}
                                className={`payment-segment ${segmentClass(name)}`}
                                title={partialNames.includes(name)
                                  ? `${name} : avance ${coverage.bySubject[name].paidAmount.toLocaleString('fr-FR')} DH, reste ${coverage.bySubject[name].remaining.toLocaleString('fr-FR')} DH`
                                  : name}
                              />
                            ))}
                          </button>
                        </td>
                      )
                    })}
                    <td>
                      <div className="fee-actions">
                        <button className="fee-edit" onClick={() => openEdit(student)}><Pencil size={23} /></button>
                        <button className="fee-advance" onClick={() => setAdvance(student)} disabled={!student.active} title="Paiement d'avance"><CalendarPlus size={23} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>

      {selected && !editing && (
        <div className="fee-overlay">
          <section className="payment-modal">
            <button className="modal-close" onClick={() => setSelected(null)}>×</button>
            <h2>Paiement — {schoolMonths[selected.index]?.label || ''}</h2>
            <div className="payment-person">
              <i>{initials(selected.student.name)}</i>
              <span><b>{selected.student.name}</b><small>{selected.student.code}</small></span>
              {catalog && !isPackageLevel(catalog, selected.student.level) && (
                <button
                  type="button"
                  className="payment-edit-subjects"
                  onClick={() => openEdit(selected.student, selected.index)}
                  title="Ajouter ou retirer des matières à cet élève"
                >
                  <Pencil size={16} /> Modifier les matières
                </button>
              )}
            </div>
            {error && <div className="fees-error">Erreur : {error}</div>}
            {isSegmentedPayment(selected.student) ? (
              <>
                <p className="payment-subjects-hint">
                  Sélectionnez les matières réglées ce mois-ci. « Prix » est le prix de la matière pour
                  ce mois seulement (½ pour un demi-mois) ; « Payé » est ce que l'élève a versé. Moins
                  que le prix : c'est une avance, la matière reste en orange jusqu'au paiement du reste.
                  Plus que le prix : le surplus va en avance sur les mois suivants. Une matière déjà
                  payée en partie a aussi « Reçu » : la somme donnée aujourd'hui, ajoutée à ce qui est
                  déjà encaissé (ce qui dépasse le prix du mois passe au mois suivant). Tout reste
                  modifiable, même une fois le mois terminé.
                </p>
                <div className="payment-subjects-list">
                  {selectedDue.map((name) => {
                    const checked = paidSelection.includes(name)
                    const usualPrice = priceFor(catalog, selected.student, name)
                    const amount = selectedSubjectAmount(name)
                    const blockPaid = selectedCoverage.blockCovered.includes(name)
                    const ended = selectedEndedSubject(name)
                    const already = selectedAlreadyPaid(name)
                    const paidTotal = checked ? selectedSubjectPaid(name) : 0
                    const paymentsLabel = selectedPaymentsLabel(name)
                    // Ce qui partira en avance sur les mois suivants à la validation.
                    const surplus = paidTotal > already ? paidTotal - Math.max(amount, already) : 0
                    const partial = checked && paidTotal < amount
                    return (
                      <label key={name} className={`payment-subject-row ${checked ? 'checked' : ''} ${partial ? 'partial' : ''}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setPaidSelection((prev) =>
                              prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]
                            )
                          }
                        />
                        <span>
                          {name}
                          {ended && (
                            <small className="payment-ended-subject">
                              {selectedCoverage.periods?.has(name)
                                ? "Retirée à l'élève depuis — elle reste due sur ce mois"
                                : "Retirée à l'élève — paiement gardé"}
                            </small>
                          )}
                          {amount !== usualPrice && (
                            <small className="payment-usual-price">Prix habituel : {usualPrice.toLocaleString('fr-FR')} DH</small>
                          )}
                          {blockPaid && selectedCoverage.block?.paid_at && (
                            <small className="payment-paid-on">
                              Réglé avec le mois en bloc le {formatFrenchDate(normalizeDateKey(selectedCoverage.block.paid_at))}
                            </small>
                          )}
                          {paymentsLabel && (
                            <small className="payment-paid-on">
                              Encaissé : {paymentsLabel}
                              {selectedCoverage.bySubject[name]?.settled && ' — ✓ réglé'}
                            </small>
                          )}
                          {partial && (
                            <small className="payment-partial-hint">
                              Avance — reste {(amount - paidTotal).toLocaleString('fr-FR')} DH à payer
                            </small>
                          )}
                          {checked && surplus > 0 && (
                            <small className="payment-advance-hint">
                              dont {surplus.toLocaleString('fr-FR')} DH d'avance sur{' '}
                              {selectedAdvanceMonthsLabel(name, surplus) || 'les mois suivants'}
                            </small>
                          )}
                          {checked && already > 0 && paidTotal > already && (
                            <span className="payment-increase-mode">
                              <button
                                type="button"
                                className={increaseModes[name] !== 'correction' ? 'active' : ''}
                                onClick={() => setIncreaseMode(name, 'new')}
                              >
                                Nouveau versement aujourd'hui
                              </button>
                              <button
                                type="button"
                                className={increaseModes[name] === 'correction' ? 'active' : ''}
                                onClick={() => setIncreaseMode(name, 'correction')}
                              >
                                Correction du versement du{' '}
                                {formatFrenchDate(normalizeDateKey(latestPaymentOf(name)?.paid_at))}
                              </button>
                            </span>
                          )}
                        </span>
                        <span className="payment-amount-fields">
                          <span className="payment-amount-field">
                            <em>Prix</em>
                            <button
                              type="button"
                              title="Demi-mois : la moitié du prix habituel"
                              onClick={() => setSubjectDue(name, String(Math.round(usualPrice / 2)))}
                            >
                              ½
                            </button>
                            <input
                              type="number"
                              min="0"
                              step="any"
                              inputMode="decimal"
                              aria-label={`Prix de ${name} pour ce mois`}
                              value={paidAmounts[name] ?? ''}
                              onChange={(event) => setSubjectDue(name, event.target.value)}
                            />
                            <b>DH</b>
                          </span>
                          <span className="payment-amount-field">
                            <em>Payé</em>
                            <button
                              type="button"
                              title="Solder : payer tout le prix du mois"
                              onClick={() => setSubjectPaid(name, String(amount))}
                            >
                              ✓
                            </button>
                            <input
                              type="number"
                              min="0"
                              step="any"
                              inputMode="decimal"
                              aria-label={`Montant payé pour ${name} ce mois-ci`}
                              value={paidTotals[name] ?? ''}
                              onChange={(event) => setSubjectPaid(name, event.target.value)}
                            />
                            <b>DH</b>
                          </span>
                          {already > 0 && (
                            <span
                              className="payment-amount-field payment-amount-field--received"
                              title={`Somme donnée aujourd'hui, en plus des ${already.toLocaleString('fr-FR')} DH déjà encaissés sur ce mois`}
                            >
                              <em>Reçu</em>
                              <button
                                type="button"
                                title={`L'élève donne un mois complet (${usualPrice.toLocaleString('fr-FR')} DH) : le reste va sur les mois suivants`}
                                onClick={() => setSubjectReceived(name, String(usualPrice))}
                              >
                                +
                              </button>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                inputMode="decimal"
                                placeholder="0"
                                aria-label={`Somme reçue aujourd'hui pour ${name}`}
                                value={checked && paidTotal > already ? String(paidTotal - already) : ''}
                                onChange={(event) => setSubjectReceived(name, event.target.value)}
                              />
                              <b>DH</b>
                            </span>
                          )}
                        </span>
                      </label>
                    )
                  })}
                </div>
                <div className="payment-amount">
                  <span>Payé sur ce mois</span>
                  <strong>
                    {selectedDue
                      .filter((name) => paidSelection.includes(name))
                      .reduce((sum, name) => sum + Math.min(selectedSubjectPaid(name), selectedSubjectAmount(name)), 0)
                      .toLocaleString('fr-FR')} DH
                    <small>
                      / {selectedDue
                        .reduce((sum, name) => sum + selectedSubjectAmount(name), 0)
                        .toLocaleString('fr-FR')} DH
                    </small>
                  </strong>
                  {(() => {
                    // Somme réellement reçue à la validation (avances comprises).
                    const collectedNow = selectedDue
                      .filter((name) => paidSelection.includes(name) && increaseModes[name] !== 'correction')
                      .reduce((sum, name) => sum + Math.max(0, selectedSubjectPaid(name) - selectedAlreadyPaid(name)), 0)
                    return collectedNow > 0 ? <small>À encaisser maintenant : {collectedNow.toLocaleString('fr-FR')} DH</small> : null
                  })()}
                </div>
                {selectedCoverage.block && selectedCoverage.blockCovered.length > 0 && (
                  <div className="payment-block-paid">
                    Payé en bloc
                    {selectedCoverage.block.paid_at && ` le ${formatFrenchDate(normalizeDateKey(selectedCoverage.block.paid_at))}`}
                    {' : '}{toNumber(selectedCoverage.block.amount).toLocaleString('fr-FR')} DH
                    {selectedCoverage.blockCovered.length > 1 && ` pour ${selectedCoverage.blockCovered.join(', ')}`}
                    <div className="payment-block-detail">
                      <small>
                        Chaque matière se modifie directement ci-dessus. Le bloc n'est détaillé par matière que
                        si l'une d'elles change ; les autres gardent leur montant et la date du paiement.
                      </small>
                    </div>
                  </div>
                )}
                {selectedSaved?.settled && (
                  <div className="validated payment-month-status">
                    <Check size={18} /> {schoolMonths[selected.index]?.label} réglé — toutes les matières sont payées
                  </div>
                )}
                {selectedSaved && !selectedSaved.settled && (selectedSaved.rows.length > 0 || selectedSaved.payment) && (
                  <div className="payment-month-remaining">
                    Reste à payer sur {schoolMonths[selected.index]?.label} : {selectedSaved.remaining.toLocaleString('fr-FR')} DH
                  </div>
                )}
                <button className="validate-button" disabled={saving} onClick={handleValidate}>
                  {saving ? 'Enregistrement...' : selectedSaved?.settled ? 'Enregistrer les modifications' : 'Valider le paiement'}
                </button>
                {(stateOf(selected.student, selected.index) === 'paid' || selectedCoverage.rows.length > 0) && (
                  <button
                    className="receipt-button"
                    onClick={() => {
                      setReceipt(receiptFor(selected.student, selected.index))
                      setSelected(null)
                    }}
                  >
                    <Printer size={18} /> &nbsp; Imprimer le reçu
                  </button>
                )}
              </>
            ) : (
              <>
                {stateOf(selected.student, selected.index) === 'paid' && selectedForfaitInstallments ? (
                  // Forfait réglé en plusieurs versements : on peut les annuler
                  // (chacun sort de la caisse de son jour), puis ressaisir.
                  <div className="payment-amount">
                    <span>Montant payé</span>
                    <strong>{selectedForfait.paidAmount.toLocaleString('fr-FR')} DH</strong>
                    <small>Versements : {selectedForfaitLabel}</small>
                    <div className="payment-correction">
                      <div className="payment-correction-actions">
                        <button type="button" className="danger" disabled={saving} onClick={() => correctBlockPayment(true)}>
                          Annuler ces versements
                        </button>
                      </div>
                    </div>
                  </div>
                ) : stateOf(selected.student, selected.index) === 'paid' ? (
                  <div className="payment-amount">
                    <span>Montant payé</span>
                    <strong>{monthBlockAmount(selected.student, selected.index).toLocaleString('fr-FR')} DH</strong>
                    {selectedBlockPayment?.paid_at && (
                      <small>Encaissé le {formatFrenchDate(normalizeDateKey(selectedBlockPayment.paid_at))}</small>
                    )}
                    <div className="payment-correction">
                      <span className="payment-amount-field payment-amount-field--block">
                        <button
                          type="button"
                          title="Demi-mois : la moitié du forfait"
                          onClick={() => setBlockAmount(String(Math.round((selected.student.du_mois || 0) / 2)))}
                        >
                          ½
                        </button>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          inputMode="decimal"
                          aria-label="Montant corrigé"
                          value={blockAmount}
                          onChange={(event) => setBlockAmount(event.target.value)}
                        />
                        <b>DH</b>
                      </span>
                      <div className="payment-correction-actions">
                        <button
                          type="button"
                          disabled={
                            saving ||
                            enteredAmount(blockAmount, monthBlockAmount(selected.student, selected.index)) ===
                              monthBlockAmount(selected.student, selected.index)
                          }
                          onClick={() => correctBlockPayment(false)}
                        >
                          Corriger le montant
                        </button>
                        <button type="button" className="danger" disabled={saving} onClick={() => correctBlockPayment(true)}>
                          Annuler ce paiement
                        </button>
                      </div>
                    </div>
                  </div>
                ) : selectedForfait?.partial ? (
                  // Avance déjà versée sur le forfait : on encaisse le reste.
                  <div className="payment-amount">
                    <span>Somme reçue aujourd'hui</span>
                    <span className="payment-amount-field payment-amount-field--block">
                      <input
                        type="number"
                        min="0"
                        step="any"
                        inputMode="decimal"
                        aria-label="Somme reçue aujourd'hui"
                        value={blockAmount}
                        onChange={(event) => setBlockAmount(event.target.value)}
                      />
                      <b>DH</b>
                    </span>
                    <small className="payment-partial-hint">
                      Avance déjà reçue : {selectedForfaitLabel} — reste {selectedForfait.remaining.toLocaleString('fr-FR')} DH
                      sur un forfait de {selectedForfait.dueAmount.toLocaleString('fr-FR')} DH
                    </small>
                  </div>
                ) : (
                  <div className="payment-amount">
                    <span>Montant à encaisser ce mois-ci</span>
                    <span className="payment-amount-field payment-amount-field--block">
                      <button type="button" title="Demi-mois : la moitié du forfait" onClick={setHalfForfait}>
                        ½
                      </button>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        inputMode="decimal"
                        aria-label="Montant à encaisser ce mois-ci"
                        value={blockAmount}
                        onChange={(event) => setBlockAmount(event.target.value)}
                      />
                      <b>DH</b>
                    </span>
                    {enteredAmount(blockAmount, selected.student.du_mois || 0) !== (selected.student.du_mois || 0) && (
                      <small>Forfait habituel : {(selected.student.du_mois || 0).toLocaleString('fr-FR')} DH</small>
                    )}
                    {enteredAmount(blockAmount, selected.student.du_mois || 0) < (selected.student.du_mois || 0) && (
                      // Moins que le forfait : une avance (le reste est dû, le
                      // mois reste orange et passe en retard après l'échéance)
                      // ou un prix réduit pour ce mois (demi-mois, remise).
                      <div className="forfait-mode">
                        <label>
                          <input
                            type="radio"
                            name="forfait-mode"
                            checked={blockMode === 'advance'}
                            onChange={() => setBlockMode('advance')}
                          />
                          Avance — il restera{' '}
                          {((selected.student.du_mois || 0) - enteredAmount(blockAmount, selected.student.du_mois || 0)).toLocaleString('fr-FR')} DH
                          à payer
                        </label>
                        <label>
                          <input
                            type="radio"
                            name="forfait-mode"
                            checked={blockMode === 'reduced'}
                            onChange={() => setBlockMode('reduced')}
                          />
                          Prix réduit pour ce mois (demi-mois, remise) — mois réglé
                        </label>
                      </div>
                    )}
                  </div>
                )}
                {stateOf(selected.student, selected.index) === 'paid' ? (
                  <>
                    <div className="validated"><Check size={18} /> Paiement validé</div>
                    <button
                      className="receipt-button"
                      onClick={() => {
                        setReceipt(receiptFor(selected.student, selected.index))
                        setSelected(null)
                      }}
                    >
                      <Printer size={18} /> &nbsp; Imprimer le reçu
                    </button>
                  </>
                ) : (
                  <>
                    {selectedForfait?.partial && (
                      <div className="payment-month-remaining">
                        Reste à payer sur {schoolMonths[selected.index]?.label} : {selectedForfait.remaining.toLocaleString('fr-FR')} DH
                      </div>
                    )}
                    <button className="validate-button" disabled={saving} onClick={handleValidate}>
                      {saving ? 'Enregistrement...' : 'Valider le paiement'}
                    </button>
                    {selectedForfait?.partial && (
                      <>
                        <button
                          className="receipt-button"
                          onClick={() => {
                            setReceipt(receiptFor(selected.student, selected.index))
                            setSelected(null)
                          }}
                        >
                          <Printer size={18} /> &nbsp; Imprimer le reçu de l'avance
                        </button>
                        <button type="button" className="receipt-button danger" disabled={saving} onClick={() => correctBlockPayment(true)}>
                          Annuler l'avance
                        </button>
                      </>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {feeModal && (
        <RegistrationFeeModal
          name={feeModal.student.name}
          code={feeModal.student.code}
          schoolYear={schoolYearKeyLabel}
          studentId={feeModal.student.id}
          userId={user?.id || null}
          fee={registrationFeeOf(feeModal.student)}
          defaultAmount={toNumber(appSettings?.registrationFee)}
          error={error}
          saving={saving}
          onClose={() => setFeeModal(null)}
          onSubmit={validateRegistrationFee}
          onUpdated={(fee) => {
            if (fee) setRegistrationFees((prev) => ({ ...prev, [feeModal.student.id]: fee }))
            invalidateFeesCache()
          }}
        />
      )}

      {editing && (
        <div className="fee-overlay">
          <section className="edit-modal">
            <button className="modal-close" onClick={() => setEditing(null)}>×</button>
            <h2>{editIsPackage ? 'Modifier le forfait' : 'Modifier les matières & groupes'}</h2>
            <p>
              {editIsPackage
                ? `${editing.name} — ${editing.level} est facturé au forfait : toutes les matières sont comprises dans ce montant.`
                : `${editing.name} — sélectionnez les matières auxquelles l'élève est inscrit.`}
            </p>
            {!editIsPackage && (
              <p className="edit-start-hint">
                Les changements s'appliquent à partir de{' '}
                <b>{monthLabelOf(editFromMonth(editing))}</b>
                {' '}: une matière ajoutée y devient due, une matière retirée ne l'est plus. Les mois
                précédents ne changent pas — une matière retirée y reste affichée, payée ou due. Si elle
                a des paiements à partir de ce mois, vous choisissez de les garder ou de les supprimer.
              </p>
            )}
            {error && <div className="fees-error">Erreur : {error}</div>}
            {editIsPackage ? (
              <div className="edit-package">
                <label>
                  Forfait mensuel (DH)
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={editing.packageAmount}
                    onChange={(e) => setEditing((current) => ({ ...current, packageAmount: e.target.value }))}
                  />
                </label>
                <small>Prix standard du niveau : {packagePrice(catalog, editing.level).toLocaleString('fr-FR')} DH/mois</small>
              </div>
            ) : (
            <div className="edit-subjects">
              {availableSubjects.map((subject) => {
                const isSelected = editing.chosen.includes(subject)
                const removedRows = removedSubjectRows(subject)
                const removedChoice = editing.removedPayments?.[subject]
                const details = editing.subjectDetails?.[subject] || { teacher: '', group_id: '', group: '', priceType: 'standard', manualPrice: '' }
                return (
                  <article key={subject} className={isSelected ? 'selected' : ''}>
                    <label className="edit-subject-toggle">
                      <input type="checkbox" checked={isSelected} onChange={() => toggleSubject(subject)} />
                      <span>
                        <b>{subject}</b>
                        <small>{priceFor(catalog, editing, subject, details).toLocaleString('fr-FR')} DH/mois</small>
                      </span>
                    </label>
                    {removedRows.length > 0 && (
                      <div className="edit-removed-payments">
                        <p>
                          Paiements à partir de {monthLabelOf(editFromMonth(editing))} : {paymentRowsLabel(removedRows)}.
                          Les mois d'avant gardent les leurs.
                        </p>
                        <div>
                          <button
                            type="button"
                            className={removedChoice === 'keep' ? 'active' : ''}
                            onClick={() => setRemovedPayments(subject, 'keep')}
                          >
                            Garder ses paiements
                          </button>
                          <button
                            type="button"
                            className={removedChoice === 'delete' ? 'danger active' : 'danger'}
                            onClick={() => setRemovedPayments(subject, 'delete')}
                          >
                            Supprimer ses paiements
                          </button>
                        </div>
                      </div>
                    )}
                    {isSelected && (
                      <div className="edit-subject-details">
                        <label>
                          Professeur
                          <select value={details.teacher} onChange={(e) => setSubjectDetails(subject, { teacher: e.target.value })}>
                            <option value="">Choisir un professeur</option>
                            {(catalog.teachers || []).map((teacher) => (
                              <option key={teacher.id} value={teacher.name}>{teacher.name}</option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Groupe
                          <select
                            value={details.group_id || ''}
                            onChange={(e) => {
                              const id = e.target.value
                              // Le professeur suit le groupe choisi (celui qui y
                              // enseigne cette matière), comme à l'inscription.
                              const teacher = id ? teacherForGroupSubject(catalog, id, subject) : ''
                              setSubjectDetails(subject, {
                                group_id: id,
                                group: catalog.groupsById?.[id]?.name || '',
                                ...(teacher ? { teacher } : {}),
                              })
                            }}
                          >
                            <option value="">Choisir un groupe</option>
                            {groupOptionsFor(subject, details).map((group) => (
                              <option key={group.id} value={group.id}>{group.name}</option>
                            ))}
                          </select>
                        </label>
                        <fieldset>
                          <legend>Tarification</legend>
                          <label className={details.priceType === 'standard' ? 'active' : ''}>
                            <input
                              type="radio"
                              name={`${subject}-price`}
                              checked={details.priceType === 'standard'}
                              onChange={() => setSubjectDetails(subject, { priceType: 'standard' })}
                            />
                            <span><b>Prix standard</b><small>{priceFor(catalog, editing, subject, { ...details, priceType: 'standard' }).toLocaleString('fr-FR')} DH/mois</small></span>
                          </label>
                          <label className={details.priceType === 'manual' ? 'active' : ''}>
                            <input
                              type="radio"
                              name={`${subject}-price`}
                              checked={details.priceType === 'manual'}
                              onChange={() => setSubjectDetails(subject, { priceType: 'manual' })}
                            />
                            <span>
                              <b>Prix manuel</b>
                              <input
                                type="number"
                                min="0"
                                placeholder="Montant DH"
                                disabled={details.priceType !== 'manual'}
                                value={details.manualPrice}
                                onChange={(e) => setSubjectDetails(subject, { manualPrice: e.target.value })}
                              />
                            </span>
                          </label>
                        </fieldset>
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
            )}
            <div className="edit-total">
              <span>Total dû / mois</span>
              <strong>{editTotal.toLocaleString('fr-FR')} DH</strong>
            </div>
            <footer>
              <button onClick={() => setEditing(null)}>Annuler</button>
              <button className="validate-button" disabled={saving} onClick={saveEdit}>
                {saving ? 'Enregistrement...' : 'Enregistrer'}
              </button>
            </footer>
          </section>
        </div>
      )}

      {advance && (
        <AdvanceModal
          student={{ ...advance, payments: paymentsOf(advance), monthly: advance.du_mois }}
          amountOf={(index) => {
            // Mois sans aucun versement : payé en bloc au dû mensuel (validateAdvance).
            const coverage = isSegmentedPayment(advance) ? monthCoverage(advance, index) : null
            // Forfait avec une avance : le reste seulement.
            if (!coverage) return monthForfait(advance, index).remaining
            if (coverage.rows.length === 0 && !coverage.block) return toNumber(advance.du_mois)
            return monthRemainingAsOf(advance, monthDate(index, Number(schoolYearStart)), null) || 0
          }}
          close={() => setAdvance(null)}
          onValidate={validateAdvance}
          months={schoolMonths}
        />
      )}
      {advanceReceipts && (
        <AdvanceReceiptsModal
          receipts={advanceReceipts}
          close={() => setAdvanceReceipts(null)}
          onPrint={(items) => {
            setAdvanceReceipts(null)
            setReceipt(items)
          }}
        />
      )}
    </div>
  )
}
