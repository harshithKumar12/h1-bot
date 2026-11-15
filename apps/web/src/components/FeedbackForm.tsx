import { useState, type FormEvent } from 'react'
import './FeedbackForms.css'
import { api, ApiError, FEEDBACK_CATEGORIES, type FeedbackCategory } from '../api'
import { Field } from './Field'
import { SpinnerIcon } from './icons'

const CATEGORY_LABELS: Readonly<Record<FeedbackCategory, string>> = {
  bug: 'Something is broken',
  idea: 'An idea or request',
  praise: 'Something worked well',
  other: 'Something else',
}

interface Errors {
  readonly message?: string
  readonly email?: string
  readonly form?: string
}

/**
 * The feedback form (S11). Text is sent as plain text and rendered back as text,
 * so nothing here builds HTML. The hidden `website` field is the honeypot: a
 * person never sees it and leaves it empty.
 */
export function FeedbackForm() {
  const [category, setCategory] = useState<FeedbackCategory>('bug')
  const [message, setMessage] = useState('')
  const [email, setEmail] = useState('')
  const [website, setWebsite] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const [submitting, setSubmitting] = useState(false)
  const [sent, setSent] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const next: { message?: string; email?: string } = {}

    const trimmed = message.trim()
    if (trimmed === '') next.message = 'Write a message.'
    else if (trimmed.length > 4000) next.message = 'Keep the message under 4000 characters.'

    const trimmedEmail = email.trim()
    if (trimmedEmail !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      next.email = 'Enter a valid email address.'
    }

    if (next.message || next.email) {
      setErrors(next)
      return
    }

    setErrors({})
    setSubmitting(true)
    try {
      await api.submitFeedback({
        category,
        message: trimmed,
        ...(trimmedEmail === '' ? {} : { email: trimmedEmail }),
        ...(website === '' ? {} : { website }),
      })
      setSent(true)
      setMessage('')
      setEmail('')
    } catch (error) {
      setErrors({
        form: error instanceof ApiError ? error.message : 'Something went wrong. Try again.',
      })
    } finally {
      setSubmitting(false)
    }
  }

  if (sent) {
    return (
      <p className="notice notice--ok" role="status">
        Thank you — your feedback is with us. If you left an email address, a reply may follow.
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

      <div className="field">
        <label className="field__label" htmlFor="feedback-category">
          What is this about?
        </label>
        <select
          className="field__input form__select"
          id="feedback-category"
          name="category"
          value={category}
          onChange={(event) => setCategory(event.target.value as FeedbackCategory)}
        >
          {FEEDBACK_CATEGORIES.map((value) => (
            <option key={value} value={value}>
              {CATEGORY_LABELS[value]}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label className="field__label" htmlFor="feedback-message">
          Message
        </label>
        <textarea
          className="field__input form__textarea"
          id="feedback-message"
          name="message"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          rows={6}
          maxLength={4000}
          required
          aria-invalid={errors.message ? true : undefined}
          aria-describedby={errors.message ? 'feedback-message-error' : 'feedback-message-hint'}
        />
        {errors.message ? (
          <p className="field__error" id="feedback-message-error">
            {errors.message}
          </p>
        ) : (
          <p className="field__hint" id="feedback-message-hint">
            What happened, and what you expected instead, is the most useful thing to include.
          </p>
        )}
      </div>

      <Field
        id="feedback-email"
        label="Email (optional)"
        type="email"
        value={email}
        onChange={setEmail}
        autoComplete="email"
        inputMode="email"
        placeholder="you@example.com"
        hint="Only if you would like a reply."
        error={errors.email}
      />

      {/* Honeypot. Hidden from people and assistive technology; bots fill it. */}
      <div className="honeypot" aria-hidden="true">
        <label htmlFor="feedback-website">Website</label>
        <input
          id="feedback-website"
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
        {submitting ? 'Sending…' : 'Send feedback'}
      </button>
    </form>
  )
}
