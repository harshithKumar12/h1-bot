import { badRequest } from '../http/errors.js'
import { FEEDBACK_CATEGORIES, type FeedbackCategory } from './store.js'

/**
 * Input rules for the public feedback and waitlist endpoints.
 *
 * Every value is treated as plain text: control characters are removed, length
 * is capped, and nothing is stored as HTML. Output encoding happens at each
 * boundary instead — React text nodes on the site, JSON here, RFC 4180 plus a
 * formula guard for the admin CSV. `escapeHtml` is exported for any future HTML
 * rendering path so there is one correct implementation to reuse.
 */

export const FEEDBACK_MESSAGE_MAX = 4000
export const WAITLIST_NOTE_MAX = 1000
export const EMAIL_MAX = 254
export const APP_VERSION_MAX = 64

export interface FeedbackInput {
  readonly category: FeedbackCategory
  readonly message: string
  readonly email: string | null
  readonly appVersion: string | null
}

export interface WaitlistInput {
  readonly email: string
  readonly note: string | null
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function asRecord(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw badRequest('invalid_body', 'Request body must be a JSON object.')
  }
  return body as Record<string, unknown>
}

/** Removes NUL/C0 control characters but keeps newlines and tabs. */
function cleanText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    // The control characters are the point: strip them before storage.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
}

function requiredText(value: unknown, field: string, code: string, max: number): string {
  if (typeof value !== 'string') {
    throw badRequest(code, `${field} is required.`)
  }
  const text = cleanText(value).trim()
  if (text === '') {
    throw badRequest(code, `${field} is required.`)
  }
  if (text.length > max) {
    throw badRequest(code, `${field} must be at most ${max} characters.`)
  }
  return text
}

function optionalText(value: unknown, field: string, code: string, max: number): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw badRequest(code, `${field} must be text.`)
  }
  const text = cleanText(value).trim()
  if (text === '') return null
  if (text.length > max) {
    throw badRequest(code, `${field} must be at most ${max} characters.`)
  }
  return text
}

function emailValue(value: unknown, required: boolean): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) throw badRequest('invalid_email', 'Enter a valid email address.')
    return null
  }
  if (typeof value !== 'string') {
    throw badRequest('invalid_email', 'Enter a valid email address.')
  }
  const email = cleanText(value).trim().toLowerCase()
  if (email === '') {
    if (required) throw badRequest('invalid_email', 'Enter a valid email address.')
    return null
  }
  if (email.length > EMAIL_MAX || !EMAIL_PATTERN.test(email)) {
    throw badRequest('invalid_email', 'Enter a valid email address.')
  }
  return email
}

export function parseFeedbackInput(body: unknown): FeedbackInput {
  const record = asRecord(body)
  const rawCategory = record['category']
  const category =
    typeof rawCategory === 'string' && (FEEDBACK_CATEGORIES as readonly string[]).includes(rawCategory)
      ? (rawCategory as FeedbackCategory)
      : null
  if (category === null) {
    throw badRequest(
      'invalid_category',
      `Choose one of: ${FEEDBACK_CATEGORIES.join(', ')}.`,
    )
  }

  return {
    category,
    message: requiredText(record['message'], 'Message', 'invalid_message', FEEDBACK_MESSAGE_MAX),
    email: emailValue(record['email'], false),
    appVersion: optionalText(record['appVersion'], 'App version', 'invalid_app_version', APP_VERSION_MAX),
  }
}

export function parseWaitlistInput(body: unknown): WaitlistInput {
  const record = asRecord(body)
  return {
    email: emailValue(record['email'], true) as string,
    note: optionalText(record['note'], 'Note', 'invalid_note', WAITLIST_NOTE_MAX),
  }
}

export function parseRemovalInput(body: unknown): { readonly email: string } {
  const record = asRecord(body)
  return { email: emailValue(record['email'], true) as string }
}

/**
 * A bot that fills the hidden `website` field gets the normal success response
 * but nothing is written. A human leaves it empty.
 */
export function isHoneypotFilled(body: unknown): boolean {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false
  const value = (body as Record<string, unknown>)['website']
  if (value === undefined || value === null) return false
  if (typeof value !== 'string') return true
  return value.trim() !== ''
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character)
}

/**
 * One CSV cell: always quoted, embedded quotes doubled, and a leading formula
 * character neutralised so a spreadsheet treats the value as text.
 */
export function csvCell(value: string | number | null): string {
  const raw = value === null ? '' : String(value)
  const guarded = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  return `"${guarded.replaceAll('"', '""')}"`
}

/** RFC 4180 CSV with a UTF-8 BOM so Excel opens non-ASCII text correctly. */
export function toCsv(headers: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | null>>): string {
  const lines = [headers, ...rows].map((row) => row.map(csvCell).join(','))
  return `${'\uFEFF'}${lines.join('\r\n')}\r\n`
}
