import { useEffect, useRef } from 'react'

export interface ShortcutHandlers {
  readonly toggleCommand: () => void
  readonly newTask: () => void
  readonly settings: () => void
  readonly cycleRegions: (backwards: boolean) => void
  readonly escape: () => void
}

/**
 * Window-level keyboard contract (design.md B5, checklist D6–D10):
 * Ctrl/Cmd+K command palette, Ctrl+N new task, Ctrl+, settings,
 * F6 / Shift+F6 focus movement, Esc dismiss.
 */
export function useGlobalShortcuts(handlers: ShortcutHandlers, enabled = true): void {
  const latest = useRef(handlers)
  latest.current = handlers

  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (event: KeyboardEvent): void => {
      const current = latest.current
      if (event.key === 'F6') {
        event.preventDefault()
        current.cycleRegions(event.shiftKey)
        return
      }
      if (event.key === 'Escape') {
        current.escape()
        return
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'k') {
        event.preventDefault()
        current.toggleCommand()
      } else if (key === 'n') {
        event.preventDefault()
        current.newTask()
      } else if (key === ',') {
        event.preventDefault()
        current.settings()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enabled])
}
