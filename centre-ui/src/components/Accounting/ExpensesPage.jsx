import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Clock, Coins, Hand, HandCoins, Repeat, ShoppingCart, Users, Wallet } from 'lucide-react'
import Header from '../shared/Header'
import Icon from '../Icon'
import { supabase } from '../../supabaseClient'
import { fetchAllRows } from '../../utils/fetchAllRows'
import { useBranch } from '../../context/BranchContext'
import { useAuth } from '../../context/AuthContext'
import { accountingDayBucket, calendarMonthOptions, currentMonthKey, formatShortDate, schoolYearOptions, schoolYearStartOfMonth } from './monthUtils'
import { fetchRegistrationFeeRefunds } from './registrationFeesApi'
import { fetchTeacherSalaries } from './salariesApi'
import { fetchTeacherAdvances, indexAdvances } from './advancesApi'
import TeacherAdvancesPanel from './TeacherAdvancesPanel'
import './ExpensesPage.css'

const formatAmount = (amount) => `${Number(amount || 0).toLocaleString('fr-FR')} DH`

const TYPE_LABELS = { Auto: 'Auto', Manuel: 'Manuel', recurring_fixed: 'Fixe récurrente' }

// La paie ne regarde que la direction : un secrétaire gère les charges du
// centre sans jamais voir ce que gagnent les professeurs, fixe ou pourcentage.
const SALARY_ROLES = ['super_admin', 'admin', 'director']

// Les trois pages de la section Charges. Achats : la permission « Charges ».
// Avances : la direction, ou le compte à qui l'administrateur a donné
// « Avances des profs » (Utilisateurs). Salaires : la direction seule.
const TABS = [
  { key: 'achats', label: 'Achats' },
  { key: 'avances', label: 'Avances des profs' },
  { key: 'salaires', label: 'Salaires' },
]

// Onglet Avances : les avances et la liste des professeurs (le formulaire ne
// propose que les actifs). Ne lève jamais : une erreur est rendue dans `error`.
async function fetchAdvancesData() {
  try {
    const [{ advances, missingTable }, teachersRes] = await Promise.all([
      fetchTeacherAdvances(),
      supabase.from('teachers').select('id, first_name, last_name, status').order('last_name'),
    ])
    if (teachersRes.error) throw new Error(teachersRes.error.message)
    // Les professeurs partis gardent leur nom sur leurs anciennes avances.
    const teachers = (teachersRes.data || [])
      .map((t) => ({ id: t.id, name: `${t.first_name} ${t.last_name}`.trim(), active: t.status === 'active' }))
    return { advances, missingTable, teachers, error: null }
  } catch (err) {
    return { advances: [], missingTable: false, teachers: [], error: err.message }
  }
}

function defaultFilters() {
  const key = currentMonthKey()
  return {
    month: String(Number(key.slice(5, 7))),
    year: String(schoolYearStartOfMonth(key)),
  }
}

