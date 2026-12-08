import { useEffect, useState } from 'react'

/**
 * Installation de l'appli sur l'écran d'accueil (PWA).
 * - Android / Chrome / Edge : le navigateur fournit l'événement « beforeinstallprompt »,
 *   qu'on garde pour afficher la vraie fenêtre d'installation au clic sur notre bouton.
 * - iPhone / iPad : Safari n'a pas cette fenêtre ; on affiche les étapes à suivre.
 * Ce module doit être importé tôt (main.tsx) : l'événement arrive souvent avant React.
 */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let deferred: BeforeInstallPromptEvent | null = null
let justInstalled = false
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault() // on affiche notre propre bouton
    deferred = e as BeforeInstallPromptEvent
    notify()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    justInstalled = true
    notify()
  })
}

export function isStandalone() {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

export function isIos() {
  const ua = navigator.userAgent
  // iPadOS se présente comme un Mac : on le repère à l'écran tactile
  return /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)
}

/** installed = déjà installée ; prompt = fenêtre d'installation dispo ; ios / manual = étapes à suivre */
export type InstallMode = 'installed' | 'prompt' | 'ios' | 'manual'

function currentMode(): InstallMode {
  if (justInstalled || isStandalone()) return 'installed'
  if (deferred) return 'prompt'
  return isIos() ? 'ios' : 'manual'
}

export function useInstall() {
  const [mode, setMode] = useState<InstallMode>(currentMode)
  useEffect(() => {
    const update = () => setMode(currentMode())
    listeners.add(update)
    update()
    return () => {
      listeners.delete(update)
    }
  }, [])

  /** Ouvre la fenêtre d'installation du navigateur. Renvoie false s'il faut afficher les étapes. */
  async function install(): Promise<boolean> {
    if (!deferred) return false
    const e = deferred
    await e.prompt()
    const { outcome } = await e.userChoice
    if (outcome === 'accepted') justInstalled = true
    deferred = null // l'événement ne peut servir qu'une fois
    notify()
    return true
  }

  return { mode, install }
}

const DISMISS_KEY = 'prono-install-banner-dismissed'
export function bannerDismissed() {
  try {
    return localStorage.getItem(DISMISS_KEY) === '1'
  } catch {
    return false
  }
}
export function dismissBanner() {
  try {
    localStorage.setItem(DISMISS_KEY, '1')
  } catch {
    // stockage indisponible (navigation privée) : tant pis, le bandeau reviendra
  }
}
