/**
 * Where a connector's opaque pagination cursor lives between ticks.
 *
 * The loop reads the cursor before each poll and writes the result back. The
 * default keeps it in memory; the desktop backs the same port with a SQLite
 * table so a restart resumes at the stored page instead of re-scanning from the
 * beginning of the mailbox or calendar.
 */
export interface CursorStore {
  get(connectorId: string): string | null | Promise<string | null>
  set(connectorId: string, cursor: string | null): void | Promise<void>
}

export class InMemoryCursorStore implements CursorStore {
  private readonly cursors = new Map<string, string | null>()

  get(connectorId: string): string | null {
    return this.cursors.get(connectorId) ?? null
  }

  set(connectorId: string, cursor: string | null): void {
    this.cursors.set(connectorId, cursor)
  }
}