export default function ExpensesPage() {
  const { selectedBranch } = useBranch()
  const { role, permissions } = useAuth()
  const canSeeSalaries = SALARY_ROLES.includes(role)
  const canSeeAdvances = canSeeSalaries || permissions.includes('teacher_advances')
  const canSeePurchases = permissions.includes('expenses')
  // L'onglet vit dans l'URL (?onglet=avances) : un rechargement ou un lien
  // ramène sur la même page.
  const [searchParams, setSearchParams] = useSearchParams()
  const allowedTabKeys = [canSeePurchases && 'achats', canSeeAdvances && 'avances', canSeeSalaries && 'salaires']
  const visibleTabs = TABS.filter((t) => allowedTabKeys.includes(t.key))
  // Sans la permission « Charges », la page s'ouvre sur les avances.
  const defaultTab = visibleTabs[0]?.key || 'achats'
  const tab = visibleTabs.some((t) => t.key === searchParams.get('onglet')) ? searchParams.get('onglet') : defaultTab
  const setTab = (key) => setSearchParams(key === defaultTab ? {} : { onglet: key }, { replace: true })
  // Dans « Achats » : les charges saisies, ou les modèles de charges fixes.
  const [achatsView, setAchatsView] = useState('charges')
  const [expenses, setExpenses] = useState([])
  const [advances, setAdvances] = useState([])
  const [advancesMissing, setAdvancesMissing] = useState(false)
  const [teachers, setTeachers] = useState([])
  // Salaires déjà validés (« professeur:mois ») : signalés dans l'onglet
  // Avances, sans leur montant — visible donc aussi hors de la direction.
  const [validatedSalaryKeys, setValidatedSalaryKeys] = useState(() => new Set())
  const [recurringCharges, setRecurringCharges] = useState([])
  // Remboursements de frais d'inscription : affichés dans les Achats comme
  // historique, avec leur commentaire et leur date. Ils sont déjà déduits de
  // la caisse (et du résultat) : ils ne comptent PAS dans les totaux ici.
  const [refundNotes, setRefundNotes] = useState([])
  const [branches, setBranches] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState(null)
  const [recurringForm, setRecurringForm] = useState(null)
  const initialFilters = useMemo(() => defaultFilters(), [])
  const [filterMonth, setFilterMonth] = useState(initialFilters.month)
  const [filterYear, setFilterYear] = useState(initialFilters.year)
  const monthOptions = useMemo(() => calendarMonthOptions(), [])
  const yearOptions = useMemo(() => schoolYearOptions(), [])

  const branchFilter = selectedBranch && selectedBranch !== 'all' ? selectedBranch : null

  // Mois sur lequel porte la paie affichée : celui du filtre, ou le mois réel
  // quand aucun mois n'est filtré. Un salaire au pourcentage se recalcule mois
  // par mois, il ne peut donc pas rester collé au mois en cours.
  const salaryMonth = useMemo(() => {
    const monthNumber = Number(filterMonth)
    const yearStart = Number(filterYear)
    if (!monthNumber || !yearStart) return currentMonthKey()
    // L'année scolaire démarre en septembre : janvier–août tombent l'année civile suivante.
    const calendarYear = yearStart + (monthNumber < 9 ? 1 : 0)
    return `${calendarYear}-${String(monthNumber).padStart(2, '0')}-01`
  }, [filterMonth, filterYear])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    // Rattrape les mois manquants des charges fixes (loyer, wifi…) avant de
    // lire la table : une charge récurrente doit réapparaître chaque mois, et
    // rien côté serveur ne la génère — pg_cron n'est pas activé.
    const { error: recurringError } = await supabase.rpc('generate_recurring_charges')
    if (recurringError) console.error(recurringError)
    // Les charges s'accumulent mois après mois : lues par pages pour ne pas
    // être tronquées à 1000 lignes (voir fetchAllRows).
    const expensesQuery = () => {
      const query = supabase.from('expenses').select('*').order('charge_date', { ascending: false }).order('id')
      return branchFilter ? query.eq('branch_id', branchFilter) : query
    }
    let recurringQuery = supabase.from('recurring_charges').select('*').order('created_at', { ascending: false })
    if (branchFilter) {
      recurringQuery = recurringQuery.eq('branch_id', branchFilter)
    }
    const [branchesRes, expensesRes, recurringRes, paidSalariesRes, refunds] = await Promise.all([
      supabase.from('branches').select('id, name').order('name'),
      fetchAllRows(expensesQuery),
      recurringQuery,
      fetchAllRows(() => supabase.from('teacher_salaries').select('teacher_id, month').eq('status', 'paid').order('teacher_id').order('month')),
      fetchRegistrationFeeRefunds().catch((refundError) => {
        console.error(refundError)
        return []
      }),
    ])
    const loadError = [branchesRes.error, expensesRes.error, recurringRes.error, paidSalariesRes.error].find(Boolean)
    if (loadError) {
      setError(`Impossible de charger les charges : ${loadError.message}`)
      setLoading(false)
      return
    }
    const branchMap = Object.fromEntries((branchesRes.data || []).map((b) => [b.id, b.name]))
    setBranches(branchesRes.data || [])
    setRefundNotes(
      refunds
        .filter((refund) => !branchFilter || refund.branchId === branchFilter)
        .map((refund) => ({
          id: `refund-${refund.id}`,
          title: `Remboursement frais d'inscription — ${refund.studentName}`,
          comment: refund.comment,
          amount: refund.amount,
          charge_date: accountingDayBucket(refund.refunded_at),
          branch: branchMap[refund.branchId] || '—',
          isRefund: true,
        }))
    )
    setRecurringCharges((recurringRes.data || []).map((r) => ({ ...r, branch: branchMap[r.branch_id] || '—' })))

    const rows = expensesRes.data || []
    const persisted = rows.map((e) => ({
      id: e.id,
      title: e.title,
      amount: Number(e.amount),
      month: e.month,
      charge_date: e.charge_date || e.month,
      branch: branchMap[e.branch_id] || '—',
      branch_id: e.branch_id,
      teacher_id: e.teacher_id,
      recurring_charge_id: e.recurring_charge_id,
      type: e.type,
      // Une charge rattachée à un professeur est un salaire validé : son
      // montant a été figé ce jour-là et fait foi pour ce mois.
      isSalary: Boolean(e.teacher_id),
    }))

    setValidatedSalaryKeys(
      // Lu dans teacher_salaries : les charges, elles, sont filtrées par succursale.
      new Set((paidSalariesRes.data || []).map((s) => `${s.teacher_id}:${String(s.month).slice(0, 10)}`))
    )

    if (canSeeAdvances) {
      const advancesData = await fetchAdvancesData()
      setAdvances(advancesData.advances)
      setAdvancesMissing(advancesData.missingTable)
      setTeachers(advancesData.teachers)
      if (advancesData.error) setError(`Impossible de charger les avances : ${advancesData.error}`)
    }

    // Salaires du mois consulté qui restent à valider — le fixe comme le
    // pourcentage. Le pourcentage est recalculé à chaque ouverture de la page :
    // une inscription ou une désactivation en fin de mois le fait bouger.
    let pending = []
    if (canSeeSalaries) {
      try {
        const { teachers } = await fetchTeacherSalaries({ month: salaryMonth })
        const alreadyValidated = new Set(
          rows.filter((e) => e.teacher_id && e.month === salaryMonth).map((e) => e.teacher_id)
        )
        pending = teachers
          .filter((t) => !t.validated && !alreadyValidated.has(t.id) && t.amount > 0)
          .map((t) => ({
            id: `auto-${t.id}`,
            title: `Salaire ${t.paymentType === 'fixe' ? 'fixe' : 'pourcentage'} – ${t.name}`,
            amount: t.amount,
            month: salaryMonth,
            charge_date: salaryMonth,
            branch: branchMap[t.branch_id] || '—',
            branch_id: t.branch_id,
            teacher_id: t.id,
            type: 'Auto',
            isSalary: true,
            pending: true,
          }))
      } catch (salaryError) {
        setError(`Charges affichées sans les salaires en attente : ${salaryError.message}`)
      }
    }

    setExpenses(canSeeSalaries ? [...pending, ...persisted] : persisted.filter((item) => !item.isSalary))
    setLoading(false)
  }, [branchFilter, canSeeSalaries, canSeeAdvances, salaryMonth])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      await load()
      if (cancelled) return
    }
    run()
    return () => { cancelled = true }
  }, [load])

  // Même règle de période pour les trois onglets : mois choisi, et année
  // scolaire (septembre → août).
  const inSelectedPeriod = useCallback((date) => {
    if (!date) return true
    if (filterMonth && Number(date.slice(5, 7)) !== Number(filterMonth)) return false
    if (filterYear) {
      const yearStart = Number(filterYear)
      const schoolStart = `${yearStart}-09-01`
      const schoolEnd = `${yearStart + 1}-08-31`
      if (date < schoolStart || date > schoolEnd) return false
    }
    return true
  }, [filterMonth, filterYear])

  const filteredExpenses = useMemo(
    () => expenses.filter((item) => inSelectedPeriod(item.charge_date)),
    [expenses, inSelectedPeriod]
  )
  const purchases = useMemo(() => filteredExpenses.filter((item) => !item.isSalary), [filteredExpenses])
  // Achats + remboursements de la période, du plus récent au plus ancien.
  const purchaseRows = useMemo(
    () =>
      [...purchases, ...refundNotes.filter((note) => inSelectedPeriod(note.charge_date))].sort((a, b) =>
        String(b.charge_date || '').localeCompare(String(a.charge_date || ''))
      ),
    [purchases, refundNotes, inSelectedPeriod]
  )
  const salaryCharges = useMemo(() => filteredExpenses.filter((item) => item.isSalary), [filteredExpenses])
  // Une avance se range au mois de salaire dont elle est déduite.
  const filteredAdvances = useMemo(
    () => advances.filter((advance) => inSelectedPeriod(String(advance.month || '').slice(0, 10))),
    [advances, inSelectedPeriod]
  )
  const advancesIndex = useMemo(() => indexAdvances(advances), [advances])
  const advancesFor = (teacherId, month) =>
    (advancesIndex[teacherId]?.[String(month || '').slice(0, 7)] || []).reduce((sum, a) => sum + a.amount, 0)
  const sumOf = (items) => items.reduce((sum, item) => sum + item.amount, 0)
  const stats = {
    achats: [
      { label: 'Total des achats', value: formatAmount(sumOf(purchases)), icon: <ShoppingCart size={22} />, tone: 'red' },
      { label: 'Achats manuels', value: formatAmount(sumOf(purchases.filter((i) => i.type !== 'recurring_fixed'))), icon: <Hand size={22} /> },
      { label: 'Charges fixes récurrentes', value: formatAmount(sumOf(purchases.filter((i) => i.type === 'recurring_fixed'))), icon: <Repeat size={22} /> },
    ],
    avances: [
      { label: 'Total des avances', value: formatAmount(sumOf(filteredAdvances)), icon: <HandCoins size={22} />, tone: 'red' },
      { label: "Nombre d'avances", value: filteredAdvances.length, icon: <Coins size={22} /> },
      { label: 'Professeurs concernés', value: new Set(filteredAdvances.map((a) => a.teacher_id)).size, icon: <Users size={22} /> },
    ],
    salaires: [
      { label: 'Masse salariale', value: formatAmount(sumOf(salaryCharges)), icon: <Wallet size={22} />, tone: 'red' },
      { label: 'Salaires validés', value: formatAmount(sumOf(salaryCharges.filter((i) => !i.pending))), icon: <Coins size={22} /> },
      { label: 'Salaires en attente', value: formatAmount(sumOf(salaryCharges.filter((i) => i.pending))), icon: <Clock size={22} /> },
    ],
  }[tab]

  const update = (field) => (event) => setForm((current) => ({ ...current, [field]: event.target.value }))

  const save = async () => {
    if (!form.title.trim() || !Number(form.amount) || !form.charge_date) return
    setSaving(true)
    setError(null)
    const isAuto = form.type === 'Auto'
    // Un salaire garde son mois de paie : celui d'octobre, validé en novembre,
    // porte une date de novembre et écrasait sinon le bulletin de novembre.
    const monthKey = form.teacher_id && form.month
      ? String(form.month).slice(0, 10)
      : `${form.charge_date.slice(0, 7)}-01`
    const basePayload = {
      title: form.title.trim(),
      amount: Number(form.amount),
      month: monthKey,
      charge_date: form.charge_date,
      branch_id: form.branch_id || null,
      ...(form.teacher_id ? { teacher_id: form.teacher_id } : {}),
    }
    try {
      if (form.id) {
        const { error: updateError } = await supabase.from('expenses').update({ ...basePayload, type: isAuto ? 'Auto' : form.type }).eq('id', form.id)
        if (updateError) throw updateError
      if (isAuto && form.teacher_id) {
          const { error: salaryError } = await supabase.from('teacher_salaries').upsert(
          { teacher_id: form.teacher_id, month: monthKey, amount: basePayload.amount, status: 'paid' },
          { onConflict: 'teacher_id,month' }
        )
          if (salaryError) throw salaryError
        }
      } else if (form.recurring) {
        const { error: templateError } = await supabase
          .from('recurring_charges')
          .insert({
            label: form.title.trim(),
            amount: Number(form.amount),
            branch_id: form.branch_id || null,
            day_of_month: Number(form.charge_date.slice(8, 10)),
            status: 'active',
          })
        if (templateError) throw templateError
        // La charge du mois est produite par le générateur, pas ici : il est
        // seul à savoir quels mois restent à créer, et évite ainsi le doublon.
        const { error: generateError } = await supabase.rpc('generate_recurring_charges')
        if (generateError) throw generateError
      } else {
        const { error: insertError } = await supabase.from('expenses').insert({ ...basePayload, type: 'Manuel' })
        if (insertError) throw insertError
      }
      setForm(null)
      await load()
    } catch (saveError) {
      setError(`Impossible d'enregistrer la charge : ${saveError.message || 'erreur inconnue'}`)
    } finally {
      setSaving(false)
    }
  }

  const remove = async (id) => {
    const item = expenses.find((i) => i.id === id)
    if (!item) return
    const message = item.type === 'Auto'
      ? `Cette charge automatique « ${item.title} » sera supprimée et le salaire repassera en attente. Continuer ?`
      : `Supprimer la charge « ${item.title} » ?`
    if (!window.confirm(message)) return
    await supabase.from('expenses').delete().eq('id', id)
    if (item.type === 'Auto' && item.teacher_id) {
      await supabase.from('teacher_salaries').update({ status: 'pending' }).eq('teacher_id', item.teacher_id).eq('month', item.month)
    }
    load()
  }

  const openAdd = () =>
    setForm({
      title: '',
      amount: '',
      charge_date: new Date().toISOString().slice(0, 10),
      branch_id: branchFilter || branches[0]?.id || '',
      recurring: false,
    })

  const openAddRecurring = () =>
    setForm({
      title: '',
      amount: '',
      charge_date: new Date().toISOString().slice(0, 10),
      branch_id: branchFilter || branches[0]?.id || '',
      recurring: true,
    })

  const saveRecurring = async () => {
    if (!recurringForm.label.trim() || !Number(recurringForm.amount)) return
    setSaving(true)
    const payload = {
      label: recurringForm.label.trim(),
      amount: Number(recurringForm.amount),
      day_of_month: Math.min(28, Math.max(1, Number(recurringForm.day_of_month) || 1)),
      branch_id: recurringForm.branch_id || null,
      status: recurringForm.status,
    }
    await supabase.from('recurring_charges').update(payload).eq('id', recurringForm.id)
    setSaving(false)
    setRecurringForm(null)
    load()
  }

  const toggleRecurringStatus = async (item) => {
    const nextStatus = item.status === 'active' ? 'inactive' : 'active'
    const payload = { status: nextStatus }
    if (nextStatus === 'active') {
      // Une charge qu'on réactive repart du mois en cours : les mois pendant
      // lesquels elle était suspendue n'ont pas à être facturés après coup.
      const now = new Date()
      const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1)
      payload.generated_through = `${previousMonth.getFullYear()}-${String(previousMonth.getMonth() + 1).padStart(2, '0')}-01`
    }
    await supabase.from('recurring_charges').update(payload).eq('id', item.id)
    load()
  }

  const periodFilters = (
    <div className="expense-filters">
      <label className="expense-month">
        <span>Mois</span>
        <select value={filterMonth} onChange={(event) => setFilterMonth(event.target.value)}>
          <option value="">Tous les mois</option>
          {monthOptions.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
      </label>
      <label className="expense-month">
        <span>Année</span>
        <select value={filterYear} onChange={(event) => setFilterYear(event.target.value)}>
          <option value="">Toutes les années</option>
          {yearOptions.map((y) => (
            <option key={y.value} value={y.value}>{y.label}</option>
          ))}
        </select>
      </label>
    </div>
  )

  // Un salaire en attente est calculé à la volée : rien à modifier ni supprimer.
  const rowActions = (item) => (
    <div className="expense-row-actions">
      {!String(item.id).startsWith('auto-') && (
        <>
          <button
            title="Modifier"
            aria-label={`Modifier ${item.title}`}
            onClick={() => setForm({ ...item, charge_date: item.charge_date, amount: String(item.amount) })}
          >
            <Icon name="edit" />
          </button>
          <button className="delete-expense" title="Supprimer" aria-label={`Supprimer ${item.title}`} onClick={() => remove(item.id)}>
            <Icon name="delete" />
          </button>
        </>
      )}
    </div>
  )

  return (
    <div className="expenses-page">
      <Header />
      <main className="expenses-content">
        <div className="fees-heading">
          <h1>Comptabilité</h1>
          <p>Gestion financière du centre.</p>
        </div>
        <nav className="accounting-tabs">
          <Link to="/accounting/fees">Frais de scolarité</Link>
          <Link to="/accounting/registration-fees">Frais d'inscription</Link>
          <Link to="/accounting/formations">Frais de formation</Link>
          <Link to="/accounting/delinquencies">Retards & Impayés</Link>
          <Link to="/accounting/salaries">Salaires Profs</Link>
          <Link className="active" to="/accounting/expenses">Charges</Link>
          <Link to="/accounting/profit">Bénéfice net</Link>
        </nav>
        {error && <p className="expenses-error" role="alert">{error}</p>}
        <nav className="expenses-subtabs expenses-pages" aria-label="Pages des charges">
          {visibleTabs.map((t) => (
            <button key={t.key} className={tab === t.key ? 'active' : ''} onClick={() => setTab(t.key)}>
              {t.label}
            </button>
          ))}
        </nav>

        <section className="expense-stats">
          {stats.map((stat) => (
            <article key={stat.label}>
              <span>{stat.label}</span>
              <strong>{stat.value}</strong>
              <i className={stat.tone || ''}>{stat.icon}</i>
            </article>
          ))}
        </section>

        {tab === 'achats' && (
          <nav className="expenses-subtabs">
            <button className={achatsView === 'charges' ? 'active' : ''} onClick={() => setAchatsView('charges')}>Achats</button>
            <button className={achatsView === 'recurring' ? 'active' : ''} onClick={() => setAchatsView('recurring')}>Charges fixes récurrentes</button>
          </nav>
        )}

        {tab === 'achats' && achatsView === 'charges' && (
          <>
            <div className="expenses-actions">
              {periodFilters}
              <button onClick={openAdd}>＋ &nbsp; Ajouter un achat</button>
            </div>
            <section className="expenses-table-wrap">
              <table className="expenses-table">
                <thead>
                  <tr>
                    <th>Intitulé</th>
                    <th>Montant</th>
                    <th>Date</th>
                    <th>Succursale</th>
                    <th>Type</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={6} className="expense-empty">Chargement des achats...</td>
                    </tr>
                  ) : purchaseRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="expense-empty">Aucun achat enregistré sur cette période.</td>
                    </tr>
                  ) : (
                    purchaseRows.map((item) => item.isRefund ? (
                      <tr key={item.id} className="expense-refund-note">
                        <td>
                          <b>{item.title}</b>
                          {item.comment && <small>{item.comment}</small>}
                        </td>
                        <td>{formatAmount(item.amount)}</td>
                        <td>{formatShortDate(item.charge_date)}</td>
                        <td>{item.branch}</td>
                        <td><span className="expense-type refund">Remboursement</span></td>
                        <td><small>Déjà déduit de la caisse — non compté ici</small></td>
                      </tr>
                    ) : (
                      <tr key={item.id}>
                        <td><b>{item.title}</b></td>
                        <td>{formatAmount(item.amount)}</td>
                        <td>{formatShortDate(item.charge_date)}</td>
                        <td>{item.branch}</td>
                        <td>
                          <span className={`expense-type ${item.type === 'recurring_fixed' ? 'recurring' : ''}`}>
                            {TYPE_LABELS[item.type] || item.type}
                          </span>
                        </td>
                        <td>{rowActions(item)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </section>
          </>
        )}

        {tab === 'achats' && achatsView === 'recurring' && (
          <>
            <div className="expenses-actions">
              <button onClick={openAddRecurring}>＋ &nbsp; Ajouter une charge fixe récurrente</button>
            </div>
            <section className="expenses-table-wrap">
              <table className="expenses-table">
                <thead>
                  <tr>
                    <th>Intitulé</th>
                    <th>Montant</th>
                    <th>Jour du mois</th>
                    <th>Succursale</th>
                    <th>Statut</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={6} className="expense-empty">Chargement...</td>
                    </tr>
                  ) : recurringCharges.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="expense-empty">Aucune charge fixe récurrente. Ajoutez-en une pour qu'elle se recrée chaque mois automatiquement.</td>
                    </tr>
                  ) : (
                    recurringCharges.map((item) => (
                      <tr key={item.id}>
                        <td><b>{item.label}</b></td>
                        <td>{formatAmount(item.amount)}</td>
                        <td>Le {item.day_of_month}</td>
                        <td>{item.branch}</td>
                        <td>
                          <span className={item.status === 'active' ? 'recurring-status active' : 'recurring-status'}>
                            {item.status === 'active' ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td>
                          <div className="expense-row-actions">
                            <button
                              title="Modifier"
                              aria-label={`Modifier ${item.label}`}
                              onClick={() => setRecurringForm({ ...item, amount: String(item.amount) })}
                            >
                              <Icon name="edit" />
                            </button>
                            <button
                              title={item.status === 'active' ? 'Désactiver' : 'Activer'}
                              aria-label={item.status === 'active' ? `Désactiver ${item.label}` : `Activer ${item.label}`}
                              onClick={() => toggleRecurringStatus(item)}
                            >
                              <Icon name={item.status === 'active' ? 'ban' : 'power'} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </section>
          </>
        )}

        {tab === 'avances' && (
          <TeacherAdvancesPanel
            advances={filteredAdvances}
            teachers={teachers}
            missingTable={advancesMissing}
            loading={loading}
            validatedSalaryKeys={validatedSalaryKeys}
            schoolYearStart={filterYear}
            toolbar={periodFilters}
            onChanged={load}
          />
        )}

        {tab === 'salaires' && (
          <>
            <div className="expenses-actions">
              {periodFilters}
              <Link className="expenses-link" to="/accounting/salaries">Valider les salaires →</Link>
            </div>
            <section className="expenses-table-wrap">
              <table className="expenses-table">
                <thead>
                  <tr>
                    <th>Intitulé</th>
                    <th>Salaire</th>
                    <th>Avances</th>
                    <th>Net à verser</th>
                    <th>Date</th>
                    <th>Statut</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={7} className="expense-empty">Chargement des salaires...</td>
                    </tr>
                  ) : salaryCharges.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="expense-empty">Aucun salaire sur cette période.</td>
                    </tr>
                  ) : (
                    salaryCharges.map((item) => {
                      const advanced = advancesFor(item.teacher_id, item.month)
                      return (
                        <tr key={item.id}>
                          <td><b>{item.title}</b></td>
                          <td>{formatAmount(item.amount)}</td>
                          <td>{advanced > 0 ? <span className="expense-advance">− {formatAmount(advanced)}</span> : '—'}</td>
                          <td><b>{formatAmount(item.amount - advanced)}</b></td>
                          <td>{formatShortDate(item.charge_date)}</td>
                          <td>
                            {item.pending ? (
                              <span
                                className="expense-pending"
                                title="Salaire pas encore validé. Un salaire au pourcentage évolue jusqu'à la fin du mois, au fil des inscriptions et des désactivations."
                              >
                                En attente
                              </span>
                            ) : (
                              <span className="expense-type auto">Validé</span>
                            )}
                          </td>
                          <td>{rowActions(item)}</td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </section>
          </>
        )}
      </main>
      {form && (
        <div className="expense-overlay" onMouseDown={() => setForm(null)}>
          <section className="expense-modal" onMouseDown={(event) => event.stopPropagation()}>
            <button className="expense-close" onClick={() => setForm(null)}>×</button>
            <h2>{form.id ? (form.isSalary ? 'Modifier le salaire' : 'Modifier l’achat') : form.recurring ? 'Ajouter une charge fixe récurrente' : 'Ajouter un achat'}</h2>
            <label>
              Intitulé
              <input value={form.title} onChange={update('title')} autoFocus placeholder="ex : Loyer" />
            </label>
            <label>
              Montant (DH)
              <input type="number" min="0" value={form.amount} onChange={update('amount')} />
            </label>
            <label>
              Date
              <input type="date" value={form.charge_date} onChange={update('charge_date')} />
            </label>
            <label>
              Succursale
              <select value={form.branch_id} onChange={update('branch_id')}>
                <option value="">— Aucune —</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>{branch.name}</option>
                ))}
              </select>
            </label>
            {!form.id && form.type !== 'Auto' && (
              <label className="expense-recurring-toggle">
                <input type="checkbox" checked={form.recurring} onChange={(e) => setForm((f) => ({ ...f, recurring: e.target.checked }))} />
                <span>Charge fixe récurrente <small>(se recrée automatiquement chaque mois avec le même montant)</small></span>
              </label>
            )}
            <footer>
              <button onClick={() => setForm(null)}>Annuler</button>
              <button onClick={save} disabled={saving}>
                {saving ? 'Enregistrement…' : 'Enregistrer'}
              </button>
            </footer>
          </section>
        </div>
      )}
      {recurringForm && (
        <div className="expense-overlay" onMouseDown={() => setRecurringForm(null)}>
          <section className="expense-modal" onMouseDown={(event) => event.stopPropagation()}>
            <button className="expense-close" onClick={() => setRecurringForm(null)}>×</button>
            <h2>Modifier la charge fixe récurrente</h2>
            <label>
              Intitulé
              <input value={recurringForm.label} onChange={(e) => setRecurringForm((f) => ({ ...f, label: e.target.value }))} autoFocus />
            </label>
            <label>
              Montant (DH)
              <input type="number" min="0" value={recurringForm.amount} onChange={(e) => setRecurringForm((f) => ({ ...f, amount: e.target.value }))} />
            </label>
            <label>
              Jour du mois
              <input
                type="number"
                min="1"
                max="28"
                value={recurringForm.day_of_month}
                onChange={(e) => setRecurringForm((f) => ({ ...f, day_of_month: e.target.value }))}
              />
            </label>
            <label>
              Succursale
              <select value={recurringForm.branch_id || ''} onChange={(e) => setRecurringForm((f) => ({ ...f, branch_id: e.target.value }))}>
                <option value="">— Aucune —</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>{branch.name}</option>
                ))}
              </select>
            </label>
            <label className="expense-recurring-toggle">
              <input
                type="checkbox"
                checked={recurringForm.status === 'active'}
                onChange={(e) => setRecurringForm((f) => ({ ...f, status: e.target.checked ? 'active' : 'inactive' }))}
              />
              <span>Charge active <small>(désactivez pour arrêter les recréations futures, ex : fin de contrat)</small></span>
            </label>
            <footer>
              <button onClick={() => setRecurringForm(null)}>Annuler</button>
              <button onClick={saveRecurring} disabled={saving}>
                {saving ? 'Enregistrement…' : 'Enregistrer'}
              </button>
            </footer>
          </section>
        </div>
      )}
    </div>
  )
}
