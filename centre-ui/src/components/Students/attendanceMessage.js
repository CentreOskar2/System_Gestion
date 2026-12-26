import { attendanceItems } from './data/mockStudents'

// Message WhatsApp du pointage, envoyé aux parents par l'administration : même
// texte depuis la fenêtre de pointage et depuis la page Pointages.
const ARABIC_LABELS = Object.fromEntries(attendanceItems.map((item) => [item.id, item.ar]))

const formatDate = (value) => {
  const [year, month, day] = String(value || '').split('-')
  return year && month && day ? `${day}/${month}/${year}` : String(value || '')
}

export function attendanceLine(type, detail) {
  const text = ARABIC_LABELS[type] || type
  const note = String(detail ?? '').trim()
  if (type === 'retard' && note) return `تأخير: ${note} دقائق`
  if (note) return `${text} (${note})`
  return text
}

// sections : [{ label, lines }], une par matière / groupe.
export function buildAttendanceMessage(studentName, date, sections) {
  const body = sections
    .map(({ label, lines }) => {
      const list = lines.map((line) => `• ${line}`).join('\n')
      return `${label ? `\nMatière / groupe : *${label}*\n` : ''}${list}`
    })
    .join('\n')
  return (
    `مرحباً،\n\n` +
    `تقرير المتابعة للتلميذ(ة) *${studentName}* بتاريخ *${formatDate(date)}* :\n` +
    `${body}\n\n` +
    `يرجى التواصل مع إدارة مركز أوسكار عند الحاجة.\n\n` +
    `مع تحياتنا،\n*مركز أوسكار*`
  )
}
