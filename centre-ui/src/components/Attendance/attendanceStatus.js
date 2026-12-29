// Un pointage que personne n'a confirmé sort de la liste au bout de 48 h.
// Calculé à l'affichage : rien n'est écrit dans la base (voir migration 052).
const HOUR = 3600 * 1000
const DAY = 24 * HOUR
export const LIMIT_HOURS = 48
// Le plus long délai possible : 48 h plus un dimanche, et une marge.
export const LONGEST_WAIT_MS = LIMIT_HOURS * HOUR + DAY + 2 * HOUR
const URGENT_MS = 12 * HOUR

const centerClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Casablanca',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23',
})

// Écart entre l'heure du centre et l'heure universelle à cet instant : les
// dimanches sont ceux du centre, pas ceux de l'ordinateur.
function centerOffset(time) {
  const p = Object.fromEntries(centerClock.formatToParts(new Date(time)).map((part) => [part.type, part.value]))
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(time / 1000) * 1000
}

// Fin du délai (en millisecondes). Sauf `countSunday`, le dimanche ne compte
// pas : pointé samedi à 17 h, le pointage reste jusqu'à mardi 17 h.
export function deadlineOf(createdAt, countSunday = false) {
  const created = new Date(createdAt).getTime()
  const limit = LIMIT_HOURS * HOUR
  if (countSunday) return created + limit
  const offset = centerOffset(created)
  let start = created + offset
  const midnight = Math.floor(start / DAY) * DAY
  const weekday = new Date(start).getUTCDay()
  if (weekday === 0) start = midnight + DAY
  let end = start + limit
  // Prochain dimanche à minuit : le délai le traverse-t-il ?
  const nextSunday = midnight + (7 - weekday) * DAY
  if (end > nextSunday) end += DAY
  return end - offset
}

// Où en est un pointage :
//   confirmed : confirmé par quelqu'un ;
//   direct    : saisi par l'administration, qui a envoyé le message aussitôt ;
//   old       : d'avant le suivi des auteurs (migration 051) ;
//   auto      : délai passé, personne ne l'a confirmé ;
//   pending   : à traiter.
export function statusOf(event, now, countSunday) {
  if (event.confirmed_at) return 'confirmed'
  if (!event.created_by) return 'old'
  if (event.byStaff && event.parents_notified_at) return 'direct'
  return now >= deadlineOf(event.created_at, countSunday) ? 'auto' : 'pending'
}

export const isUrgent = (deadline, now) => deadline - now <= URGENT_MS
