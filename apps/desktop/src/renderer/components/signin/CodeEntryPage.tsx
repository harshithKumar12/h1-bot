import { useState } from 'react'
import { Icon } from '../ui/Icon'
import { Logo } from '../ui/Logo'

export interface Props {
  readonly busy: boolean
  /** A message from the redeem call; already safe to show. */
  readonly error: string | null
  readonly onSubmit: (code: string) => void
  readonly onOpenPage: () => void
  readonly onBack: () => void
}

/**
 * Typed-code fallback for the browser hand-off (design-desktop §7). The website
 * mints the code, the app redeems it: this screen never asks the device to mint
 * anything, so a code typed here has to be one the account page just showed.
 */
export function CodeEntryPage(props: Props) {
  const [code, setCode] = useState('')

  return (
    <div className="signin signin--device">
      <header className="signin__head">
        <Logo />
      </header>

      <div className="signin__center">
        <section className="device glass-card" aria-labelledby="code-title">
          <h1 id="code-title" className="device__title">
            Enter your pairing code
          </h1>
          <p className="device__text">
            Open the pairing page in your browser, sign in, and type the code it shows. The code is single use and
            expires automatically.
          </p>

          <form
            className="form"
            onSubmit={(event) => {
              event.preventDefault()
              if (props.busy) return
              props.onSubmit(code)
            }}
          >
            <label className="field">
              <span className="field__label">Pairing code</span>
              <input
                type="text"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="The code shown in your browser"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                aria-label="Pairing code"
                disabled={props.busy}
              />
            </label>

            {props.error === null ? null : (
              <p className="signin__status" role="alert">
                {props.error}
              </p>
            )}

            <button
              type="submit"
              className="btn btn--primary btn--wide"
              disabled={props.busy || code.trim() === ''}
            >
              {props.busy ? 'Pairing…' : 'Pair this computer'}
            </button>
          </form>

          <div className="device__actions">
            <button type="button" className="btn btn--glass" onClick={props.onOpenPage}>
              Open the pairing page
              <Icon name="external" size={14} />
            </button>
          </div>

          <div className="signin__foot">
            <button type="button" className="link-btn" onClick={props.onBack}>
              Back
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
