import { supabase } from '../../supabaseClient'

const FUNCTION_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/teacher-account`

// { account, missing } — missing : migration 051 pas encore passée.
export async function fetchTeacherAccount(teacherId) {
  const { data, error } = await supabase
    .from('teacher_accounts')
    .select('login, active')
    .eq('teacher_id', teacherId)
    .maybeSingle()
  if (error && (error.code === 'PGRST205' || error.code === '42P01')) return { account: null, missing: true }
  if (error) throw new Error(error.message)
  return { account: data, missing: false }
}

// Un compte de connexion se crée avec la clé service : d'où la fonction serveur.
export async function callTeacherAccount(body) {
  const { data: { session } } = await supabase.auth.getSession()
  const notDeployed = "La fonction serveur teacher-account n'est pas déployée dans Supabase (Edge Functions)."
  let res
  try {
    res = await fetch(FUNCTION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error(`Serveur injoignable. Vérifiez la connexion. ${notDeployed.replace("n'est pas", "n'est peut-être pas")}`)
  }
  if (res.status === 404) throw new Error(notDeployed)
  if (!res.ok) {
    const failure = await res.json().catch(() => null)
    throw new Error(failure?.error || failure?.message || "L'accès du professeur n'a pas pu être enregistré.")
  }
}

// Sans caractères qui se confondent (0/O, 1/l/I) : le mot de passe est recopié
// à la main sur un téléphone.
export function generatePassword(length = 10) {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
  const values = crypto.getRandomValues(new Uint32Array(length))
  return Array.from(values, (value) => letters[value % letters.length]).join('')
}
