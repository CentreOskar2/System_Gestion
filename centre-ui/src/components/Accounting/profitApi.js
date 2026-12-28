import { supabase } from '../../supabaseClient'
import { fetchAllRows } from '../../utils/fetchAllRows'
import { fetchFormationRevenue } from '../Formations/formationsApi'
import { fetchTuitionCashPayments } from './feesApi'
import { fetchRegistrationFeeRevenue } from './registrationFeesApi'
import { computeTeacherSalaries, fetchSalaryContext } from './salariesApi'
import { profitOf } from './revenueSummary'
import { FORMATIONS, NO_CYCLE, salarySplitOf } from './cycleSummary'

// Données du bénéfice net, chargées de la même façon pour le Tableau de bord, la
// page Bénéfice net et le rapport Excel : les trois doivent annoncer le même
// résultat. Le calcul est dans revenueSummary (profitOf).
//
// `loaded` : ce que l'écran a déjà lu ({ tuition, registration }), ou la promesse
// de cette lecture, pour ne pas relire deux fois les mêmes tables.
export async function fetchProfitData(branchId = null, loaded = {}) {
  const scoped = (query, column) => (branchId ? query.eq(column, branchId) : query)
  // Tables qui dépassent 1000 lignes : lues par pages (voir fetchAllRows).
  const [tuition, registration, formation, studentsRes, expensesRes, branchesRes, salaryContext] = await Promise.all([
    loaded.tuition || fetchTuitionCashPayments(),
    loaded.registration || fetchRegistrationFeeRevenue(),
    fetchFormationRevenue(),
    fetchAllRows(() => scoped(supabase.from('students').select('id, branch_id').order('id'), 'branch_id')),
    fetchAllRows(() => scoped(supabase.from('expenses').select('id, branch_id, month, amount, type').order('id'), 'branch_id')),
    supabase.from('branches').select('id, name, status').order('name'),
    // La paie est une charge du centre : une succursale seule n'en porte pas.
    branchId ? null : fetchSalaryContext(),
  ])
  const failed = [studentsRes, expensesRes, branchesRes].find((res) => res.error)
  if (failed) throw new Error(failed.error.message)

  const studentBranch = Object.fromEntries((studentsRes.data || []).map((s) => [s.id, s.branch_id]))
  const payments = [...tuition, ...registration, ...formation]
  const activeBranches = (branchesRes.data || []).filter((b) => b.status === 'active')
  return {
    payments: branchId ? payments.filter((p) => studentBranch[p.student_id] === branchId) : payments,
    expenses: expensesRes.data || [],
    studentBranch,
    salaryContext,
    activeBranches: branchId ? activeBranches.filter((b) => b.id === branchId) : activeBranches,
    knownBranchIds: new Set(activeBranches.map((b) => b.id)),
  }
}

// Paie d'un mois : le montant figé si elle a été validée, le calcul en cours
// sinon. Le contexte est rejoué en mémoire, sans requête supplémentaire.
// `split` : le même montant réparti par cycle (voir salarySplitOf).
export function salaryRowsOf(data, monthKey) {
  if (!data?.salaryContext) return []
  const { cycleMap } = data.salaryContext
  const segmentOfCycle = (cycleId) => {
    if (String(cycleId || '').startsWith('formation:')) return FORMATIONS
    return cycleMap[cycleId] ? cycleId : NO_CYCLE
  }
  return computeTeacherSalaries(data.salaryContext, monthKey).teachers.map((t) => ({
    amount: Number(t.effectiveAmount) || 0,
    split: salarySplitOf(t, segmentOfCycle),
  }))
}

export function monthProfit(data, monthKey, salaryRows = salaryRowsOf(data, monthKey)) {
  return profitOf(data, monthKey, salaryRows)
}
