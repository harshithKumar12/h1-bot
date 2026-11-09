import { useEffect, useRef } from 'react'

export interface ShortcutHandlers {
  /** Ctrl/Cmd+Shift+P: command palette. */
  readonly toggleCommand: () => void
  /** Ctrl/Cmd+K: focus the bot search field (design-desktop §5). */
  readonly focusSearch: () => void
  /** Ctrl/Cmd+N: new bot. */
  readonly newTask: () => void
  /** Ctrl/Cmd+,: settings. */
  readonly settings: () => void
  /** Ctrl/Cmd+J: show or hide the work panel (design-desktop §6). */
  readonly togglePanel: () => void
  readonly cycleRegions: (backwards: boolean) => void
  readonly escape: () => void
}

/**
 * Window-level keyboard contract (docs/design-desktop.md §5, §6, §8):
 * Ctrl+K focuses bot search, Ctrl+Shift+P opens the command palette,
 * Ctrl+N starts work, Ctrl+, opens settings, Ctrl+J toggles the work panel,
 * F6 / Shift+F6 move focus, Esc dismisses overlays and returns to the composer.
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
        current.focusSearch()
      } else if (key === 'j') {
        event.preventDefault()
        current.togglePanel()
      } else if (key === 'p' && event.shiftKey) {
        event.preventDefault()
        current.toggleCommand()
      } else if (key === 'n' && !event.shiftKey) {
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
