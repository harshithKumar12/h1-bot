import './Field.css'
import type { ChangeEvent } from 'react'

export interface Props {
  readonly id: string
  readonly label: string
  readonly type?: 'text' | 'email' | 'password'
  readonly value: string
  readonly onChange: (value: string) => void
  readonly autoComplete?: string
  readonly placeholder?: string
  readonly hint?: string
  readonly error?: string
  readonly required?: boolean
  readonly minLength?: number
  readonly inputMode?: 'text' | 'email'
  readonly spellCheck?: boolean
}

/** One labelled input, with its hint or error wired to the field by id. */
export function Field({
  id,
  label,
  type = 'text',
  value,
  onChange,
  autoComplete,
  placeholder,
  hint,
  error,
  required = false,
  minLength,
  inputMode,
  spellCheck,
}: Props) {
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined

  function handleChange(event: ChangeEvent<HTMLInputElement>): void {
    onChange(event.target.value)
  }

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <input
        className="field__input"
        id={id}
        name={id}
        type={type}
        value={value}
        onChange={handleChange}
        autoComplete={autoComplete}
        placeholder={placeholder}
        required={required}
        minLength={minLength}
        inputMode={inputMode}
        spellCheck={spellCheck}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      {error ? (
        <p className="field__error" id={`${id}-error`}>
          {error}
        </p>
      ) : hint ? (
        <p className="field__hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  )
}
