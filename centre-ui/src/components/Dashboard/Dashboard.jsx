import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Icon from '../Icon'
import Header from '../shared/Header'
import { MenuSelect } from '../shared/Menu'
import { useAuth } from '../../context/AuthContext'
import { useBranch } from '../../context/BranchContext'
import { supabase } from '../../supabaseClient'
import { buildDebtors } from '../Accounting/delinquenciesApi'
import { fetchFeesData, subscribeFeesCache } from '../Accounting/feesApi'
import { academicYearStart, currentMonthKey, monthLabelOf } from '../Accounting/monthUtils'
import { fetchFormationFeesData } from '../Formations/formationsApi'
import { fetchRegistrationFeeRevenue } from '../Accounting/registrationFeesApi'
import { fetchProfitData, monthProfit, salaryRowsOf } from '../Accounting/profitApi'
import { COMMON, cycleByStudentOf, cycleRowsOf, FORMATIONS, segmentOfPayment } from '../Accounting/cycleSummary'
import {
  formationCashPayments, formationMonthSummary, profitOf, receivedIn, registrationCashOf, tuitionCashPayments, tuitionMonthSummary,
} from '../Accounting/revenueSummary'
import CycleTable from './CycleTable'
import './Dashboard.css'

const MONTHS_SHORT = ['Sept', 'Oct', 'Nov', 'Déc', 'Janv', 'Févr', 'Mars', 'Avr', 'Mai', 'Juin', 'Juil', 'Août']
const MONTH_NAMES = [
  'Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
  'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre',
]

const schoolYears = [
  `${academicYearStart() - 1}-${academicYearStart()}`,
  `${academicYearStart()}-${academicYearStart() + 1}`,
  `${academicYearStart() + 1}-${academicYearStart() + 2}`,
]

const monthsForYear = (startYear) => {
  const months = []
  for (let i = 0; i < 12; i += 1) {
    const monthNum = ((i + 8) % 12) + 1
    const year = startYear + (i >= 4 ? 1 : 0)
    months.push({
      key: `${year}-${String(monthNum).padStart(2, '0')}-01`,
      label: `${MONTH_NAMES[monthNum - 1]} ${year}`,
      short: MONTHS_SHORT[i],
    })
  }
  return months
}

const fmtDH = (value) => `${Math.round(Number(value) || 0).toLocaleString('fr-FR')} DH`
const signedDH = (value) => `${Number(value) < 0 ? '−' : ''}${fmtDH(Math.abs(value))}`

function niceStep(rough) {
  if (!rough || rough <= 0) return 1
  const pow = 10 ** Math.floor(Math.log10(rough))
  const n = rough / pow
  const factor = n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10
  return factor * pow
}

// Paiements d'un cycle (ou des formations) ; tous si aucun n'est choisi.
const inCycle = (payments, cycleId, cycleByStudent) =>
  cycleId ? payments.filter((payment) => segmentOfPayment(payment, cycleByStudent) === cycleId) : payments

