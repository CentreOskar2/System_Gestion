import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Percent, Search, TrendingUp, Wallet } from 'lucide-react'
import Header from '../shared/Header'
import Icon from '../Icon'
import { initials } from '../Students/utils/studentHelpers'
import { safeFilename } from '../../utils/exportToPdf'
import { downloadPdfDocument } from '../pdf/downloadPdf'
import SalaryJournalPdf from '../pdf/SalaryJournalPdf'
import { supabase } from '../../supabaseClient'
import { useBranch } from '../../context/BranchContext'
import { reserveWhatsAppWindow, waPhoneNumber, WHATSAPP_BLOCKED_MESSAGE } from './delinquenciesApi'
import { calendarMonthOptions, currentMonthKey, formatShortDate, monthLabelOf, schoolYearOptions, schoolYearStartOfMonth } from './monthUtils'
import { fetchTeacherSalaries } from './salariesApi'
import { fixedSalaryOf, isMissingColumn, netToPay, salaryDetailNote, salarySnapshotOf, stoppedLabel } from './salaryUtils'
import './SalariesPage.css'

// Total réellement facturé au groupe. `revenue` est la somme des prix payés par
// chaque élève : une remise accordée à l'un d'eux s'y reflète, ce que
// « effectif × tarif standard » ignorait.
const groupRevenue = (group) =>
  Number.isFinite(group.revenue) ? group.revenue : group.studentsCount * group.price

function buildSalaryMessage(teacher, monthLabel) {
  const percentage = teacher.type === 'Pourcentage'
  const lines = []
  lines.push(`مرحباً أ. ${teacher.name}،`)
  lines.push('')
  lines.push(`كشف أجر شهر *${monthLabel}* — *مركز أوسكار*`)
  lines.push('')
  if (teacher.groups.length > 0) {
    lines.push('*تفاصيل المجموعات:*')
    teacher.groups.forEach((group) => {
      const groupTotal = groupRevenue(group)
      const net = percentage ? Math.round((groupTotal * group.rate) / 100) : groupTotal
      lines.push('')
      lines.push(`▪️ *${group.name}* (${group.subject} · ${group.level})`)
      lines.push(`   عدد الطلبة المسجلين: ${group.studentsCount}`)
      if (Number.isFinite(group.paidCount)) lines.push(`   عدد الطلبة الذين أدوا هذا الشهر: ${group.paidCount}`)
      if (group.students.length > 0) lines.push(`   الطلبة: ${group.students.join('، ')}`)
      lines.push(`   مجموع المجموعة: ${groupTotal.toLocaleString('fr-FR')} DH`)
      if (percentage && group.rate > 0) lines.push(`   النسبة (تأثير): ${group.rate}%`)
      if (percentage) lines.push(`   المبلغ المستحق للمجموعة: ${net.toLocaleString('fr-FR')} DH`)
      if (group.prime > 0) {
        lines.push(`   المنحة (${group.primeStudents} تلميذ فوق ${group.primeThreshold}): ${group.prime.toLocaleString('fr-FR')} DH`)
      }
    })
  } else {
    lines.push('لا توجد مجموعات معينة لهذا الأستاذ.')
  }
  lines.push('')
  if (!percentage) lines.push(`الأجر الثابت: ${fixedSalaryOf(teacher).toLocaleString('fr-FR')} DH`)
  if (teacher.primeTotal > 0) lines.push(`مجموع المنحة: ${teacher.primeTotal.toLocaleString('fr-FR')} DH`)
  lines.push(`*الأجر الإجمالي المستحق: ${teacher.amount.toLocaleString('fr-FR')} DH*`)
  if (teacher.advancesTotal > 0) {
    lines.push('')
    lines.push('*التسبيقات المقدمة:*')
    for (const advance of teacher.advances) {
      lines.push(`   ${formatShortDate(advance.advance_date)}: ${advance.amount.toLocaleString('fr-FR')} DH`)
    }
    lines.push(`*الصافي المتبقي: ${netToPay(teacher).toLocaleString('fr-FR')} DH*`)
  }
  lines.push('')
  lines.push('شكراً على التزامكم.')
  lines.push('مع تحياتنا،')
  lines.push('*مركز أوسكار*')
  return lines.join('\n')
}

// Lien WhatsApp du bulletin, vide sans numéro.
function salaryWhatsAppLink(teacher, monthLabel) {
  const number = waPhoneNumber(teacher.phone)
  if (!number) return ''
  return `https://wa.me/${number}?text=${encodeURIComponent(buildSalaryMessage(teacher, monthLabel))}`
}

