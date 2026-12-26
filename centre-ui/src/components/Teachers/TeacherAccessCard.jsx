import { useEffect, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { loginToEmail } from '../../utils/loginId'
import { whatsappLink } from '../Accounting/delinquenciesApi'
import { callTeacherAccount, fetchTeacherAccount, generatePassword } from './teacherAccountApi'

const accessMessage = (teacher, login, password) =>
  `Bonjour ${teacher.firstName} ${teacher.lastName},\n\n` +
  `Voici votre accès au pointage du Centre Oskar :\n` +
  `${window.location.origin}\n\n` +
  `Identifiant : ${login}\n` +
  `Mot de passe : ${password}\n\n` +
  `Ne partagez pas ce mot de passe.`

// Accès du professeur au pointage depuis son téléphone. Réservé au super admin,
// comme la création des autres comptes.
export default function TeacherAccessCard({ teacher }) {
  const { role } = useAuth()
  const [state, setState] = useState(null) // { account, missing }
  const [login, setLogin] = useState(teacher.phone || '')
  const [password, setPassword] = useState(generatePassword)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Identifiants à transmettre : le mot de passe n'est plus jamais relisible ensuite.
  const [toSend, setToSend] = useState(null)
  const allowed = role === 'super_admin'

  useEffect(() => {
    if (!allowed) return undefined
    let cancelled = false
    fetchTeacherAccount(teacher.id)
      .then((next) => { if (!cancelled) setState(next) })
      .catch((err) => { if (!cancelled) setError(err.message) })
    return () => { cancelled = true }
  }, [teacher.id, allowed])

  if (!allowed) return null

  const account = state?.account
  const run = async (body, after) => {
    setBusy(true)
    setError('')
    try {
      await callTeacherAccount({ teacher_id: teacher.id, ...body })
      after?.()
      setState(await fetchTeacherAccount(teacher.id))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const submit = (event) => {
    event.preventDefault()
    if (!loginToEmail(login)) {
      setError('Identifiant invalide : un numéro de téléphone (06…) ou un email.')
      return
    }
    run({ action: account ? 'update' : 'create', login: login.trim(), password }, () => {
      setToSend({ login: login.trim(), password })
      setEditing(false)
    })
  }
  const startEditing = () => {
    setLogin(account.login)
    setPassword(generatePassword())
    setToSend(null)
    setEditing(true)
  }

  const link = toSend ? whatsappLink(teacher.phone, accessMessage(teacher, toSend.login, toSend.password)) : ''

  return (
    <article className="teacher-profile-card teacher-access">
      <h2>Accès mobile (pointage)</h2>
      {state?.missing ? (
        <p>Exécutez d’abord la migration <b>051_securite_et_espace_professeur.sql</b> dans l’éditeur SQL de Supabase.</p>
      ) : !state ? (
        !error && <p>Chargement...</p>
      ) : (
        <>
          {!account && <p>Le professeur pointe lui-même ses élèves depuis son téléphone. Il ne voit que ses classes : ni paiements, ni téléphone des parents.</p>}
          {!teacher.active && <p>Ce professeur est inactif : son accès est coupé tant qu’il n’est pas réactivé.</p>}
          {account && !editing && (
            <div className="teacher-access-row">
              <span>Identifiant : <b>{account.login}</b></span>
              <span className={`teacher-status ${account.active ? 'active' : ''}`}>{account.active ? 'Accès ouvert' : 'Accès coupé'}</span>
              <button type="button" disabled={busy} onClick={startEditing}>Changer l’identifiant ou le mot de passe</button>
              <button type="button" disabled={busy} onClick={() => run({ action: 'update', active: !account.active }, () => setToSend(null))}>
                {account.active ? 'Couper l’accès' : 'Rouvrir l’accès'}
              </button>
            </div>
          )}
          {(!account || editing) && (
            <form onSubmit={submit}>
              <label>Téléphone ou email
                <input value={login} onChange={(event) => setLogin(event.target.value)} autoComplete="off" required />
              </label>
              <label>{account ? 'Nouveau mot de passe' : 'Mot de passe'} (8 caractères minimum)
                <input value={password} onChange={(event) => setPassword(event.target.value)} minLength={8} autoComplete="off" required />
              </label>
              <div className="teacher-access-row">
                <button type="submit" className="is-primary" disabled={busy}>{busy ? 'Enregistrement...' : account ? 'Enregistrer' : 'Créer l’accès'}</button>
                {editing && <button type="button" disabled={busy} onClick={() => setEditing(false)}>Annuler</button>}
              </div>
            </form>
          )}
          {toSend && (
            <div className="teacher-access-send" role="status">
              <p>Accès enregistré. Notez le mot de passe, il ne sera plus affiché : <b>{toSend.login}</b> / <b>{toSend.password}</b></p>
              {link && <a href={link} target="_blank" rel="noreferrer">Envoyer au professeur par WhatsApp</a>}
            </div>
          )}
        </>
      )}
      {error && <p className="teacher-access-error" role="alert">{error}</p>}
    </article>
  )
}
