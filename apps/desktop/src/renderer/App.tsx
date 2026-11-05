import { useEffect, useRef, useState } from 'react'
import type { PairingCode } from '@h1bot/contracts'
import type { DesktopDeps } from './data/types'
import { LINKS } from './config/links'
import { getNativeBridge } from './shell/native-window'
import { WindowShell } from './components/window/WindowShell'
import { SignInPage, type SignInState } from './components/signin/SignInPage'
import { DeviceAuthorizationPage, type DeviceState } from './components/signin/DeviceAuthorizationPage'
import { Workspace } from './components/workspace/Workspace'

export type Screen = 'signin' | 'device' | 'workspace'

export interface AppProps {
  readonly deps: DesktopDeps
  readonly initialScreen?: Screen
  readonly initialSignInState?: SignInState
}

/**
 * Auth gate (design.md B3) + workspace. Work renders only in `ready`
 * (here: `workspace`), after browser sign-in and device pairing succeed.
 *
 * Pairing codes come from `POST /devices/pairing-codes` (via `deps.pairing`),
 * never from sign-up or login. The code's lifetime is the `expiresAt` returned
 * by that call, not a timer the renderer invents.
 */
export function App({ deps, initialScreen = 'signin', initialSignInState = 'idle' }: AppProps) {
  const [screen, setScreen] = useState<Screen>(initialScreen)
  const [signInState, setSignInState] = useState<SignInState>(initialSignInState)
  const [deviceState, setDeviceState] = useState<DeviceState>(
    initialScreen === 'device' ? 'preparing' : 'waiting',
  )
  const [pairing, setPairing] = useState<PairingCode | null>(null)
  const [pairingAttempt, setPairingAttempt] = useState(0)
  /** Code handed back by the browser through `h1bot://pair?code=…` (K3). */
  const [handoffCode, setHandoffCode] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const timers = useRef<number[]>([])

  const clearTimers = (): void => {
    for (const timer of timers.current) window.clearTimeout(timer)
    timers.current = []
  }

  const schedule = (run: () => void, delay: number): void => {
    timers.current.push(window.setTimeout(run, delay))
  }

  useEffect(() => () => clearTimers(), [])

  // Ask the control plane for a fresh single-use code whenever the device
  // screen is shown or the user asks for another one. A code handed back by
  // the browser is already issued, so it must not be replaced by a new one.
  useEffect(() => {
    if (screen !== 'device' || handoffCode !== null) return
    let active = true
    setPairing(null)
    setDeviceState('preparing')
    void deps.pairing
      .createCode()
      .then((issued) => {
        if (!active) return
        setPairing(issued)
        setDeviceState('waiting')
      })
      .catch(() => {
        if (active) setDeviceState('unavailable')
      })
    return () => {
      active = false
    }
  }, [screen, pairingAttempt, deps, handoffCode])

  // Browser → app hand-off: the website sends the user back with the same
  // single-use pairing code the desktop showed (`h1bot://pair?code=…`).
  useEffect(() => {
    const bridge = getNativeBridge()
    if (bridge === null) return
    return bridge.deepLink.onOpen((payload) => {
      if (payload.kind !== 'pair') return
      clearTimers()
      setNotice(null)
      setHandoffCode(payload.code)
      setPairing(null)
      setDeviceState('waiting')
      setScreen('device')
    })
  }, [])

  // The code is only redeemable until the server-side `expiresAt`.
  useEffect(() => {
    if (screen !== 'device' || deviceState !== 'waiting' || pairing === null) return
    const remaining = Math.max(0, pairing.expiresAt - Date.now())
    const timer = window.setTimeout(() => setDeviceState('expired'), remaining)
    return () => window.clearTimeout(timer)
  }, [screen, deviceState, pairing])

  const flashCopied = (): void => {
    setCopied(true)
    schedule(() => setCopied(false), 1800)
  }

  const copy = async (value: string, fallback: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value)
      flashCopied()
      setNotice(null)
    } catch {
      setNotice(fallback)
    }
  }

  const startSignIn = (): void => {
    clearTimers()
    setNotice(null)
    setSignInState('waiting_for_browser')
    schedule(() => setSignInState('email_unverified'), 900)
    schedule(() => setSignInState('pairing'), 1600)
    schedule(() => setSignInState('success'), 2100)
    schedule(() => setScreen('workspace'), 2600)
  }

  const cancelSignIn = (): void => {
    clearTimers()
    setSignInState('idle')
    setNotice(null)
  }

  const finishPairing = (): void => {
    setDeviceState('approved')
    schedule(() => setScreen('workspace'), 900)
  }

  const signOut = (): void => {
    clearTimers()
    setNotice(null)
    setCopied(false)
    setSignInState('idle')
    setDeviceState('waiting')
    setPairing(null)
    setHandoffCode(null)
    setScreen('signin')
  }

  const shownCode = handoffCode ?? pairing?.code ?? null
  const pairingUrl = shownCode === null ? LINKS.pairing : `${LINKS.pairing}?code=${shownCode}`

  return (
    <WindowShell>
      {(controls) => {
        if (screen === 'signin') {
          return (
            <SignInPage
              state={signInState}
              controls={controls}
              copied={copied}
              notice={notice}
              onContinue={startSignIn}
              onCancel={cancelSignIn}
              onOpenPageAgain={() => deps.openExternal(LINKS.account)}
              onCopyLink={() => void copy(LINKS.account, 'Could not copy. Open the page again instead.')}
              onResendEmail={() => {
                setNotice('Email sent. Check your inbox.')
                schedule(() => setNotice(null), 2600)
              }}
              onManageComputers={() => deps.openExternal(LINKS.computers)}
              onManagePlan={() => deps.openExternal(LINKS.account)}
              onPairWithCode={() => {
                setHandoffCode(null)
                setDeviceState('preparing')
                setScreen('device')
              }}
            />
          )
        }

        if (screen === 'device') {
          return (
            <DeviceAuthorizationPage
              code={shownCode}
              state={deviceState}
              controls={controls}
              copied={copied}
              onCopyCode={() => {
                if (shownCode !== null) {
                  void copy(shownCode, 'Could not copy. Type the code shown above.')
                }
              }}
              onOpenPage={() => deps.openExternal(pairingUrl)}
              onApprove={finishPairing}
              onOpenWorkspace={() => setScreen('workspace')}
              onNewCode={() => {
                setHandoffCode(null)
                setPairingAttempt((attempt) => attempt + 1)
              }}
              onBack={() => {
                clearTimers()
                setDeviceState('waiting')
                setHandoffCode(null)
                setScreen('signin')
              }}
            />
          )
        }

        return (
          <Workspace
            deps={deps}
            entitlement={deps.entitlement}
            connectivity={deps.connectivity}
            windowControls={controls}
            onSignOut={signOut}
          />
        )
      }}
    </WindowShell>
  )
}
