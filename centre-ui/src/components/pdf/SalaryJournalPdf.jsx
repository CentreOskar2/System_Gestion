import { Document, Page, View, Text, StyleSheet } from '@react-pdf/renderer'
import { pdfStyles, colors, formatMoney, PDF_FONT_FAMILY } from './pdfStyles'
import { PdfBrandHeader, PdfSignatures } from './PdfBrandHeader'
import { initials } from '../Students/utils/studentHelpers'
import { formatShortDate } from '../Accounting/monthUtils'
import { fixedSalaryOf, salaryDetailNote, stoppedLabel } from '../Accounting/salaryUtils'

const styles = StyleSheet.create({
  teacherCard: {
    flexShrink: 0,
    flexDirection: 'row', alignItems: 'center', marginBottom: 20, padding: 14,
    border: `1px solid ${colors.border}`, borderRadius: 8, backgroundColor: '#f8faff',
  },
  teacherAvatar: {
    width: 42, height: 42, borderRadius: 21, marginRight: 12, backgroundColor: colors.avatarBg,
    alignItems: 'center', justifyContent: 'center',
  },
  teacherAvatarText: { color: colors.primary, fontSize: 12, fontFamily: PDF_FONT_FAMILY, fontWeight: 700 },
  teacherInfo: { flexGrow: 1 },
  teacherName: { fontSize: 13, fontFamily: PDF_FONT_FAMILY, fontWeight: 700 },
  teacherMeta: { marginTop: 3, fontSize: 9, color: colors.muted },
  teacherType: { paddingVertical: 5, paddingHorizontal: 9, borderRadius: 10, backgroundColor: '#e7edff', color: colors.primary, fontSize: 8, fontFamily: PDF_FONT_FAMILY, fontWeight: 700 },
  groupBlock: {
    marginBottom: 16,
    padding: 12,
    border: `1px solid ${colors.border}`,
    borderRadius: 8,
  },
  groupHeadRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  unbroken: { flexShrink: 0 },
  // Plus serrée que le tableau commun : une classe entière tient sur une page.
  studentRow: { flexShrink: 0, paddingVertical: 3 },
  stopped: { fontSize: 8, color: '#a14a05' },
  groupName: {
    fontSize: 10,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
  },
  groupRate: {
    fontSize: 9,
    color: '#6d4300',
    backgroundColor: '#fff0d8',
    paddingVertical: 3,
    paddingHorizontal: 7,
    borderRadius: 8,
  },
  groupMeta: {
    fontSize: 8.5,
    color: colors.muted,
    marginBottom: 6,
  },
  studentCol: { width: '42%' },
  dateCol: { width: '20%', textAlign: 'center' },
  statusCol: { width: '16%', textAlign: 'center' },
  statusPaid: { color: '#1b6d2e' },
  statusUnpaid: { color: '#c0392b' },
  priceCol: { width: '22%', textAlign: 'right' },
  groupTotalRow: {
    flexShrink: 0,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingTop: 8,
  },
  groupTotalLabel: {
    fontSize: 9,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
  },
  groupTotalValue: {
    fontSize: 9,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
    color: colors.primary,
  },
  primeRow: { flexShrink: 0, flexDirection: 'row', justifyContent: 'space-between', paddingTop: 4 },
  primeText: { fontSize: 9, color: colors.successText, fontFamily: PDF_FONT_FAMILY, fontWeight: 700 },
  summaryCard: { flexShrink: 0, marginTop: 10, padding: 14, borderRadius: 8, backgroundColor: '#f1f5ff', border: '1px solid #bfd0ff' },
  totalBox: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, paddingTop: 12, borderTop: '1px solid #bfd0ff' },
  totalLabel: { fontSize: 10, fontFamily: PDF_FONT_FAMILY, fontWeight: 700 },
  totalValue: { fontSize: 16, fontFamily: PDF_FONT_FAMILY, fontWeight: 700, color: colors.primary },
  note: { marginTop: 14, padding: 10, borderRadius: 6, backgroundColor: '#effcf1', color: colors.successText, fontSize: 8.5 },
  detailNote: { marginTop: 10, padding: 10, borderRadius: 6, backgroundColor: '#fff0d8', color: '#6d4300', fontSize: 8.5 },
  advancesCard: { flexShrink: 0, marginTop: 10, padding: 14, borderRadius: 8, backgroundColor: '#fffaf2', border: '1px solid #f6d7a7' },
  advanceDate: { width: '22%' },
  advanceNote: { width: '50%' },
  advanceAmount: { width: '28%', textAlign: 'right', color: '#b45309', fontFamily: PDF_FONT_FAMILY, fontWeight: 700 },
  summaryCol1: { width: '34%' },
  summaryCol2: { width: '22%', textAlign: 'right' },
  summaryCol3: { width: '18%', textAlign: 'right' },
  summaryCol4: { width: '26%', textAlign: 'right', fontFamily: PDF_FONT_FAMILY, fontWeight: 700 },
})

