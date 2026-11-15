import { useCallback, useEffect, useRef, useState } from 'react'
import type { PairingCode } from '@h1bot/contracts'
import type { AccountRecord, Connectivity, DesktopDeps } from './data/types'
import type { Entitlement } from '@h1bot/contracts'
import { LINKS } from './config/links'
import { getNativeBridge } from './shell/native-window'
import { WindowShell } from './components/window/WindowShell'
import { SignInPage, type SignInState } from './components/signin/SignInPage'
import { DeviceAuthorizationPage, type DeviceState } from './components/signin/DeviceAuthorizationPage'
import { CodeEntryPage } from './components/signin/CodeEntryPage'
import { Workspace } from './components/workspace/Workspace'

export type Screen = 'starting' | 'signin' | 'code' | 'device' | 'workspace'

export interface AppProps {
  readonly deps: DesktopDeps
  readonly initialScreen?: Screen
  readonly initialSignInState?: SignInState
}

/** The parts of the desktop session that a refresh can change (F3). */
interface Session {
  readonly account: AccountRecord
  readonly entitlement: Entitlement
  readonly connectivity: Connectivity
}

/** A failed local-server call still has to say something useful. */
function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return fallback
}

/**
 * Auth gate (design.md B3) + workspace. Work renders only in `ready`
 * (here: `workspace`), after this computer holds a device credential.
 *
 * At launch the app asks the runtime to re-validate the stored credential
 * (`pairing.check()`): a valid credential goes straight to the workspace with
 * the account, plan and connectivity refreshed, and the pairing screens appear
 * only when there is no usable credential. Pairing codes are always minted by
 * the website and redeemed by the app, never the other way round.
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
  const [codeBusy, setCodeBusy] = useState(false)
  const [codeError, setCodeError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [session, setSession] = useState<Session>(() => ({
    account: deps.account,
    entitlement: deps.entitlement,
    connectivity: deps.connectivity,
  }))
  const timers = useRef<number[]>([])

  const clearTimers = (): void => {
    for (const timer of timers.current) window.clearTimeout(timer)
    timers.current = []
  }

  const schedule = (run: () => void, delay: number): void => {
    timers.current.push(window.setTimeout(run, delay))
  }

  useEffect(() => () => clearTimers(), [])

  /**
   * Re-read the account, plan and connectivity. The runtime keeps the last good
   * plan when the control plane is unreachable, so a failure here leaves the
   * cached values in place instead of blocking the workspace.
   */
  const refreshSession = useCallback(async (): Promise<void> => {
    const backend = deps.backend
    if (backend === undefined) return
    try {
      const snapshot = await backend.refresh()
      setSession({
        account: snapshot.account,
        entitlement: snapshot.entitlement,
        connectivity: snapshot.connectivity,
      })
    } catch {
      // Offline: keep the cached snapshot the runtime already handed us.
    }
  }, [deps.backend])

  // Launch gate: a stored credential that the control plane still accepts opens
  // the workspace directly; anything else shows the pairing screens (F3).
  useEffect(() => {
    if (screen !== 'starting') return
    let active = true
    void deps.pairing
      .check()
      .then(async (status) => {
        if (!active) return
        // A credential the control plane no longer accepts is not the same as
        // a signed-out computer: say it was removed and offer a fresh sign-in.
        if (status.state === 'revoked') {
          setSignInState('revoked')
          setScreen('signin')
          return
        }
        if (!status.paired) {
          setScreen('signin')
          return
        }
        await refreshSession()
        if (active) setScreen('workspace')
      })
      .catch(() => {
        if (active) setScreen('signin')
      })
    return () => {
      active = false
    }
  }, [screen, deps.pairing, refreshSession])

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
      // The shell already redeemed the code with the runtime. A successful
      // hand-off needs no confirmation screen: go straight to the workspace.
      if (payload.pairing?.ok === true) {
        setHandoffCode(null)
        setPairing(null)
        setDeviceState('approved')
        void refreshSession()
        setScreen('workspace')
        return
      }
      setHandoffCode(payload.code)
      setPairing(null)
      setDeviceState('waiting')
      setScreen('device')
    })
  }, [refreshSession])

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
    try {
      deps.openExternal(LINKS.account)
    } catch {
      setSignInState('browser_failed')
    }
  }

  const cancelSignIn = (): void => {
    clearTimers()
    setSignInState('idle')
    setNotice(null)
  }

  const finishPairing = (): void => {
    setDeviceState('approved')
    schedule(() => {
      // Show the workspace immediately; the refreshed plan arrives as a prop
      // update, and a failed refresh leaves the cached plan in place.
      void refreshSession()
      setScreen('workspace')
    }, 900)
  }

  /** Typed-code path: the app redeems the website's code (F4). */
  const redeemCode = async (code: string): Promise<void> => {
    setCodeBusy(true)
    setCodeError(null)
    try {
      const status = await deps.pairing.redeem(code.trim())
      if (!status.paired) {
        setCodeError('This pairing code is not valid. Start pairing again.')
        return
      }
      await refreshSession()
      setScreen('workspace')
    } catch (error) {
      setCodeError(messageOf(error, 'Could not pair this computer. Try again.'))
    } finally {
      setCodeBusy(false)
    }
  }

  const signOut = (): void => {
    clearTimers()
    setNotice(null)
    setCopied(false)
    setSignInState('idle')
    setDeviceState('waiting')
    setPairing(null)
    setHandoffCode(null)
    setCodeError(null)
    setScreen('signin')
  }

  const shownCode = handoffCode ?? pairing?.code ?? null
  const pairingUrl = shownCode === null ? LINKS.pairing : `${LINKS.pairing}?code=${shownCode}`

  return (
    <WindowShell>
      {() => {
        if (screen === 'starting') {
          return (
            <div className="signin signin--device">
              <div className="signin__center">
                <p className="signin__status" role="status">
                  <span className="spinner" aria-hidden="true" />
                  Opening H1bot…
                </p>
              </div>
            </div>
          )
        }

        if (screen === 'signin') {
          return (
            <SignInPage
              state={signInState}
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
                setCodeError(null)
                setScreen('code')
              }}
            />
          )
        }

        if (screen === 'code') {
          return (
            <CodeEntryPage
              busy={codeBusy}
              error={codeError}
              onSubmit={(code) => void redeemCode(code)}
              onOpenPage={() => deps.openExternal(LINKS.pairing)}
              onBack={() => {
                setCodeError(null)
                setScreen('signin')
              }}
            />
          )
        }

        if (screen === 'device') {
          return (
            <DeviceAuthorizationPage
              code={shownCode}
              state={deviceState}
              copied={copied}
              onCopyCode={() => {
                if (shownCode !== null) {
                  void copy(shownCode, 'Could not copy. Type the code shown above.')
                }
              }}
              onOpenPage={() => deps.openExternal(pairingUrl)}
              onApprove={finishPairing}
              onOpenWorkspace={() => {
                void refreshSession()
                setScreen('workspace')
              }}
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
            account={session.account}
            entitlement={session.entitlement}
            connectivity={session.connectivity}
            onSignOut={signOut}
          />
        )
      }}
    </WindowShell>
  )
}
