/**
 * The slice of Bun's runtime API the QA harness calls (`spawn`, `serve`,
 * `file`). `bun-test.d.ts` declares the test runner surface; this file keeps the
 * runtime declarations explicit instead of pulling all of `@types/bun`, which
 * the repo does not install at the root.
 */
interface BunFile extends Blob {
  exists(): Promise<boolean>
}

interface BunSubprocess {
  readonly exited: Promise<number>
  readonly stderr: ReadableStream<Uint8Array> | null
}

interface BunServeOptions {
  readonly hostname?: string
  readonly port?: number
  fetch(request: Request): Response | Promise<Response>
}

interface BunServer {
  readonly port: number
  stop(closeActiveConnections?: boolean): void
}

declare const Bun: {
  spawn(
    cmd: readonly string[],
    options?: {
      readonly cwd?: string
      readonly env?: Record<string, string | undefined>
      readonly stdout?: 'pipe' | 'inherit'
      readonly stderr?: 'pipe' | 'inherit'
    },
  ): BunSubprocess
  serve(options: BunServeOptions): BunServer
  file(path: string): BunFile
}
