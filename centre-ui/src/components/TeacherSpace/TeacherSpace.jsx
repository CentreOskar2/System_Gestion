import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { setUnsavedWork } from '../../pwa'
import Icon from '../Icon'
import ClassAttendance from './ClassAttendance'
import ClassGrades from './ClassGrades'
import InstallHint from './InstallHint'
import { classKey, fetchTeacherClasses, hasGrades } from './teacherSpaceApi'
import './TeacherSpace.css'

const longDate = () =>
  new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())

// Saisies de l'onglet Notes, à part de celles du pointage.
const gradesKey = (key) => `${key}:notes`

// Espace professeur : ses classes, puis le pointage du jour ou les notes d'une
// classe. La classe ouverte est dans l'adresse, pour que le bouton « retour » du téléphone
// ramène à la liste au lieu de quitter l'application.
export default function TeacherSpace() {
  const { profile, signOut } = useAuth()
  const [params, setParams] = useSearchParams()
  const [classes, setClasses] = useState(null)
  const [error, setError] = useState('')
  // Saisies non enregistrées, par classe puis par élève (ou par note) : revenir
  // à la liste, changer d'onglet ou de classe ne fait rien perdre.
  const [drafts, setDrafts] = useState({})

  const load = useCallback(() => {
    fetchTeacherClasses()
      .then((rows) => {
        setClasses(rows)
        setError('')
      })
      .catch((err) => setError(err.message))
  }, [])
  useEffect(load, [load])

  const pendingOf = (key) => Object.keys(drafts[key] || {}).length
  const hasDrafts = Object.keys(drafts).some((key) => pendingOf(key) > 0)

  useEffect(() => {
    setUnsavedWork(hasDrafts)
    if (!hasDrafts) return undefined
    const warn = (event) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      setUnsavedWork(false)
    }
  }, [hasDrafts])

  const setClassDraft = useCallback((key, update) => {
    setDrafts((all) => ({ ...all, [key]: update(all[key] || {}) }))
  }, [])

  const leave = () => {
    if (hasDrafts && !window.confirm("Une saisie n'est pas enregistrée. Se déconnecter quand même ?")) return
    signOut()
  }

  const openKey = params.get('classe')
  const opened = classes?.find((item) => classKey(item) === openKey)

  if (opened) {
    const onGrades = hasGrades(opened) && params.get('vue') === 'notes'
    const View = onGrades ? ClassGrades : ClassAttendance
    const draftKey = onGrades ? gradesKey(openKey) : openKey
    return (
      <View
        key={draftKey}
        item={opened}
        draft={drafts[draftKey] || {}}
        setDraft={setClassDraft}
        draftKey={draftKey}
        onBack={() => setParams({}, { replace: true })}
        tabs={hasGrades(opened) && (
          <nav className="prof-tabs" aria-label="Pointage ou notes">
            <button
              type="button"
              aria-current={onGrades ? undefined : 'page'}
              onClick={() => setParams({ classe: openKey }, { replace: true })}
            >
              Pointage{pendingOf(openKey) > 0 && <i title="Non enregistré">●</i>}
            </button>
            <button
              type="button"
              aria-current={onGrades ? 'page' : undefined}
              onClick={() => setParams({ classe: openKey, vue: 'notes' }, { replace: true })}
            >
              Notes{pendingOf(gradesKey(openKey)) > 0 && <i title="Non enregistré">●</i>}
            </button>
          </nav>
        )}
      />
    )
  }

  return (
    <div className="prof-space">
      <header className="prof-top">
        <img src="/oskar-logo.png" alt="" />
        <div>
          <h1>{profile?.first_name} {profile?.last_name}</h1>
          <p>{longDate()}</p>
        </div>
        <button type="button" onClick={leave} aria-label="Se déconnecter"><Icon name="logout" /></button>
      </header>

      <main className="prof-main">
        <h2>Mes classes</h2>
        {error ? (
          <div className="prof-message is-error" role="alert">
            <p>{error}</p>
            <button type="button" onClick={load}>Réessayer</button>
          </div>
        ) : classes === null ? (
          <p className="prof-message">Chargement de vos classes...</p>
        ) : classes.length === 0 ? (
          <p className="prof-message">Aucune classe ne vous est affectée. Contactez l’administration.</p>
        ) : (
          <ul className="prof-classes">
            {classes.map((item) => {
              const key = classKey(item)
              return (
                <li key={key}>
                  <button type="button" onClick={() => setParams({ classe: key })}>
                    <span>
                      <b>{item.group_name}</b>
                      <small>{[item.subject_name, item.level_name].filter(Boolean).join(' · ')}</small>
                      {pendingOf(key) > 0 && <em>Pointage non enregistré</em>}
                      {pendingOf(gradesKey(key)) > 0 && <em>Notes non enregistrées</em>}
                    </span>
                    <i>{item.student_count} élève{item.student_count > 1 ? 's' : ''}</i>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        <InstallHint />
      </main>
    </div>
  )
}