/** Courbe lissée (Catmull-Rom convertie en courbes de Bézier). */
function smoothPath(points) {
  if (!points.length) return ''
  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[Math.min(points.length - 1, i + 2)]
    const c1x = p1.x + (p2.x - p0.x) / 6
    const c1y = p1.y + (p2.y - p0.y) / 6
    const c2x = p2.x - (p3.x - p1.x) / 6
    const c2y = p2.y - (p3.y - p1.y) / 6
    d += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`
  }
  return d
}

function StatCard({ title, value, note, tone, icon, negative }) {
  return (
    <article className={`stat-card tone-${tone}`}>
      <div className="stat-card__header">
        <span>{title}</span>
        <span className="stat-card__badge" aria-hidden="true"><Icon name={icon} /></span>
      </div>
      <strong className={negative ? 'db-kpi-value db-kpi-value--negative' : 'db-kpi-value'}>{value}</strong>
      <p className="db-kpi-note">{note}</p>
    </article>
  )
}

function RevenueLineChart({ series }) {
  const W = 760
  const H = 280
  const L = 58
  const R = W - 24
  const T = 18
  const B = H - 36

  const values = series.map((entry) => Number(entry.value) || 0)
  // L'échelle monte jusqu'à couvrir la plus grande valeur : à quatre graduations
  // fixes, la courbe pouvait sortir du cadre.
  const highest = Math.max(1, ...values)
  const step = niceStep(highest / 4)
  const steps = Math.max(4, Math.ceil(highest / step))
  const MAX = step * steps
  const ticks = Array.from({ length: steps + 1 }, (_, index) => step * index)

  const yFor = (value) => B - (value / MAX) * (B - T)
  const xFor = (index) => (series.length === 1 ? (L + R) / 2 : L + (index / (series.length - 1)) * (R - L))

  const points = series.map((entry, index) => ({ ...entry, x: xFor(index), y: yFor(values[index]) }))
  const lineD = smoothPath(points)
  const last = points[points.length - 1]
  const first = points[0]
  const areaD = `${lineD} L ${last.x.toFixed(2)} ${B} L ${first.x.toFixed(2)} ${B} Z`

  return (
    <svg className="chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Évolution des encaissements">
      <defs>
        <linearGradient id="dbAreaGradient" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#3b63f0" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#3b63f0" stopOpacity="0.02" />
        </linearGradient>
      </defs>

      {ticks.map((tick) => (
        <g key={tick}>
          <line className="chart-grid" x1={L} x2={R} y1={yFor(tick)} y2={yFor(tick)} />
          <text className="chart-tick" x={L - 10} y={yFor(tick)} textAnchor="end" dominantBaseline="middle">
            {tick.toLocaleString('fr-FR')}
          </text>
        </g>
      ))}
      <line className="chart-axis" x1={L} x2={R} y1={B} y2={B} />

      <path d={areaD} fill="url(#dbAreaGradient)" />
      <path className="chart-line" d={lineD} />

      {points.map((point) => (
        <g key={point.key}>
          <circle className="db-chart-dot" cx={point.x} cy={point.y} r="4" />
          <circle className="chart-hit" cx={point.x} cy={point.y} r="15">
            <title>{`${point.label} — ${fmtDH(point.value)}`}</title>
          </circle>
        </g>
      ))}

      {points.map((point) => (
        <text key={`label-${point.key}`} className="chart-label" x={point.x} y={B + 22} textAnchor="middle">
          {point.label}
        </text>
      ))}
    </svg>
  )
}

function BranchBarChart({ items }) {
  const W = 400
  const H = 250
  const L = 42
  const R = W - 12
  const T = 20
  const B = H - 42

  if (!items.length) {
    return <div className="db-empty">Aucune donnée de rentabilité pour ce mois.</div>
  }

  // Un cycle choisi : les charges d'une succursale n'ont pas de cycle, seul le CA
  // a un sens (net absent).
  const withNet = items.every((item) => item.net != null)
  const maxAbs = Math.max(1, ...items.flatMap((item) => [Math.abs(item.revenue), Math.abs(item.net || 0)]))
  const scale = (B - T) / (2 * maxAbs)
  const zeroY = (T + B) / 2
  const slotW = (R - L) / items.length
  const barW = Math.max(6, Math.min(30, slotW * 0.28))

  const shortName = (name) => {
    const cleaned = String(name).replace(/^Center\s+/i, '')
    return cleaned.length > 13 ? `${cleaned.slice(0, 12)}…` : cleaned
  }

  return (
    <div className="db-bars-wrap">
      <svg className="chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Rentabilité par succursale">
        <line className="chart-axis" x1={L} x2={R} y1={zeroY} y2={zeroY} />
        {items.map((item, index) => {
          const cx = L + slotW * index + slotW / 2
          const revenueH = item.revenue * scale
          const netH = item.net * scale
          const revenueY = zeroY - revenueH
          const netY = zeroY - netH
          return (
            <g key={item.id}>
              <rect
                className="db-bar db-bar--revenue"
                x={cx - barW - 2}
                y={Math.min(revenueY, zeroY)}
                width={barW}
                height={Math.abs(revenueH)}
                rx="4"
              >
                <title>{`${item.name} — CA ${fmtDH(item.revenue)}`}</title>
              </rect>
              {withNet && <rect
                className="db-bar db-bar--profit"
                x={cx + 2}
                y={Math.min(netY, zeroY)}
                width={barW}
                height={Math.abs(netH)}
                rx="4"
              >
                <title>{`${item.name} — Bénéfice ${signedDH(item.net)}`}</title>
              </rect>}
              <text className="chart-label" x={cx} y={B + 18} textAnchor="middle">{shortName(item.name)}</text>
            </g>
          )
        })}
      </svg>
      <div className="chart__legend">
        <span><i className="legend legend--revenue" />CA (revenus)</span>
        {withNet && <span><i className="legend legend--profit" />Bénéfice net</span>}
      </div>
    </div>
  )
}

export default function Dashboard() {
  const { profile } = useAuth()
  const { selectedBranch } = useBranch()
  const navigate = useNavigate()

  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [monthKey, setMonthKey] = useState(() => currentMonthKey())
  const [year, setYear] = useState(schoolYears[1])
  // Cycle affiché (ou « Formations ») ; vide = tout le centre.
  const [cycleFilter, setCycleFilter] = useState('')

  const branchFilter = selectedBranch && selectedBranch !== 'all' ? selectedBranch : null

  useEffect(() => {
    let cancelled = false

    const load = async () => {
      setLoading(true)
      setError('')

      // Un professeur n'appartient à aucune succursale : on charge tout le corps
      // enseignant, quelle que soit la succursale affichée.
      const teachersQuery = supabase.from('teachers').select('id, status, cycle_ids, cycle_rates')

      try {
        const feesRequest = fetchFeesData(branchFilter)
        const registrationRequest = fetchRegistrationFeeRevenue()
        const [tuitionFees, formationFees, registrationCash, teachersRes, profit] = await Promise.all([
          feesRequest,
          fetchFormationFeesData(branchFilter),
          registrationRequest,
          teachersQuery,
          fetchProfitData(branchFilter, {
            tuition: feesRequest.then((fees) => fees.cashPayments),
            registration: registrationRequest,
          }),
        ])
        if (cancelled) return
        if (teachersRes.error) throw new Error(teachersRes.error.message)

        setData({ tuitionFees, formationFees, registrationCash, profit, teachers: teachersRes.data || [] })
      } catch (err) {
        console.error(err)
        if (!cancelled) setError(err.message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    load()

    const unsubscribe = subscribeFeesCache(() => {
      if (!cancelled) setReload((count) => count + 1)
    })
    const onStorage = (event) => {
      if (event.key === 'fees_cache_version' && !cancelled) setReload((count) => count + 1)
    }
    window.addEventListener('storage', onStorage)
    const onFocus = () => setReload((count) => count + 1)
    window.addEventListener('focus', onFocus)

    return () => {
      cancelled = true
      unsubscribe()
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('focus', onFocus)
    }
  }, [reload, branchFilter])

  const students = useMemo(() => data?.tuitionFees.students || [], [data])
  const teachers = useMemo(() => data?.teachers || [], [data])

  const yearStart = Number(String(year).split('-')[0])
  const monthsFor = useMemo(() => monthsForYear(yearStart), [yearStart])
  const monthOptions = useMemo(() => monthsFor.map((m) => m.label), [monthsFor])

  const activeMonthKey = useMemo(
    () => (monthsFor.some((m) => m.key === monthKey) ? monthKey : monthsFor[0]?.key || monthKey),
    [monthsFor, monthKey]
  )

  const monthLabel = monthLabelOf(activeMonthKey)
  const activeCount = useMemo(() => students.filter((s) => s.active).length, [students])

  // Encaissements par origine. Mensualités + inscriptions « scolarité » = la page
  // Frais de scolarité ; formations + inscriptions « formation seule » = la page
  // Frais de formation. Mêmes fonctions que ces pages (voir revenueSummary).
  const cash = useMemo(() => {
    if (!data) return { tuition: [], formation: [], registration: [] }
    const registration = registrationCashOf(data.registrationCash, branchFilter)
    return {
      tuition: tuitionCashPayments(data.tuitionFees),
      formation: formationCashPayments(data.formationFees),
      registration: [...registration.tuition, ...registration.formation],
    }
  }, [data, branchFilter])
  const allCash = useMemo(() => [...cash.tuition, ...cash.formation, ...cash.registration], [cash])

  const salaryRows = useMemo(() => (data ? salaryRowsOf(data.profit, activeMonthKey) : []), [data, activeMonthKey])
  const cycleRows = useMemo(
    () =>
      data
        ? cycleRowsOf({
            fees: data.tuitionFees,
            formationFees: data.formationFees,
            cash: allCash,
            payments: data.profit.payments,
            salaryRows,
            teachers,
            monthKey: activeMonthKey,
          })
        : [],
    [data, allCash, salaryRows, teachers, activeMonthKey]
  )
  // Un cycle absent de la succursale ou du mois affichés : retour au centre.
  const cycleId = cycleRows.some((row) => row.id === cycleFilter) ? cycleFilter : ''
  const cycle = cycleId ? cycleRows.find((row) => row.id === cycleId) : null
  const cycleOptions = [{ value: '', label: 'Tous les cycles' }, ...cycleRows.map((row) => ({ value: row.id, label: row.name }))]

  const cycleByStudent = useMemo(() => (data ? cycleByStudentOf(data.tuitionFees) : {}), [data])
  const shownCash = useMemo(() => inCycle(allCash, cycleId, cycleByStudent), [allCash, cycleId, cycleByStudent])
  const cashOf = (list) => receivedIn(inCycle(list, cycleId, cycleByStudent), activeMonthKey)

  const due = useMemo(() => {
    if (!data) return { tuition: 0, formation: 0 }
    return {
      tuition: tuitionMonthSummary(data.tuitionFees, activeMonthKey).remaining,
      formation: formationMonthSummary(data.formationFees, activeMonthKey).remaining,
    }
  }, [data, activeMonthKey])

  // Les impayés sont calculés par buildDebtors, exactement comme sur la page
  // Retards & Impayés : même échéance (jour de paiement de l'élève), même jour
  // de grâce, mêmes matières restant dues. Les deux écrans doivent annoncer le
  // même nombre, sinon on ne sait plus lequel croire. Seules les mensualités
  // soldent un mois : les frais d'inscription n'y entrent pas.
  const debtors = useMemo(
    () => (data ? buildDebtors(data.tuitionFees.students, data.tuitionFees, undefined, undefined, data.formationFees) : []),
    [data]
  )

  // L'effectif enseignant est celui du centre : un professeur intervient dans
  // plusieurs succursales, le repartir entre elles n'aurait pas de sens.
  const teacherActive = useMemo(() => teachers.filter((t) => t.status === 'active').length, [teachers])

  // Même calcul que la page Bénéfice net. Sur une succursale précise la paie vaut
  // 0 : c'est une charge du centre, jamais imputée à une succursale.
  const profit = useMemo(
    () => (data ? monthProfit(data.profit, activeMonthKey, salaryRows) : { ca: 0, charges: 0, salaries: 0, net: 0 }),
    [data, activeMonthKey, salaryRows]
  )

  // Les mois à venir n'ont encore rien encaissé : les tracer ferait croire à une
  // chute. Une année entièrement à venir garde ses douze mois.
  const revenueSeries = useMemo(() => {
    const past = monthsFor.filter((m) => m.key <= currentMonthKey())
    return (past.length > 0 ? past : monthsFor).map((m) => ({ key: m.key, label: m.short, value: receivedIn(shownCash, m.key) }))
  }, [monthsFor, shownCash])

  const branchItems = useMemo(() => {
    if (!data) return []
    const source = { ...data.profit, payments: inCycle(data.profit.payments, cycleId, cycleByStudent) }
    return data.profit.activeBranches
      .map((branch) => {
        const totals = profitOf(source, activeMonthKey, [], branch.id)
        return { id: branch.id, name: branch.name, revenue: totals.ca, net: cycleId ? null : totals.net }
      })
      .filter((item) => item.revenue !== 0 || item.net)
  }, [data, activeMonthKey, cycleId, cycleByStudent])

  // Le badge de notifications comptait les mêmes débiteurs, mais à partir de la
  // liste polluée : il souffrait donc du même défaut que le KPI. Les deux lisent
  // désormais le même calcul.
  const notificationCount = debtors.length

  const greetingName = `${profile?.first_name || ''}`.trim() || 'Directeur'
  const subtitle = `${monthLabel} — Année scolaire ${year}${cycle ? ` — ${cycle.name}` : ''}`

  const goEnroll = () => navigate('/students', { state: { quick: 'enroll' } })
  const changeMonth = (label) => {
    const found = monthsFor.find((m) => m.label === label)
    if (found) setMonthKey(found.key)
  }

  const headcount = cycle ? cycle.students : { total: students.length, active: activeCount }
  const staff = cycle ? cycle.teachers : { total: teachers.length, active: teacherActive }
  const late = cycle ? cycle.late : debtors.length
  const inactive = headcount.total - headcount.active
  const plural = (count) => (count > 1 ? 's' : '')

  const statCards = [
    {
      title: `Encaissé en ${monthLabel}`,
      value: fmtDH(receivedIn(shownCash, activeMonthKey)),
      tone: 'blue',
      icon: 'coin',
      note: [
        cycleId !== FORMATIONS && `Mensualités ${fmtDH(cashOf(cash.tuition))}`,
        (!cycleId || cycleId === FORMATIONS) && `Formations ${fmtDH(cashOf(cash.formation))}`,
        `Inscriptions ${signedDH(cashOf(cash.registration))}`,
      ].filter(Boolean).join(' · '),
    },
    {
      title: `Reste à payer pour ${monthLabel}`,
      value: fmtDH(cycle ? cycle.remaining : due.tuition + due.formation),
      tone: 'amber',
      icon: 'wallet',
      note: cycle ? 'Ce que les élèves actifs doivent encore sur ce mois' : `Scolarité ${fmtDH(due.tuition)} · Formation ${fmtDH(due.formation)}`,
    },
    {
      title: 'Élèves en retard',
      value: late,
      tone: 'red',
      icon: 'alert',
      note: late > 0 ? "Échéance dépassée à ce jour, tous mois de l'année" : "Aucun impayé à ce jour",
    },
    {
      title: 'Total élèves',
      value: headcount.total,
      tone: 'blue',
      icon: 'users',
      note: `${headcount.active} actif${plural(headcount.active)} · ${inactive} inactif${plural(inactive)}`,
    },
    {
      title: 'Professeurs',
      value: staff.total,
      tone: 'amber',
      icon: 'cap',
      note: `${staff.active} actif${plural(staff.active)}`,
    },
    {
      title: cycle ? `Bénéfice — ${cycle.name}` : 'Bénéfice net',
      value: signedDH(cycle ? cycle.result : profit.net),
      tone: 'green',
      icon: 'wallet',
      negative: (cycle ? cycle.result : profit.net) < 0,
      note: cycle
        ? `Payé pour ${monthLabel} ${fmtDH(cycle.ca)} − salaires ${fmtDH(cycle.salaries)}, avant les charges communes du centre`
        : `Payé pour ${monthLabel} ${fmtDH(profit.ca)} − (salaires ${fmtDH(profit.salaries)} + charges ${fmtDH(profit.charges)})`,
    },
  ]

  if (loading && !data) {
    return (
      <div className="dashboard-main">
        <main className="content">
          <div className="db-skeleton db-skeleton--hero" />
          <div className="db-skeleton-grid">
            {[0, 1, 2, 3, 4, 5].map((index) => <div className="db-skeleton" key={index} />)}
          </div>
          <div className="db-skeleton-grid db-skeleton-grid--wide">
            {[0, 1].map((index) => <div className="db-skeleton" key={index} />)}
          </div>
        </main>
      </div>
    )
  }

  return (
    <div className="dashboard-main">
      <Header notificationCount={notificationCount} />

      <main className="content">
        {error && (
          <div className="db-error" role="alert">
            <Icon name="alert" />
            <span>Impossible de charger certaines données : {error}</span>
            <button type="button" onClick={() => setReload((count) => count + 1)}>Réessayer</button>
          </div>
        )}

        <section className="db-title">
          <h1>Bonjour, {greetingName} 👋</h1>
          <p>{subtitle}</p>
        </section>

        <section className="controls db-controls" aria-label="Filtres de période">
          <MenuSelect
            className="pill"
            icon="calendar"
            label="Choisir le mois"
            value={monthLabel}
            options={monthOptions}
            onChange={changeMonth}
          />
          <MenuSelect
            className="pill pill--light"
            label="Choisir l'année scolaire"
            value={year}
            options={schoolYears}
            onChange={setYear}
          />
          <MenuSelect
            className="pill pill--light"
            label="Choisir le cycle"
            value={cycleId}
            options={cycleOptions}
            onChange={setCycleFilter}
          />
          <button type="button" className="primary" onClick={goEnroll}>
            <Icon name="user-plus" />
            Nouvelle inscription
          </button>
          <button type="button" className="secondary" onClick={() => navigate('/accounting/delinquencies')}>
            <Icon name="eye" />
            Voir les impayés
          </button>
        </section>

        <section className="metrics-grid db-metrics" aria-label="Indicateurs clés">
          {statCards.map((card) => (
            <StatCard key={card.title} {...card} />
          ))}
        </section>

        {data && (
          <CycleTable
            rows={cycleRows}
            selected={cycleId}
            onSelect={setCycleFilter}
            monthLabel={monthLabel}
            withSalaries={!branchFilter}
            common={{
              salaries: salaryRows.reduce((total, row) => total + (row.split[COMMON] || 0), 0),
              charges: profit.charges,
            }}
            total={{
              active: activeCount,
              collected: receivedIn(allCash, activeMonthKey),
              ca: profit.ca,
              remaining: due.tuition + due.formation,
              late: debtors.length,
              salaries: profit.salaries,
              net: profit.net,
            }}
          />
        )}

        <section className="analytics-grid">
          <article className="panel panel--wide">
            <div className="panel__head">
              <div>
                <h2>Évolution des encaissements</h2>
                <p>Argent reçu chaque mois — {year}{cycle ? ` — ${cycle.name}` : ''}</p>
              </div>
              <span className="db-panel-icon"><Icon name="trending-up" /></span>
            </div>
            <RevenueLineChart series={revenueSeries} />
          </article>

          <article className="panel">
            <div className="panel__head">
              <div>
                <h2>{cycle ? 'CA' : 'Rentabilité'} par succursale</h2>
                <p>{cycle ? `${cycle.name} — ` : 'CA et bénéfice, hors salaires des professeurs — '}{monthLabel}</p>
              </div>
              <span className="db-panel-icon"><Icon name="building" /></span>
            </div>
            <BranchBarChart items={branchItems} />
          </article>
        </section>
      </main>
    </div>
  )
}
