import { render, type RenderResult } from '@testing-library/react'
import { vi, type Mock } from 'vitest'
import type { DesktopDeps } from '../src/renderer/data/types'
import type { DesktopDepsOptions } from '../src/renderer/data/mock-workspace'
import { createDesktopDeps } from '../src/renderer/data/mock-workspace'
import { Workspace, type WorkspaceProps } from '../src/renderer/components/workspace/Workspace'

/** Fixed clock so relative times ("4m ago") are deterministic. */
export const NOW = 1_700_000_000_000

export async function makeDeps(options: DesktopDepsOptions = {}): Promise<DesktopDeps> {
  return createDesktopDeps({ now: NOW, openExternal: () => undefined, ...options })
}

export function renderWorkspace(
  deps: DesktopDeps,
  props: Partial<WorkspaceProps> = {},
): RenderResult & { onSignOut: Mock } {
  const onSignOut = vi.fn()
  const result = render(<Workspace deps={deps} onSignOut={onSignOut} {...props} />)
  return { ...result, onSignOut }
}
