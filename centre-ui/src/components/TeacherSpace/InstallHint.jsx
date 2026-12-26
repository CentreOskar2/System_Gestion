import { useSyncExternalStore } from 'react'
import { getInstallPrompt, onInstallPromptChange, showInstallPrompt } from '../../pwa'

const isInstalled = () =>
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true
const isIphone = () => /iphone|ipad|ipod/i.test(window.navigator.userAgent)

// Android propose l'installation par un bouton ; l'iPhone n'offre aucun moyen de
// la déclencher : on explique le geste.
export default function InstallHint() {
  const prompt = useSyncExternalStore(onInstallPromptChange, getInstallPrompt)
  if (isInstalled()) return null
  if (prompt) {
    return (
      <div className="prof-install">
        <p>Installez l’application pour l’ouvrir d’un geste depuis votre téléphone.</p>
        <button type="button" onClick={showInstallPrompt}>Installer l’application</button>
      </div>
    )
  }
  if (isIphone()) {
    return (
      <div className="prof-install">
        <p>Pour installer l’application : dans Safari, touchez <b>Partager</b>, puis <b>Sur l’écran d’accueil</b>.</p>
      </div>
    )
  }
  return null
}