function Journal({ teacher, monthLabel, close }) {
  const [isExporting, setIsExporting] = useState(false)
  const percentage = teacher.type === 'Pourcentage'

  const groupTotals = teacher.groups.map(groupRevenue)
  // Le salaire calculé, prime comprise — comme le bulletin PDF. Pour un
  // professeur au fixe, ce n'était pas son salaire mais le total des groupes.
  const totalSalary = teacher.amount
  const detailNote = salaryDetailNote(teacher)

  const downloadPdf = async () => {
    setIsExporting(true)
    try {
      await downloadPdfDocument(
        <SalaryJournalPdf teacher={teacher} monthLabel={monthLabel} />,
        `journal-salaire-${safeFilename(teacher.name)}.pdf`
      )
    } finally {
      setIsExporting(false)
    }
  }

  return (
    <div className="salary-overlay" onMouseDown={close}>
      <section className="salary-journal" onMouseDown={(event) => event.stopPropagation()}>
        <button className="salary-close" onClick={close}>×</button>
        <h2>Journal de salaire</h2>
        <div className="journal-teacher">
          <i>{initials(teacher.name)}</i>
          <span>
            <b>{teacher.name}</b>
            <small>{monthLabel}</small>
          </span>
          <em className={percentage ? 'percentage' : 'fixed'}>{teacher.type}</em>
        </div>

        {detailNote && <p className="journal-note">{detailNote}</p>}

        {teacher.groups.length > 0 ? (
          teacher.groups.map((group, index) => (
            <article className="journal-group" key={group.id}>
              <header>
                <div>
                  <b>{group.name}</b>
                  <small>
                    {group.subject} · {group.level} · {group.branch} · {group.studentsCount} élèves
                    {Number.isFinite(group.paidCount) && ` · ${group.paidCount} payé${group.paidCount > 1 ? 's' : ''}`}
                  </small>
                </div>
                {percentage && group.rate > 0 && <span>Taux : {group.rate}%</span>}
              </header>
              <table>
                <thead>
                  <tr>
                    <th>Élève</th>
                    <th>Date d'inscription</th>
                    <th>Statut</th>
                    <th>Montant payé</th>
                  </tr>
                </thead>
                <tbody>
                  {(group.studentPrices?.length > 0
                    ? group.studentPrices
                    : group.students.length > 0
                      ? group.students.map((name) => ({ name, price: group.price }))
                      : Array.from({ length: group.studentsCount }, (_, i) => ({ name: `Élève ${i + 1}`, price: group.price }))
                  ).map((entry, i) => (
                    <tr key={`${entry.name}-${i}`}>
                      <td>
                        {entry.name}
                        {entry.stopped && <small className="journal-stopped">{stoppedLabel(entry)}</small>}
                      </td>
                      <td>{formatShortDate(entry.registrationDate)}</td>
                      <td>
                        {entry.paid === false
                          ? <span className="journal-status unpaid">Non payé</span>
                          : <span className="journal-status paid">Payé</span>}
                      </td>
                      {/* Ce que CET élève a réellement payé ce mois-ci : 0 DH tant que
                          son paiement n'est pas validé, remise ou demi-mois compris. */}
                      <td title={entry.paid === false && entry.expectedPrice ? `Doit ${Number(entry.expectedPrice).toLocaleString('fr-FR')} DH` : undefined}>
                        {Number(entry.price).toLocaleString('fr-FR')} DH
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th colSpan={3}>Total encaissé du groupe</th>
                    <th>{groupTotals[index].toLocaleString('fr-FR')} DH</th>
                  </tr>
                  {group.prime > 0 && (
                    <tr className="journal-prime">
                      <th colSpan={3}>
                        Prime : {group.primeStudents} élève{group.primeStudents > 1 ? 's' : ''} payé{group.primeStudents > 1 ? 's' : ''} au-delà
                        de {group.primeThreshold} × {group.primePerStudent.toLocaleString('fr-FR')} DH
                      </th>
                      <th>+ {group.prime.toLocaleString('fr-FR')} DH</th>
                    </tr>
                  )}
                </tfoot>
              </table>
            </article>
          ))
        ) : (
          <p>Aucun groupe assigné à ce professeur</p>
        )}

        <section className="journal-summary">
          <h3>Récapitulatif</h3>
          <div className="summary-head">
            <span>Groupe / Matière</span>
            <span>Total groupe</span>
            <span>Taux</span>
            <span>Montant dû</span>
          </div>
          {percentage ? (
            teacher.groups.map((group, index) => (
              <div className="summary-row" key={group.id}>
                <span>{group.name}</span>
                <span>{groupTotals[index].toLocaleString('fr-FR')} DH</span>
                <span>{group.rate}%</span>
                <span>{Math.round(groupTotals[index] * group.rate / 100).toLocaleString('fr-FR')} DH</span>
              </div>
            ))
          ) : (
            <div className="summary-row">
              <span>Salaire fixe</span>
              <span />
              <span>Fixe</span>
              <span>{fixedSalaryOf(teacher).toLocaleString('fr-FR')} DH</span>
            </div>
          )}
          {teacher.primeTotal > 0 && (
            <div className="summary-row journal-prime">
              <span>Prime (élèves au-delà du seuil)</span>
              <span />
              <span />
              <span>+ {teacher.primeTotal.toLocaleString('fr-FR')} DH</span>
            </div>
          )}
          <div className="summary-total">
            <b>{teacher.advancesTotal > 0 ? 'Salaire du mois' : 'Salaire total à verser'}</b>
            <strong>{totalSalary.toLocaleString('fr-FR')} DH</strong>
          </div>
        </section>

        {teacher.advancesTotal > 0 && (
          <section className="journal-advances">
            <h3>Avances déjà versées</h3>
            {teacher.advances.map((advance) => (
              <div className="advance-row" key={advance.id}>
                <span>{formatShortDate(advance.advance_date)}</span>
                <span>{advance.note || 'Avance sur salaire'}</span>
                <span>− {advance.amount.toLocaleString('fr-FR')} DH</span>
              </div>
            ))}
            <div className="advance-net">
              <b>Net à verser</b>
              <strong>{(totalSalary - teacher.advancesTotal).toLocaleString('fr-FR')} DH</strong>
            </div>
          </section>
        )}
        <footer>
          <button className="journal-download" disabled={isExporting} onClick={downloadPdf}>
            {isExporting ? 'Génération du PDF…' : (<><Icon name="download" /> Télécharger le PDF</>)}
          </button>
          <button onClick={close}>Fermer</button>
        </footer>
      </section>
    </div>
  )
}

export default function SalariesPage() {
  const { selectedBranch } = useBranch()
  const [selected, setSelected] = useState(null)
  const [validated, setValidated] = useState([])
  const [pendingSalaries, setPendingSalaries] = useState([])
  const [teachers, setTeachers] = useState([])
  const [loading, setLoading] = useState(true)
  const initialPeriod = currentMonthKey()
  const [selectedMonthNumber, setSelectedMonthNumber] = useState(() => String(Number(initialPeriod.slice(5, 7))))
  const [selectedYear, setSelectedYear] = useState(() => String(schoolYearStartOfMonth(initialPeriod)))
  const [notice, setNotice] = useState(null)
  const [query, setQuery] = useState('')
  const [missingDetails, setMissingDetails] = useState(false)
  const [reload, setReload] = useState(0)
  const monthOptions = useMemo(() => calendarMonthOptions(), [])
  const yearOptions = useMemo(() => schoolYearOptions(), [])

  // An academic year begins in September: Jan–Aug belong to its following calendar year.
  const selectedCalendarYear = Number(selectedYear) + (Number(selectedMonthNumber) < 9 ? 1 : 0)
  const month = `${selectedCalendarYear}-${selectedMonthNumber.padStart(2, '0')}-01`

  const branchFilter = selectedBranch && selectedBranch !== 'all' ? selectedBranch : null

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      try {
        const { teachers: rows, missingDetails: missing } = await fetchTeacherSalaries({ month })
        if (cancelled) return
        setMissingDetails(missing)
        setTeachers(rows)
        setValidated(rows.filter((t) => t.validated).map((t) => `${t.id}:${month}`))
      } catch (err) {
        if (cancelled) return
        console.error(err)
        setTeachers([])
        setValidated([])
        setNotice(err.message || 'Impossible de charger les salaires')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [month, branchFilter, reload])

  const validateSalary = async (teacher) => {
    const key = `${teacher.id}:${month}`
    if (validated.includes(key) || pendingSalaries.includes(teacher.id)) return
    setPendingSalaries((items) => [...items, teacher.id])
    setNotice(null)
    const monthLabel = monthLabelOf(month)
    const link = salaryWhatsAppLink(teacher, monthLabel)
    // Avant l'enregistrement : ouverte après, la fenêtre est bloquée (voir reserveWhatsAppWindow).
    const whatsapp = link ? reserveWhatsAppWindow() : null
    let insertedExpenseId
    try {
      // Validé entre-temps depuis un autre poste ou onglet : un bulletin validé
      // ne se réécrit pas, et la charge serait comptée deux fois.
      const currentRes = await supabase
        .from('teacher_salaries')
        .select('status')
        .eq('teacher_id', teacher.id)
        .eq('month', month)
        .maybeSingle()
      if (currentRes.error) throw new Error(currentRes.error.message)
      if (currentRes.data?.status === 'paid') {
        whatsapp?.cancel()
        setNotice(`Le salaire de ${teacher.name} (${monthLabel}) était déjà validé : le bulletin enregistré est conservé.`)
        setReload((count) => count + 1)
        return
      }

      const expenseRes = await supabase
        .from('expenses')
        .insert({
          title: `Salaire - ${teacher.name} (${monthLabel})`,
          amount: teacher.amount,
          month,
          charge_date: new Date().toISOString().slice(0, 10),
          branch_id: teacher.branch_id || null,
          type: 'Auto',
          teacher_id: teacher.id,
        })
        .select('id')
        .single()
      if (expenseRes.error) throw new Error(expenseRes.error.message)
      insertedExpenseId = expenseRes.data?.id

      // Le bulletin complet est archivé avec le montant : plus aucune
      // modification (élèves, taux, groupes) ne le changera ensuite.
      const salaryRow = { teacher_id: teacher.id, month, amount: teacher.amount, status: 'paid' }
      const saveSalary = (row) => supabase.from('teacher_salaries').upsert(row, { onConflict: 'teacher_id,month' })
      let salaryRes = await saveSalary({ ...salaryRow, details: salarySnapshotOf(teacher) })
      if (isMissingColumn(salaryRes.error, 'details')) salaryRes = await saveSalary(salaryRow)
      if (salaryRes.error) {
        if (insertedExpenseId) {
          await supabase.from('expenses').delete().eq('id', insertedExpenseId)
        }
        throw new Error(salaryRes.error.message)
      }

      setValidated((items) => (items.includes(key) ? items : [...items, key]))
      if (!link) alert('Aucun numéro de téléphone disponible pour ce professeur')
      else if (whatsapp.blocked) setNotice(`Salaire validé. ${WHATSAPP_BLOCKED_MESSAGE}`)
      else whatsapp.open(link)
      if (teacher.paymentType !== 'fixe' || teacher.primeTotal > 0) {
        setSelected(teacher)
      }
    } catch (err) {
      whatsapp?.cancel()
      console.error(err)
      setNotice(err.message || "Erreur lors de l'enregistrement du salaire")
    } finally {
      setPendingSalaries((items) => items.filter((id) => id !== teacher.id))
    }
  }

  const openJournal = (teacher, validate) => {
    if (validate) validateSalary(teacher)
    else setSelected(teacher)
  }

  const massSalariale = teachers.reduce((sum, t) => sum + t.amount, 0)

  // La recherche ne filtre que le tableau : les compteurs et la masse salariale
  // restent calculés sur tout le corps enseignant. Insensible à la casse et aux
  // accents, pour qu'« hafiane » trouve « EL HAFIANE ».
  const normalize = (value) => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const search = normalize(query.trim())
  const shownTeachers = search ? teachers.filter((teacher) => normalize(teacher.name).includes(search)) : teachers

  return (
    <div className="salaries-page">
      <Header />
      <main className="salaries-content">
        <div className="fees-heading">
          <h1>Comptabilité</h1>
          <p>Gestion financière du centre.</p>
        </div>
        <nav className="accounting-tabs">
          <Link to="/accounting/fees">Frais de scolarité</Link>
          <Link to="/accounting/registration-fees">Frais d'inscription</Link>
          <Link to="/accounting/formations">Frais de formation</Link>
          <Link to="/accounting/delinquencies">Retards & Impayés</Link>
          <Link className="active" to="/accounting/salaries">Salaires Profs</Link>
          <Link to="/accounting/expenses">Charges</Link>
          <Link to="/accounting/profit">Bénéfice net</Link>
        </nav>
        <section className="salary-stats">
          <article>
            <span>Masse salariale du mois</span>
            <strong>{massSalariale.toLocaleString('fr-FR')} DH</strong>
            <i><Wallet size={22} /></i>
          </article>
          <article>
            <span>Profs — salaire fixe</span>
            <strong>{teachers.filter((t) => t.paymentType === 'fixe').length}</strong>
            <i><TrendingUp size={22} /></i>
          </article>
          <article>
            <span>Profs — pourcentage</span>
            <strong>{teachers.filter((t) => t.paymentType === 'pourcentage').length}</strong>
            <i><Percent size={22} /></i>
          </article>
        </section>
        <div className="salary-period" aria-label="Période des salaires">
          <label>
            <span>Mois</span>
            <select value={selectedMonthNumber} onChange={(event) => setSelectedMonthNumber(event.target.value)}>
              {monthOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Année scolaire</span>
            <select value={selectedYear} onChange={(event) => setSelectedYear(event.target.value)}>
              {yearOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="salary-search">
          <Search size={22} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Rechercher un professeur..." />
        </label>
        {notice && (
          <p style={{ margin: '0 0 16px', padding: '10px 14px', background: '#fdecea', color: '#c0392b', borderRadius: 8 }}>
            {notice}
          </p>
        )}
        {missingDetails && (
          <p style={{ margin: '0 0 16px', padding: '10px 14px', background: '#fff0d8', color: '#6d4300', borderRadius: 8 }}>
            Le détail des bulletins validés n'est pas encore archivé : exécutez la migration
            <b> supabase/migrations/049_bulletins_figes_et_depart_profs.sql</b> dans l'éditeur SQL de Supabase, puis rechargez la page.
          </p>
        )}
        <section className="salary-table-wrap">
          <table className="salary-table">
            <thead>
              <tr>
                <th>Professeur</th>
                <th>Type</th>
                <th>Cycle(s) / Niveau(x)</th>
                <th>Montant calculé</th>
                <th>Avances</th>
                <th>Net à verser</th>
                <th>Statut</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={8} className="salary-empty">Chargement des professeurs...</td>
                </tr>
              ) : teachers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="salary-empty">Aucun professeur en poste ce mois-là.</td>
                </tr>
              ) : shownTeachers.length === 0 ? (
                <tr>
                  <td colSpan={8} className="salary-empty">Aucun professeur ne correspond à « {query.trim()} ».</td>
                </tr>
              ) : (
                shownTeachers.map((teacher) => {
                  const isValidated = validated.includes(`${teacher.id}:${month}`)
                  const isPending = pendingSalaries.includes(teacher.id)
                  return (
                    <tr key={teacher.id}>
                      <td>
                        <div className="salary-person">
                          <i>{initials(teacher.name)}</i>
                          <span>
                            <b>{teacher.name}</b>
                            {teacher.departureDate && (
                              <small className="salary-departure">Parti(e) le {formatShortDate(teacher.departureDate)}</small>
                            )}
                          </span>
                        </div>
                      </td>
                      <td>
                        <span className={teacher.paymentType === 'fixe' ? 'type-fixed' : 'type-percent'}>
                          {teacher.type}
                        </span>
                      </td>
                      <td>
                        <small>{teacher.cycles.join(', ') || '—'}</small>
                        <br />
                        <small style={{ color: '#647088' }}>{teacher.levels.join(', ') || '—'}</small>
                      </td>
                      <td>
                        <b>{teacher.amount.toLocaleString('fr-FR')} DH</b>
                      </td>
                      <td>
                        {teacher.advancesTotal > 0 ? (
                          <span className="salary-advance" title={`${teacher.advances.length} avance(s) sur ce mois`}>
                            − {teacher.advancesTotal.toLocaleString('fr-FR')} DH
                          </span>
                        ) : (
                          <small style={{ color: '#9aa4b6' }}>—</small>
                        )}
                      </td>
                      <td>
                        <b className={netToPay(teacher) < 0 ? 'salary-net negative' : 'salary-net'}>
                          {netToPay(teacher).toLocaleString('fr-FR')} DH
                        </b>
                      </td>
                      <td>
                        <span className={isValidated ? 'salary-status paid' : 'salary-status'}>
                          {isValidated ? 'Validé' : 'En attente'}
                        </span>
                      </td>
                      <td>
                        <div className="salary-actions">
                          {(teacher.paymentType === 'pourcentage' || teacher.primeTotal > 0) && (
                            <button className="journal-button" onClick={() => openJournal(teacher, false)}>
                              <Icon name="printer" /> Imprimer journal
                            </button>
                          )}
                          <button
                            className={isValidated ? 'validate-salary done' : 'validate-salary'}
                            disabled={isPending}
                            onClick={() => openJournal(teacher, true)}
                          >
                            {isPending ? 'Enregistrement…' : (isValidated ? '✓ Validé' : '✓  Valider')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </section>
        {selected && <Journal teacher={selected} monthLabel={monthLabelOf(month)} close={() => setSelected(null)} />}
      </main>
    </div>
  )
}
