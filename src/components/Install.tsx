import { useState } from 'react'
import { bannerDismissed, dismissBanner, useInstall, type InstallMode } from '../install'

/** Fenêtre avec les étapes d'installation quand le navigateur n'a pas de bouton automatique. */
function InstallHelp({ mode, onClose }: { mode: InstallMode; onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card" role="dialog" aria-modal="true" aria-labelledby="install-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="install-title">📲 Installer Prono Rugby</h2>
        {mode === 'ios' ? (
          <ol className="install-steps">
            <li>
              Dans <strong>Safari</strong>, touche le bouton <strong>Partager</strong>{' '}
              <span className="share-icon" aria-hidden>
                <svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 3v12M7 8l5-5 5 5M5 12v8h14v-8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </span>{' '}
              (en bas de l’écran sur iPhone, en haut sur iPad).
            </li>
            <li>Fais défiler et choisis <strong>« Sur l’écran d’accueil »</strong>.</li>
            <li>Touche <strong>« Ajouter »</strong> en haut à droite.</li>
          </ol>
        ) : (
          <ol className="install-steps">
            <li>Ouvre le <strong>menu du navigateur</strong> (les trois points ⋮ en haut à droite).</li>
            <li>Choisis <strong>« Installer l’application »</strong> ou <strong>« Ajouter à l’écran d’accueil »</strong>.</li>
            <li>Confirme avec <strong>« Installer »</strong>.</li>
          </ol>
        )}
        <p className="muted small">
          {mode === 'ios'
            ? 'Sur iPhone, l’installation se fait depuis Safari (ou Chrome à partir d’iOS 16.4, via le même bouton Partager).'
            : 'Sur Android, Chrome affiche souvent directement le bouton « Installer ».'}{' '}
          L’icône Prono Rugby apparaîtra ensuite sur ton écran d’accueil, comme une vraie appli.
        </p>
        <button className="btn primary" onClick={onClose}>J’ai compris</button>
      </div>
    </div>
  )
}

/** Bouton « Installer l'appli » : vraie fenêtre d'installation si possible, sinon les étapes. */
export function InstallButton({ className = 'btn', label = '📲 Installer l’appli sur mon téléphone' }: { className?: string; label?: string }) {
  const { mode, install } = useInstall()
  const [help, setHelp] = useState(false)
  if (mode === 'installed') return <p className="info">✅ L’appli est installée sur cet appareil.</p>
  return (
    <>
      <button className={className} onClick={async () => { if (!(await install())) setHelp(true) }}>
        {label}
      </button>
      {help && <InstallHelp mode={mode} onClose={() => setHelp(false)} />}
    </>
  )
}

/** Bandeau discret en haut de l'appli, jusqu'à installation ou fermeture. */
export function InstallBanner() {
  const { mode, install } = useInstall()
  const [hidden, setHidden] = useState(bannerDismissed)
  const [help, setHelp] = useState(false)
  // Sur ordinateur, on ne le montre que si le navigateur propose vraiment l'installation
  const mobile = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
  if (mode === 'installed' || hidden || (!mobile && mode !== 'prompt')) return null
  return (
    <div className="install-banner">
      <img src="/icon-192.png" alt="" width={36} height={36} />
      <span>Installe <strong>Prono Rugby</strong> sur ton téléphone</span>
      <button className="btn primary small-btn" onClick={async () => { if (!(await install())) setHelp(true) }}>
        Installer
      </button>
      <button className="close" aria-label="Fermer" onClick={() => { dismissBanner(); setHidden(true) }}>✕</button>
      {help && <InstallHelp mode={mode} onClose={() => setHelp(false)} />}
    </div>
  )
}
