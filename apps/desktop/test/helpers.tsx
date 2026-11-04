import { render, type RenderResult } from '@testing-library/react'
import { vi, type Mock } from 'vitest'
import type { DesktopDeps } from '../src/renderer/data/types'
import type { DesktopDepsOptions } from '../src/renderer/data/mock-workspace'
import { createDesktopDeps } from '../src/renderer/data/mock-workspace'
import type { WindowControls } from '../src/renderer/components/window/WindowShell'
import { Workspace, type WorkspaceProps } from '../src/renderer/components/workspace/Workspace'

/** Fixed clock so relative times ("4m ago") are deterministic. */
export const NOW = 1_700_000_000_000

export function makeControls(overrides: Partial<WindowControls> = {}): WindowControls {
  return {
    close: () => undefined,
    minimize: () => undefined,
    restore: () => undefined,
    toggleMaximize: () => undefined,
    minimized: false,
    maximized: false,
    ...overrides,
  }
}

export async function makeDeps(options: DesktopDepsOptions = {}): Promise<DesktopDeps> {
  return createDesktopDeps({ now: NOW, openExternal: () => undefined, ...options })
}

export function renderWorkspace(
  deps: DesktopDeps,
  props: Partial<WorkspaceProps> = {},
): RenderResult & { onSignOut: Mock } {
  const onSignOut = vi.fn()
  const result = render(
    <Workspace deps={deps} windowControls={makeControls()} onSignOut={onSignOut} {...props} />,
  )
  return { ...result, onSignOut }
}
