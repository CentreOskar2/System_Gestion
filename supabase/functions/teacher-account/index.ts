import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Comptes de l'espace professeur (pointage au téléphone).
//
//   { action: 'create', teacher_id, login, password }
//   { action: 'update', teacher_id, login?, password?, active? }
//
// Réservé à un super admin actif, comme create-user. Le compte n'est PAS créé
// dans `users` : il n'a donc accès à aucune table (migration 051).

// L'autorisation repose sur le jeton de l'appelant, jamais sur un cookie :
// l'origine de la page n'a pas à être restreinte.
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const BAN_UNTIL_REACTIVATED = '876000h'
const MIN_PASSWORD = 8

// MÊME RÈGLE que src/utils/loginId.js. Un numéro devient une adresse interne :
// le domaine .invalid n'existe pas et n'existera jamais, personne ne peut donc
// recevoir un lien « mot de passe oublié » à la place du professeur.
function loginToEmail(value: string): string | null {
  const login = value.trim().toLowerCase()
  if (login.includes('@')) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(login) ? login : null
  const digits = login.replace(/\D/g, '').replace(/^(00)?212/, '').replace(/^0+/, '')
  return /^\d{9}$/.test(digits) ? `0${digits}@prof.invalid` : null
}

function response(body: Record<string, unknown>, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  })
}

function authMessage(message?: string) {
  return /already|exists|registered/i.test(message ?? '')
    ? 'Cet identifiant est déjà utilisé par un autre compte.'
    : message ?? 'Erreur du service de connexion.'
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers })
  if (request.method !== 'POST') return response({ error: 'Method not allowed' }, 405)

  const authorization = request.headers.get('authorization')
  if (!authorization?.startsWith('Bearer ')) return response({ error: 'Connexion requise.' }, 401)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !serviceRoleKey) return response({ error: 'Server configuration error' }, 500)

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data: authData, error: authError } = await admin.auth.getUser(authorization.slice('Bearer '.length))
  if (authError || !authData.user) return response({ error: 'Session expirée.' }, 401)

  const { data: caller, error: callerError } = await admin
    .from('users')
    .select('role, status')
    .eq('id', authData.user.id)
    .maybeSingle()
  if (callerError || !caller || caller.role !== 'super_admin' || caller.status !== 'active') {
    return response({ error: 'Seul un super admin peut gérer les accès des professeurs.' }, 403)
  }

  let payload: Record<string, unknown>
  try {
    payload = await request.json()
  } catch {
    return response({ error: 'Invalid JSON body' }, 400)
  }

  const teacherId = typeof payload.teacher_id === 'string' ? payload.teacher_id : ''
  const login = typeof payload.login === 'string' ? payload.login.trim() : ''
  const password = typeof payload.password === 'string' ? payload.password : ''
  const email = login ? loginToEmail(login) : null

  if (!teacherId) return response({ error: 'Professeur manquant.' }, 400)
  if (login && !email) return response({ error: 'Identifiant invalide : un numéro de téléphone (06…) ou un email.' }, 400)
  if (password && password.length < MIN_PASSWORD) {
    return response({ error: `Le mot de passe doit avoir au moins ${MIN_PASSWORD} caractères.` }, 400)
  }

  const { data: account, error: accountError } = await admin
    .from('teacher_accounts')
    .select('user_id, active')
    .eq('teacher_id', teacherId)
    .maybeSingle()
  if (accountError) return response({ error: accountError.message }, 400)

  if (payload.action === 'create') {
    if (account) return response({ error: 'Ce professeur a déjà un accès.' }, 400)
    if (!email || !password) return response({ error: 'Identifiant et mot de passe requis.' }, 400)

    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    })
    if (createError || !created.user) return response({ error: authMessage(createError?.message) }, 400)

    const { error: insertError } = await admin
      .from('teacher_accounts')
      .insert({ user_id: created.user.id, teacher_id: teacherId, login })
    if (insertError) {
      await admin.auth.admin.deleteUser(created.user.id)
      return response({ error: insertError.message }, 400)
    }
    return response({ ok: true }, 201)
  }

  if (payload.action === 'update') {
    if (!account) return response({ error: "Ce professeur n'a pas encore d'accès." }, 400)

    const authUpdate: Record<string, unknown> = {}
    const rowUpdate: Record<string, unknown> = {}
    if (email) {
      authUpdate.email = email
      authUpdate.email_confirm = true
      rowUpdate.login = login
    }
    if (password) authUpdate.password = password
    if (typeof payload.active === 'boolean') {
      authUpdate.ban_duration = payload.active ? 'none' : BAN_UNTIL_REACTIVATED
      rowUpdate.active = payload.active
    }
    if (Object.keys(authUpdate).length === 0) return response({ error: 'Rien à modifier.' }, 400)

    const { error: updateError } = await admin.auth.admin.updateUserById(account.user_id, authUpdate)
    if (updateError) return response({ error: authMessage(updateError.message) }, 400)

    if (Object.keys(rowUpdate).length > 0) {
      const { error: rowError } = await admin
        .from('teacher_accounts')
        .update(rowUpdate)
        .eq('user_id', account.user_id)
      if (rowError) return response({ error: rowError.message }, 400)
    }
    return response({ ok: true }, 200)
  }

  return response({ error: 'Action inconnue.' }, 400)
})
