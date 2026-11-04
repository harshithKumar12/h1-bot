import { useEffect, useRef, useState } from 'react'
import type { DesktopDeps } from './data/types'
import { ACCOUNT_URL, COMPUTERS_URL, PAIRING_LINK } from './lib/links'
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

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function pickCodeChar(): string {
  return CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)] ?? 'A'
}

function generateCode(): string {
  return `${pickCodeChar()}${pickCodeChar()}${pickCodeChar()}-${pickCodeChar()}${pickCodeChar()}${pickCodeChar()}`
}

/**
 * Auth gate (design.md B3) + workspace. Work renders only in `ready`
 * (here: `workspace`), after browser sign-in and device pairing succeed.
 */
export function App({ deps, initialScreen = 'signin', initialSignInState = 'idle' }: AppProps) {
  const [screen, setScreen] = useState<Screen>(initialScreen)
  const [signInState, setSignInState] = useState<SignInState>(initialSignInState)
  const [deviceState, setDeviceState] = useState<DeviceState>('waiting')
  const [pairingCode, setPairingCode] = useState(generateCode)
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
    setScreen('signin')
  }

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
              onOpenPageAgain={() => deps.openExternal(ACCOUNT_URL)}
              onCopyLink={() => void copy(ACCOUNT_URL, 'Could not copy. Open the page again instead.')}
              onResendEmail={() => {
                setNotice('Email sent. Check your inbox.')
                schedule(() => setNotice(null), 2600)
              }}
              onManageComputers={() => deps.openExternal(COMPUTERS_URL)}
              onManagePlan={() => deps.openExternal(ACCOUNT_URL)}
              onPairWithCode={() => {
                setDeviceState('waiting')
                setScreen('device')
              }}
            />
          )
        }

        if (screen === 'device') {
          return (
            <DeviceAuthorizationPage
              code={pairingCode}
              state={deviceState}
              controls={controls}
              copied={copied}
              onCopyCode={() => void copy(pairingCode, 'Could not copy. Type the code shown above.')}
              onOpenPage={() => deps.openExternal(`${PAIRING_LINK}?code=${pairingCode}`)}
              onApprove={finishPairing}
              onOpenWorkspace={() => setScreen('workspace')}
              onNewCode={() => {
                setPairingCode(generateCode())
                setDeviceState('waiting')
              }}
              onBack={() => {
                clearTimers()
                setDeviceState('waiting')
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
