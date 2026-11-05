/**
 * Server-sent-events parsing for the local runtime API.
 *
 * The server writes `id:`/`event:`/`data:` frames separated by a blank line and
 * uses `:` comment lines as keep-alives. This parser is incremental so a frame
 * split across two network chunks is still delivered once.
 */

export interface SseMessage {
  readonly id?: string
  readonly event?: string
  readonly data: string
}

export class SseParser {
  private buffer = ''

  push(chunk: string): SseMessage[] {
    this.buffer += chunk
    const messages: SseMessage[] = []
    for (;;) {
      const boundary = findBoundary(this.buffer)
      if (boundary === null) break
      const raw = this.buffer.slice(0, boundary.index)
      this.buffer = this.buffer.slice(boundary.index + boundary.length)
      const message = parseFrame(raw)
      if (message !== null) messages.push(message)
    }
    return messages
  }

  /** Flush a final frame when the stream closes without a blank line. */
  flush(): SseMessage[] {
    const raw = this.buffer
    this.buffer = ''
    const message = parseFrame(raw)
    return message === null ? [] : [message]
  }
}

function findBoundary(value: string): { index: number; length: number } | null {
  const lf = value.indexOf('\n\n')
  const crlf = value.indexOf('\r\n\r\n')
  if (lf === -1 && crlf === -1) return null
  if (crlf !== -1 && (lf === -1 || crlf < lf)) return { index: crlf, length: 4 }
  return { index: lf, length: 2 }
}

function parseFrame(raw: string): SseMessage | null {
  if (raw.trim() === '') return null
  let id: string | undefined
  let event: string | undefined
  const data: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (line === '' || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
    switch (field) {
      case 'id':
        id = value
        break
      case 'event':
        event = value
        break
      case 'data':
        data.push(value)
        break
      default:
        break
    }
  }
  if (data.length === 0) return null
  return {
    ...(id === undefined ? {} : { id }),
    ...(event === undefined ? {} : { event }),
    data: data.join('\n'),
  }
}