// Un groupe se poursuit toujours sur la page suivante, ligne par ligne. Gardé
// d'un seul tenant, un groupe trop haut pour la place restante était comprimé :
// les noms se chevauchaient et l'en-tête disparaissait dessous. `flexShrink: 0`
// interdit cette compression à chaque bloc. Au-delà de ce nombre de lignes, le
// récapitulatif et les avances se coupent aussi entre deux pages.
const UNBROKEN_ROWS_MAX = 25

// Lignes du tableau d'un groupe : chaque élève avec son prix, sinon les noms au
// tarif du groupe, sinon des lignes anonymes.
function studentRowsOf(group) {
  if (group.studentPrices?.length > 0) return group.studentPrices
  if (group.students.length > 0) return group.students.map((name) => ({ name, price: group.price }))
  return Array.from({ length: group.studentsCount }, (_, i) => ({ name: `Élève ${i + 1}`, price: group.price }))
}

export default function SalaryJournalPdf({ teacher, monthLabel }) {
  const percentage = teacher.type === 'Pourcentage'
  // Total réellement facturé au groupe. `revenue` tient compte des prix manuels
  // accordés élève par élève ; « effectif × tarif » les ignorait.
  const groupTotals = teacher.groups.map((group) =>
    Number.isFinite(group.revenue) ? group.revenue : group.studentsCount * group.price
  )
  const totalSalary = teacher.amount
  const detailNote = salaryDetailNote(teacher)

  return (
    <Document>
      <Page size="A4" style={pdfStyles.page}>
        <PdfBrandHeader tagline="Journal de salaire professeur" label="Professeur" code={teacher.name} date={monthLabel} />

        <View style={styles.teacherCard}>
          <View style={styles.teacherAvatar}><Text style={styles.teacherAvatarText}>{initials(teacher.name)}</Text></View>
          <View style={styles.teacherInfo}>
            <Text style={styles.teacherName}>{teacher.name}</Text>
            <Text style={styles.teacherMeta}>{teacher.groups.length} groupe{teacher.groups.length > 1 ? 's' : ''} attribué{teacher.groups.length > 1 ? 's' : ''}</Text>
          </View>
          <Text style={styles.teacherType}>{teacher.type}</Text>
        </View>

        <Text style={pdfStyles.sectionTitle}>Détail des groupes et élèves</Text>

        {teacher.groups.length > 0 ? (
          teacher.groups.map((group, index) => {
            const rows = studentRowsOf(group).map((entry, i) => (
              <View style={[pdfStyles.tableRow, styles.studentRow]} key={`${entry.name}-${i}`} wrap={false}>
                <View style={styles.studentCol}>
                  <Text>{entry.name}</Text>
                  {entry.stopped && <Text style={styles.stopped}>{stoppedLabel(entry)}</Text>}
                </View>
                <Text style={styles.dateCol}>{formatShortDate(entry.registrationDate)}</Text>
                <Text style={[styles.statusCol, entry.paid === false ? styles.statusUnpaid : styles.statusPaid]}>
                  {entry.paid === false ? 'Non payé' : 'Payé'}
                </Text>
                {/* Le prix payé par CET élève : une remise doit se lire ici. */}
                <Text style={styles.priceCol}>{formatMoney(entry.price)}</Text>
              </View>
            ))
            const head = (
              <>
                <View style={styles.groupHeadRow}>
                  <Text style={styles.groupName}>{group.name}</Text>
                  {percentage && group.rate > 0 && <Text style={styles.groupRate}>Taux : {group.rate}%</Text>}
                </View>
                <Text style={styles.groupMeta}>
                  {group.subject} · {group.level} · {group.branch} · {group.studentsCount} élèves
                  {Number.isFinite(group.paidCount) ? ` · ${group.paidCount} payé${group.paidCount > 1 ? 's' : ''}` : ''}
                </Text>
                <View style={pdfStyles.tableHeadRow}>
                  <Text style={styles.studentCol}>Élève</Text>
                  <Text style={styles.dateCol}>Date d'inscription</Text>
                  <Text style={styles.statusCol}>Statut</Text>
                  <Text style={styles.priceCol}>Montant payé</Text>
                </View>
              </>
            )
            const total = (
              <>
                <View style={styles.groupTotalRow}>
                  <Text style={styles.groupTotalLabel}>Total encaissé du groupe</Text>
                  <Text style={styles.groupTotalValue}>{formatMoney(groupTotals[index])}</Text>
                </View>
                {group.prime > 0 && (
                  <View style={styles.primeRow}>
                    <Text style={styles.primeText}>
                      Prime : {group.primeStudents} élève{group.primeStudents > 1 ? 's' : ''} payé{group.primeStudents > 1 ? 's' : ''} au-delà de {group.primeThreshold} × {formatMoney(group.primePerStudent)}
                    </Text>
                    <Text style={styles.primeText}>+ {formatMoney(group.prime)}</Text>
                  </View>
                )}
              </>
            )
            // L'en-tête reste avec le premier élève, le total avec le dernier :
            // ni l'un ni l'autre ne se retrouve seul sur une page.
            return (
              <View key={group.id} style={styles.groupBlock}>
                <View style={styles.unbroken} wrap={false}>
                  {head}
                  {rows[0]}
                  {rows.length < 2 && total}
                </View>
                {rows.slice(1, -1)}
                {rows.length > 1 && <View style={styles.unbroken} wrap={false}>{rows[rows.length - 1]}{total}</View>}
              </View>
            )
          })
        ) : (
          <Text style={styles.groupMeta}>Aucun groupe assigné à ce professeur pour cette période.</Text>
        )}

        <View style={styles.summaryCard} wrap={teacher.groups.length > UNBROKEN_ROWS_MAX}>
          <Text style={pdfStyles.sectionTitle}>Récapitulatif</Text>
          <View style={pdfStyles.tableHeadRow}>
            <Text style={styles.summaryCol1}>Groupe</Text>
            <Text style={styles.summaryCol2}>Total groupe</Text>
            <Text style={styles.summaryCol3}>Taux</Text>
            <Text style={styles.summaryCol4}>Montant dû</Text>
          </View>
          {percentage ? (
            teacher.groups.map((group, index) => (
              <View style={pdfStyles.tableRow} key={group.id} wrap={false}>
                <Text style={styles.summaryCol1}>{group.name}</Text>
                <Text style={styles.summaryCol2}>{formatMoney(groupTotals[index])}</Text>
                <Text style={styles.summaryCol3}>{`${group.rate}%`}</Text>
                <Text style={styles.summaryCol4}>{formatMoney(Math.round((groupTotals[index] * group.rate) / 100))}</Text>
              </View>
            ))
          ) : (
            // Au fixe, le salaire ne dépend pas des groupes : le fixe, puis la prime.
            <View style={pdfStyles.tableRow} wrap={false}>
              <Text style={styles.summaryCol1}>Salaire fixe</Text>
              <Text style={styles.summaryCol2} />
              <Text style={styles.summaryCol3}>Fixe</Text>
              <Text style={styles.summaryCol4}>{formatMoney(fixedSalaryOf(teacher))}</Text>
            </View>
          )}
          {teacher.primeTotal > 0 && (
            <View style={pdfStyles.tableRow} wrap={false}>
              <Text style={styles.summaryCol1}>Prime (élèves au-delà du seuil)</Text>
              <Text style={styles.summaryCol2} />
              <Text style={styles.summaryCol3} />
              <Text style={styles.summaryCol4}>+ {formatMoney(teacher.primeTotal)}</Text>
            </View>
          )}
          <View style={styles.totalBox} wrap={false}>
            <Text style={styles.totalLabel}>{teacher.advancesTotal > 0 ? 'Salaire du mois' : 'Salaire total à verser'}</Text>
            <Text style={styles.totalValue}>{formatMoney(totalSalary)}</Text>
          </View>
        </View>
        {detailNote !== '' && <View style={styles.detailNote} wrap={false}><Text>{detailNote}</Text></View>}
        {teacher.advancesTotal > 0 && (
          <View style={styles.advancesCard} wrap={teacher.advances.length > UNBROKEN_ROWS_MAX}>
            <Text style={pdfStyles.sectionTitle}>Avances déjà versées</Text>
            <View style={pdfStyles.tableHeadRow}>
              <Text style={styles.advanceDate}>Date</Text>
              <Text style={styles.advanceNote}>Motif</Text>
              <Text style={styles.advanceAmount}>Montant</Text>
            </View>
            {teacher.advances.map((advance) => (
              <View style={pdfStyles.tableRow} key={advance.id} wrap={false}>
                <Text style={styles.advanceDate}>{formatShortDate(advance.advance_date)}</Text>
                <Text style={styles.advanceNote}>{advance.note || 'Avance sur salaire'}</Text>
                <Text style={styles.advanceAmount}>− {formatMoney(advance.amount)}</Text>
              </View>
            ))}
            <View style={styles.totalBox} wrap={false}>
              <Text style={styles.totalLabel}>Net à verser</Text>
              <Text style={styles.totalValue}>{formatMoney(totalSalary - teacher.advancesTotal)}</Text>
            </View>
          </View>
        )}
        <View style={styles.note}><Text>Document récapitulatif généré par Centre Oskar pour la période de {monthLabel}.</Text></View>
        <PdfSignatures left="Signature du professeur" right="Signature de l'administration" />
      </Page>
    </Document>
  )
}
