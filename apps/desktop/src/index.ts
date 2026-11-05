/**
 * @h1bot/desktop-app — owns: S3 renderer UI (packaging by S9).
 * The renderer talks to the runtime only through the frozen RuntimePort;
 * `mock-workspace.ts` supplies bot/thread/routine data until S4/S7 merge.
 */
export const PACKAGE = '@h1bot/desktop-app'
export const OWNER = 'S3 (shell by S9)'

export function describe(): string {
  return `${PACKAGE} (owner: ${OWNER})`
}

export { App, type AppProps, type Screen } from './renderer/App'
export { Workspace, type WorkspaceProps } from './renderer/components/workspace/Workspace'
export { createDesktopDeps, previewEntitlement, type DesktopDepsOptions } from './renderer/data/mock-workspace'
export type { DesktopDeps } from './renderer/data/types'
