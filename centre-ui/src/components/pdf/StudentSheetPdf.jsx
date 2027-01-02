import { Document, Page, View, Text, Image, StyleSheet } from '@react-pdf/renderer'
import { pdfStyles, colors, BRAND_NAME, LOGO_SRC, formatMoney, PDF_FONT_FAMILY } from './pdfStyles'
import { initials } from '../Students/utils/studentHelpers'
import { paymentDayOf } from '../Accounting/monthUtils'
import { formatGrade, GRADE_MAX, GRADE_SLOTS } from '../Students/gradesApi'

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingBottom: 16,
    marginBottom: 20,
    borderBottom: `1px solid ${colors.border}`,
  },
  title: {
    alignItems: 'flex-end',
  },
  titleMain: {
    fontSize: 13,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
  },
  titleSub: {
    marginTop: 4,
    fontSize: 9,
    color: colors.muted,
  },
  section: {
    marginBottom: 18,
  },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  profileAvatar: {
    width: 58,
    height: 58,
    borderRadius: 29,
    marginRight: 14,
  },
  profileAvatarFallback: {
    width: 58,
    height: 58,
    borderRadius: 29,
    marginRight: 14,
    backgroundColor: colors.avatarBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileAvatarText: {
    fontSize: 16,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
    color: colors.primary,
  },
  profileName: {
    fontSize: 13,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
  },
  profileCode: {
    marginTop: 3,
    fontSize: 9,
    color: colors.muted,
  },
  sectionTitle: {
    fontSize: 10.5,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
    marginBottom: 10,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  gridItem: {
    width: '50%',
    marginBottom: 10,
    paddingRight: 10,
  },
  gridLabel: {
    fontSize: 8,
    color: colors.muted,
    marginBottom: 3,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  gridValue: {
    fontSize: 10,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
  },
  empty: {
    fontSize: 9,
    color: colors.muted,
  },
  statsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginBottom: 12,
  },
  statBox: {
    width: '20%',
    paddingRight: 8,
    marginBottom: 8,
  },
  statValue: {
    fontSize: 11,
    fontFamily: PDF_FONT_FAMILY,
    fontWeight: 700,
  },
  statLabel: {
    fontSize: 7.5,
    color: colors.muted,
    marginTop: 2,
  },
  colSubject: { width: '34%' },
  colGroup: { width: '33%' },
  colFee: { width: '33%', textAlign: 'right' },
  colSlotSubject: { width: '28%' },
  colSlotSession: { width: '16%' },
  colSlot: { width: '14%' },
  colSlotAverage: { width: '14%', textAlign: 'right', fontWeight: 700 },
  gradesGap: { marginTop: 10 },
  colGradeSubject: { width: '28%' },
  colGradeValue: { width: '18%' },
  colGradeExam: { width: '18%' },
  colGradeSession: { width: '18%' },
  colGradeDate: { width: '18%', textAlign: 'right' },
  colLogDate: { width: '15%' },
  colLogPlace: { width: '27%' },
  colLogEvent: { width: '22%' },
  colLogDetail: { width: '36%' },
  footer: {
    marginTop: 16,
    paddingTop: 10,
    borderTop: `1px solid ${colors.border}`,
    fontSize: 8,
    color: colors.muted,
    textAlign: 'center',
  },
})

const gradeText = (value) => (value === null || value === undefined ? '—' : formatGrade(value))

function GridItem({ label, value }) {
  return (
    <View style={styles.gridItem}>
      <Text style={styles.gridLabel}>{label}</Text>
      <Text style={styles.gridValue}>{value || '—'}</Text>
    </View>
  )
}

// Le titre et l'en-tête restent avec la première ligne : jamais seuls en bas de
// page.
function GradeTable({ title, head, rows }) {
  return (
    <>
      <View wrap={false}>
        {title ? <Text style={styles.sectionTitle}>{title}</Text> : null}
        {head}
        {rows[0]}
      </View>
      {rows.slice(1)}
    </>
  )
}

