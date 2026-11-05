/**
 * Tiny path router. Patterns use `{name}` for one segment, e.g. `/device/{id}`.
 * No framework: the handler is a plain `(Request) => Response` function, which
 * keeps tests free of a listening socket.
 */
export interface RouteContext {
  readonly request: Request
  readonly url: URL
  readonly params: Readonly<Record<string, string>>
}

export type RouteHandler = (context: RouteContext) => Promise<Response>

interface RouteEntry {
  readonly method: string
  readonly pattern: string
  readonly segments: readonly string[]
  readonly handler: RouteHandler
}

export interface RouteMatch {
  readonly handler: RouteHandler
  readonly params: Readonly<Record<string, string>>
}

export interface MethodMismatch {
  readonly allowed: readonly string[]
}

function splitPath(pathname: string): string[] {
  return pathname.split('/').filter((segment) => segment !== '')
}

export class Router {
  private readonly routes: RouteEntry[] = []

  add(method: string, pattern: string, handler: RouteHandler): this {
    this.routes.push({ method: method.toUpperCase(), pattern, segments: splitPath(pattern), handler })
    return this
  }

  /** Returns a match or a method mismatch (for 405) or both empty (for 404). */
  match(method: string, pathname: string): RouteMatch | MethodMismatch {
    const requested = splitPath(pathname)
    const allowed = new Set<string>()

    for (const route of this.routes) {
      const params = matchSegments(route.segments, requested)
      if (params === null) continue
      if (route.method !== method.toUpperCase()) {
        allowed.add(route.method)
        continue
      }
      return { handler: route.handler, params }
    }

    if (allowed.size > 0) return { allowed: [...allowed] }
    return { allowed: [] }
  }
}

function matchSegments(pattern: readonly string[], requested: readonly string[]): Record<string, string> | null {
  if (pattern.length !== requested.length) return null
  const params: Record<string, string> = {}
  for (let index = 0; index < pattern.length; index += 1) {
    const expected = pattern[index]
    const actual = requested[index]
    if (expected === undefined || actual === undefined) return null
    if (expected.startsWith('{') && expected.endsWith('}')) {
      if (actual === '') return null
      try {
        params[expected.slice(1, -1)] = decodeURIComponent(actual)
      } catch {
        return null
      }
      continue
    }
    if (expected !== actual) return null
  }
  return params
}
