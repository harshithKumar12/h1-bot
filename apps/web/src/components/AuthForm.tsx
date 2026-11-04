import { useState, type FormEvent } from 'react'
import { api, ApiError } from '../api'
import type { AuthSession } from '../api/generated/types'
import { Field } from './Field'
import { SpinnerIcon } from './icons'
import { TRIAL_DAYS } from '../content/plans'

export interface Props {
  readonly mode: 'signup' | 'signin'
  /** Called with the session once the control plane (or the mock) accepts it. */
  readonly onSuccess: (session: AuthSession) => void
  readonly submitLabel?: string
}

interface Errors {
  readonly email?: string
  readonly password?: string
  readonly form?: string
}

/**
 * The account form used by sign-up, sign-in and the pairing page. It talks only
 * to the account endpoints of the control-plane contract; it never handles a
 * model provider key.
 */
export function AuthForm({ mode, onSuccess, submitLabel }: Props) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const [submitting, setSubmitting] = useState(false)

  const isSignup = mode === 'signup'

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const next: { email?: string; password?: string } = {}

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      next.email = 'Enter a valid email address.'
    }
    if (password.length < (isSignup ? 8 : 1)) {
      next.password = isSignup ? 'Use at least 8 characters.' : 'Enter your password.'
    }
    if (next.email || next.password) {
      setErrors(next)
      return
    }

    setErrors({})
    setSubmitting(true)
    try {
      const session = isSignup
        ? await api.signup({ email: email.trim(), password })
        : await api.login({ email: email.trim(), password })
      onSuccess(session)
    } catch (error) {
      if (error instanceof ApiError) {
        setErrors({ form: error.message })
      } else {
        setErrors({ form: 'Something went wrong. Try again.' })
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form className="form" onSubmit={handleSubmit} noValidate>
      {errors.form ? (
        <p className="notice notice--error" role="alert">
          {errors.form}
        </p>
      ) : null}

      <Field
        id={isSignup ? 'signup-email' : 'signin-email'}
        label="Email"
        type="email"
        value={email}
        onChange={setEmail}
        autoComplete="email"
        inputMode="email"
        placeholder="you@example.com"
        error={errors.email}
        required
      />

      <Field
        id={isSignup ? 'signup-password' : 'signin-password'}
        label="Password"
        type="password"
        value={password}
        onChange={setPassword}
        autoComplete={isSignup ? 'new-password' : 'current-password'}
        hint={isSignup ? 'At least 8 characters.' : undefined}
        error={errors.password}
        minLength={isSignup ? 8 : undefined}
        required
      />

      <button className="button button--primary button--block" type="submit" disabled={submitting}>
        {submitting ? <SpinnerIcon size={18} className="spin" /> : null}
        {submitting
          ? isSignup
            ? 'Creating your account…'
            : 'Signing in…'
          : (submitLabel ?? (isSignup ? 'Create account and start trial' : 'Sign in'))}
      </button>

      {isSignup ? (
        <p className="field__hint">
          The {TRIAL_DAYS}-day trial starts now. No card needed. You use your own model key inside
          the desktop app.
        </p>
      ) : null}
    </form>
  )
}
