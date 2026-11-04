/**
 * Minimal ambient declaration for Bun's built-in SQLite driver. The registry is
 * unavailable for this offline build, so `bun-types` cannot be installed; this
 * covers exactly the surface `@h1bot/runtime` uses. Runtime execution is Bun.
 */
declare module 'bun:sqlite' {
  export type SqlValue = string | number | bigint | boolean | null | Uint8Array

  export interface RunResult {
    readonly changes: number
    readonly lastInsertRowid: number | bigint
  }

  export interface Statement {
    run(...params: SqlValue[]): RunResult
    get(...params: SqlValue[]): unknown
    all(...params: SqlValue[]): unknown[]
    finalize(): void
  }

  export interface DatabaseOptions {
    readonly create?: boolean
    readonly readonly?: boolean
    readonly readwrite?: boolean
    readonly strict?: boolean
  }

  export class Database {
    constructor(filename?: string, options?: DatabaseOptions)
    exec(sql: string): void
    prepare(sql: string): Statement
    query(sql: string): Statement
    transaction<T>(fn: (...args: never[]) => T): (...args: never[]) => T
    close(throwOnError?: boolean): void
    serialize(): Uint8Array
  }
}
