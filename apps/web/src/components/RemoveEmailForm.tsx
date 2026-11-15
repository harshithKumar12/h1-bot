import { useState, type FormEvent } from 'react'
import './FeedbackForms.css'
import { api, ApiError } from '../api'
import { Field } from './Field'
import { SpinnerIcon } from './icons'

/**
 * The removal request (S11). The API answers `ok` whether or not the address was
 * on the list, so this page must not claim that it found one.
 */
export function RemoveEmailForm() {
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const trimmed = email.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError('Enter a valid email address.')
      return
    }

    setError(null)
    setSubmitting(true)
    try {
      await api.removeFromWaitlist({ email: trimmed })
      setDone(true)
      setEmail('')
    } catch (caught) {
      setError(
        caught instanceof ApiError ? caught.message : 'Something went wrong. Try again.',
      )
    } finally {
      setSubmitting(false)
    }
  }

  if (done) {
    return (
      <p className="notice notice--ok" role="status">
        If that address was on the list, it has been removed.
      </p>
    )
  }

  return (
    <form className="form" onSubmit={handleSubmit} noValidate>
      <Field
        id="waitlist-remove-email"
        label="Email to remove"
        type="email"
        value={email}
        onChange={setEmail}
        autoComplete="email"
        inputMode="email"
        placeholder="you@example.com"
        error={error ?? undefined}
        required
      />
      <button className="button button--ghost" type="submit" disabled={submitting}>
        {submitting ? <SpinnerIcon size={18} className="spin" /> : null}
        {submitting ? 'Removing…' : 'Remove my email'}
      </button>
    </form>
  )
}
