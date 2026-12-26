// Identifiant de connexion : un email, ou le numéro de téléphone d'un
// professeur. MÊME RÈGLE que supabase/functions/teacher-account : un numéro y
// est enregistré sous une adresse interne qui n'existe pas (.invalid).
//
// Renvoie '' si la saisie n'est ni un email ni un numéro marocain.
export function loginToEmail(value) {
  const login = String(value || '').trim().toLowerCase()
  if (login.includes('@')) return login
  const digits = login.replace(/\D/g, '').replace(/^(00)?212/, '').replace(/^0+/, '')
  return /^\d{9}$/.test(digits) ? `0${digits}@prof.invalid` : ''
}
