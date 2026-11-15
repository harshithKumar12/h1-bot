import { useState, type FormEvent } from 'react'
import './FeedbackForms.css'
import { api, ApiError } from '../api'
import { Field } from './Field'
import { SpinnerIcon } from './icons'

interface Errors {
  readonly email?: string
  readonly note?: string
  readonly form?: string
}

/**
 * The waitlist form (S11). One address is stored once; signing up again answers
 * `already_joined` instead of adding a duplicate row. The hidden `website` field
 * is the honeypot.
 */
export function WaitlistForm() {
  const [email, setEmail] = useState('')
  const [note, setNote] = useState('')
  const [website, setWebsite] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const [submitting, setSubmitting] = useState(false)
  const [joined, setJoined] = useState<'joined' | 'already_joined' | null>(null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const next: { email?: string; note?: string } = {}

    const trimmedEmail = email.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      next.email = 'Enter a valid email address.'
    }
    const trimmedNote = note.trim()
    if (trimmedNote.length > 1000) next.note = 'Keep the note under 1000 characters.'

    if (next.email || next.note) {
      setErrors(next)
      return
    }

    setErrors({})
    setSubmitting(true)
    try {
      const result = await api.joinWaitlist({
        email: trimmedEmail,
        ...(trimmedNote === '' ? {} : { note: trimmedNote }),
        ...(website === '' ? {} : { website }),
      })
      setJoined(result.status)
      setEmail('')
      setNote('')
    } catch (error) {
      setErrors({
        form: error instanceof ApiError ? error.message : 'Something went wrong. Try again.',
      })
    } finally {
      setSubmitting(false)
    }
  }

  if (joined !== null) {
    return (
      <p className="notice notice--ok" role="status">
        {joined === 'joined'
          ? 'You are on the list. We will write once when the first build is ready.'
          : 'That address is already on the list. Nothing else was added.'}
      </p>
    )
  }

  return (
    <form className="form" onSubmit={handleSubmit} noValidate>
      {errors.form ? (
        <p className="notice notice--error" role="alert">
          {errors.form}
        </p>
      ) : null}

      <Field
        id="waitlist-email"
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

      <div className="field">
        <label className="field__label" htmlFor="waitlist-note">
          Note (optional)
        </label>
        <textarea
          className="field__input form__textarea"
          id="waitlist-note"
          name="note"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          rows={3}
          maxLength={1000}
          aria-invalid={errors.note ? true : undefined}
          aria-describedby={errors.note ? 'waitlist-note-error' : 'waitlist-note-hint'}
        />
        {errors.note ? (
          <p className="field__error" id="waitlist-note-error">
            {errors.note}
          </p>
        ) : (
          <p className="field__hint" id="waitlist-note-hint">
            What would you like to do with H1Bot first?
          </p>
        )}
      </div>

      {/* Honeypot. Hidden from people and assistive technology; bots fill it. */}
      <div className="honeypot" aria-hidden="true">
        <label htmlFor="waitlist-website">Website</label>
        <input
          id="waitlist-website"
          name="website"
          type="text"
          value={website}
          onChange={(event) => setWebsite(event.target.value)}
          tabIndex={-1}
          autoComplete="off"
        />
      </div>

      <button className="button button--primary" type="submit" disabled={submitting}>
        {submitting ? <SpinnerIcon size={18} className="spin" /> : null}
        {submitting ? 'Joining…' : 'Join the waitlist'}
      </button>
    </form>
  )
}