export default function StudentSheetPdf({ data }) {
  const {
    student,
    subscriptions,
    grades,
    logEvents,
    eventStats,
    periodLabel,
    totalMonths,
    paidMonths,
    totalPaid,
    cashTotals,
    formatDate,
    generatedDate,
  } = data

  return (
    <Document>
      <Page size="A4" style={pdfStyles.page}>
        <View style={styles.header}>
          <View style={pdfStyles.brandRow}>
            <Image src={LOGO_SRC} style={pdfStyles.logo} />
            <View>
              <Text style={pdfStyles.brandName}>{BRAND_NAME}</Text>
              <Text style={pdfStyles.brandTagline}>Gestion pédagogique & scolarité</Text>
            </View>
          </View>
          <View style={styles.title}>
            <Text style={styles.titleMain}>Fiche Élève</Text>
            <Text style={styles.titleSub}>Année scolaire 2026 – 2027</Text>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Profil de l'élève</Text>
          <View style={styles.profileRow}>
            {student.photoUrl || student.photo_url ? (
              <Image src={student.photoUrl || student.photo_url} style={styles.profileAvatar} />
            ) : (
              <View style={styles.profileAvatarFallback}>
                <Text style={styles.profileAvatarText}>{initials(student.name)}</Text>
              </View>
            )}
            <View>
              <Text style={styles.profileName}>{student.name || 'Élève'}</Text>
              <Text style={styles.profileCode}>{student.code || '—'}</Text>
            </View>
          </View>
          <View style={styles.grid}>
            <GridItem label="Nom complet" value={student.name} />
            <GridItem label="Code d'inscription" value={student.code} />
            <GridItem label="Cycle" value={student.cycle} />
            <GridItem label="Niveau" value={student.level} />
            <GridItem label="Succursale" value={student.branch} />
            <GridItem label="Date d'inscription" value={formatDate(student.registrationDate)} />
            <GridItem label="Jour de paiement" value={paymentDayOf(student) ? `Le ${paymentDayOf(student)} de chaque mois` : '—'} />
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Contact parent / tuteur</Text>
          <View style={styles.grid}>
            <GridItem label="Téléphone 1" value={student.phone} />
            <GridItem label="Téléphone 2" value={student.phone2} />
            <GridItem label="Adresse" value={student.address} />
            <GridItem label="École d'origine" value={[student.school, student.schoolClass].filter(Boolean).join(' · ')} />
          </View>
        </View>

        <View style={styles.section} wrap={false}>
          <Text style={styles.sectionTitle}>Matières inscrites & frais de scolarité</Text>
          {subscriptions.length === 0 ? (
            <Text style={styles.empty}>Aucune matière inscrite.</Text>
          ) : (
            <>
              <View style={pdfStyles.tableHeadRow}>
                <Text style={styles.colSubject}>Matière</Text>
                <Text style={styles.colGroup}>Groupe</Text>
                <Text style={styles.colFee}>Frais mensuels</Text>
              </View>
              {subscriptions.map((sub, index) => (
                <View style={pdfStyles.tableRow} key={sub.subject_id || index}>
                  <Text style={styles.colSubject}>{sub.subjects?.name || 'Matière inconnue'}</Text>
                  <Text style={styles.colGroup}>{sub.groups?.name || 'Non assigné'}</Text>
                  <Text style={styles.colFee}>{formatMoney(sub.monthly_price)}</Text>
                </View>
              ))}
            </>
          )}
        </View>

        <View style={styles.section}>
          {grades.semesters.length === 0 && grades.others.length === 0 && (
            <>
              <Text style={styles.sectionTitle}>Notes scolaires</Text>
              <Text style={styles.empty}>Aucune note enregistrée.</Text>
            </>
          )}
          {grades.semesters.length > 0 && (
            <GradeTable
              title="Notes scolaires"
              head={
                <View style={pdfStyles.tableHeadRow}>
                  <Text style={styles.colSlotSubject}>Matière</Text>
                  <Text style={styles.colSlotSession}>Semestre</Text>
                  {GRADE_SLOTS.map((slot) => (
                    <Text style={styles.colSlot} key={slot}>Note {slot} (/{GRADE_MAX})</Text>
                  ))}
                  <Text style={styles.colSlotAverage}>Moyenne</Text>
                </View>
              }
              rows={grades.semesters.map((semester) => (
                <View style={pdfStyles.tableRow} key={semester.key} wrap={false}>
                  <Text style={styles.colSlotSubject}>{semester.subject}</Text>
                  <Text style={styles.colSlotSession}>{semester.session} · {semester.year}</Text>
                  {GRADE_SLOTS.map((slot) => (
                    <Text style={styles.colSlot} key={slot}>{gradeText(semester.slots[slot]?.value)}</Text>
                  ))}
                  <Text style={styles.colSlotAverage}>{gradeText(semester.average)}</Text>
                </View>
              ))}
            />
          )}
          {grades.others.length > 0 && (
            <GradeTable
              title={grades.semesters.length === 0 ? 'Notes scolaires' : ''}
              head={
                <View style={[pdfStyles.tableHeadRow, grades.semesters.length > 0 ? styles.gradesGap : {}]}>
                  <Text style={styles.colGradeSubject}>Matière</Text>
                  <Text style={styles.colGradeValue}>Note (/{GRADE_MAX})</Text>
                  <Text style={styles.colGradeExam}>N° Examen</Text>
                  <Text style={styles.colGradeSession}>Session</Text>
                  <Text style={styles.colGradeDate}>Date</Text>
                </View>
              }
              rows={grades.others.map((grade) => (
                <View style={pdfStyles.tableRow} key={grade.id} wrap={false}>
                  <Text style={styles.colGradeSubject}>{grade.subjects?.name || '—'}</Text>
                  <Text style={styles.colGradeValue}>{Number(grade.value)}</Text>
                  <Text style={styles.colGradeExam}>{grade.exam || '—'}</Text>
                  <Text style={styles.colGradeSession}>{grade.session}</Text>
                  <Text style={styles.colGradeDate}>{formatDate(grade.grade_date)}</Text>
                </View>
              ))}
            />
          )}
        </View>

        <View style={styles.section} wrap={false}>
          <Text style={styles.sectionTitle}>Paiements & bilan financier</Text>
          <View style={styles.grid}>
            <GridItem label="Mois payés" value={totalMonths ? `${paidMonths}/${totalMonths}` : '—'} />
            <GridItem label="Total réglé" value={totalPaid > 0 ? formatMoney(totalPaid) : '—'} />
            {cashTotals?.tuition > 0 && <GridItem label="Dont scolarité" value={formatMoney(cashTotals.tuition)} />}
            {cashTotals?.registration > 0 && <GridItem label="Dont frais d'inscription" value={formatMoney(cashTotals.registration)} />}
            {cashTotals?.formations > 0 && <GridItem label="Dont formations" value={formatMoney(cashTotals.formations)} />}
            {student.alerts && (
              <GridItem label="Alertes médicales / comportementales" value={student.alerts} />
            )}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Suivi comportemental & discipline — {periodLabel}</Text>
          <View style={styles.statsRow}>
            {eventStats.map((stat) => (
              <View style={styles.statBox} key={stat.id}>
                <Text style={styles.statValue}>{stat.count}</Text>
                <Text style={styles.statLabel}>{stat.label}{stat.note ? ` · ${stat.note}` : ''}</Text>
              </View>
            ))}
          </View>
          {logEvents.length === 0 ? (
            <Text style={styles.empty}>Aucun événement enregistré pour cette période.</Text>
          ) : (
            <>
              <View style={pdfStyles.tableHeadRow}>
                <Text style={styles.colLogDate}>Date</Text>
                <Text style={styles.colLogPlace}>Matière / Groupe</Text>
                <Text style={styles.colLogEvent}>Événement</Text>
                <Text style={styles.colLogDetail}>Note / Détail</Text>
              </View>
              {logEvents.map((event, index) => (
                <View style={pdfStyles.tableRow} key={`${event.event_date}-${event.event_type}-${index}`}>
                  <Text style={styles.colLogDate}>{formatDate(event.event_date)}</Text>
                  <Text style={styles.colLogPlace}>{event.place || '—'}</Text>
                  <Text style={styles.colLogEvent}>{event.label}</Text>
                  <Text style={styles.colLogDetail}>{event.detail || '—'}</Text>
                </View>
              ))}
            </>
          )}
        </View>

        <Text style={styles.footer}>Centre Oskar · Fiche élève générée le {generatedDate}</Text>
      </Page>
    </Document>
  )
}
