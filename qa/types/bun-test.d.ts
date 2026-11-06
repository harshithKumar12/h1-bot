/**
 * The repo installs only `@types/node` and does not typecheck package tests.
 * QA typechecks every file, so this declares the small `bun:test` surface the
 * suite uses. Runtime behaviour always comes from Bun itself.
 */
interface ImportMeta {
  /** Absolute path of the importing file's directory (Bun). */
  readonly dir: string
  /** Absolute path of the importing file (Bun). */
  readonly file: string
}

declare module 'bun:test' {  type MaybePromise<T> = T | Promise<T>
  type Fn = () => MaybePromise<unknown>

  interface Matchers<R = void> {
    not: Matchers<R>
    resolves: Matchers<R>
    rejects: Matchers<R>
    toBe(expected: unknown): R
    toEqual(expected: unknown): R
    toStrictEqual(expected: unknown): R
    toBeTruthy(): R
    toBeFalsy(): R
    toBeNull(): R
    toBeUndefined(): R
    toBeDefined(): R
    toBeNaN(): R
    toContain(expected: unknown): R
    toContainEqual(expected: unknown): R
    toHaveLength(expected: number): R
    toHaveProperty(path: string, value?: unknown): R
    toBeGreaterThan(expected: number): R
    toBeGreaterThanOrEqual(expected: number): R
    toBeLessThan(expected: number): R
    toBeLessThanOrEqual(expected: number): R
    toBeCloseTo(expected: number, precision?: number): R
    toBeInstanceOf(expected: unknown): R
    toMatch(expected: string | RegExp): R
    toMatchObject(expected: unknown): R
    toThrow(expected?: string | RegExp | Error): R
    toThrowError(expected?: string | RegExp | Error): R
    toHaveBeenCalled(): R
    toHaveBeenCalledTimes(expected: number): R
    toHaveBeenCalledWith(...expected: unknown[]): R
  }

  interface AsymmetricMatchers {
    any(constructor: unknown): unknown
    anything(): unknown
    arrayContaining(items: readonly unknown[]): unknown
    objectContaining(items: Record<string, unknown>): unknown
    stringContaining(value: string): unknown
    stringMatching(value: string | RegExp): unknown
  }

  export function describe(name: string, fn: Fn): void
  export function test(name: string, fn: Fn, timeout?: number): void
  export function it(name: string, fn: Fn, timeout?: number): void
  export function beforeEach(fn: Fn): void
  export function afterEach(fn: Fn): void
  export function beforeAll(fn: Fn): void
  export function afterAll(fn: Fn): void
  export function expect(value: unknown, message?: string): Matchers
  export const jest: {
    fn(implementation?: (...args: unknown[]) => unknown): {
      (...args: unknown[]): unknown
      mock: { calls: unknown[][]; results: unknown[] }
    }
    spyOn(target: object, method: string): { mockRestore(): void }
  }
}
