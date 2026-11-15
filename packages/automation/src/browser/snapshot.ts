import type { BrowserElement, BrowserSnapshot } from '@h1bot/contracts'

/**
 * The one script the driver ever evaluates (X4).
 *
 * It is a fixed constant: no caller text is interpolated, so there is nothing a
 * model or an API client could turn into injected JavaScript. It tags visible
 * interactive elements with a stable handle (`data-h1bot-ref`) and returns the
 * page text plus those elements. Actions then address a ref, never a selector
 * the caller supplied.
 */
export const SNAPSHOT_SCRIPT = `(() => {
  const SELECTOR = 'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[role="checkbox"],[role="tab"],[contenteditable="true"]'
  for (const old of document.querySelectorAll('[data-h1bot-ref]')) old.removeAttribute('data-h1bot-ref')
  const isVisible = (el) => {
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }
  const textOf = (el) => {
    const raw = el.getAttribute('aria-label') || el.getAttribute('alt') || (el.innerText || '') ||
      el.getAttribute('placeholder') || el.getAttribute('name') || el.getAttribute('title') || el.value || ''
    return String(raw).replace(/\\s+/g, ' ').trim().slice(0, 160)
  }
  const roleOf = (el) => {
    const explicit = el.getAttribute('role')
    if (explicit) return explicit
    const tag = el.tagName.toLowerCase()
    if (tag === 'a') return 'link'
    if (tag === 'button' || tag === 'summary') return 'button'
    if (tag === 'select') return 'combobox'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      if (type === 'password') return 'password'
      if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return 'button'
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'search') return 'searchbox'
      return 'textbox'
    }
    return 'generic'
  }
  const elements = []
  let index = 0
  for (const el of document.querySelectorAll(SELECTOR)) {
    if (!isVisible(el)) continue
    index += 1
    const ref = 'e' + index
    el.setAttribute('data-h1bot-ref', ref)
    elements.push({ ref, role: roleOf(el), name: textOf(el), tag: el.tagName.toLowerCase() })
    if (elements.length >= 400) break
  }
  const body = document.body
  const text = (body ? (body.innerText || '') : '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 12000)
  return { url: location.href, title: document.title || '', text, elements }
})()`

export const MAX_SNAPSHOT_TEXT = 12_000
export const MAX_SNAPSHOT_ELEMENTS = 400

/**
 * Parse what the fixed script returned. Everything is re-validated here because
 * the page is untrusted input: a ref that is not `e<number>` is dropped rather
 * than passed back to an action, and the text is capped again.
 */
export function parseSnapshot(raw: unknown, sessionId: string, at: number): BrowserSnapshot {
  const record = isRecord(raw) ? raw : {}
  const url = typeof record.url === 'string' ? record.url : 'about:blank'
  const title = typeof record.title === 'string' ? record.title.slice(0, 300) : ''
  const text = typeof record.text === 'string' ? record.text.slice(0, MAX_SNAPSHOT_TEXT) : ''
  const elements: BrowserElement[] = []
  const seen = new Set<string>()
  if (Array.isArray(record.elements)) {
    for (const item of record.elements) {
      if (elements.length >= MAX_SNAPSHOT_ELEMENTS) break
      if (!isRecord(item)) continue
      const ref = typeof item.ref === 'string' ? item.ref : ''
      if (!/^e\d{1,4}$/.test(ref) || seen.has(ref)) continue
      seen.add(ref)
      const role = typeof item.role === 'string' ? item.role.slice(0, 40) : 'generic'
      const name = typeof item.name === 'string' ? item.name.slice(0, 160) : undefined
      const tag = typeof item.tag === 'string' ? item.tag.slice(0, 40) : undefined
      elements.push({
        ref,
        role,
        ...(name === undefined || name === '' ? {} : { name }),
        ...(tag === undefined || tag === '' ? {} : { tag }),
      })
    }
  }
  return { sessionId, url, title, text, elements, at }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
