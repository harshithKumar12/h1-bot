import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { BotRecord } from '../../data/types'
import { relativeTime } from '../../lib/format'
import { Icon, type IconName } from '../ui/Icon'
import { Avatar } from '../ui/Avatar'

export interface PaletteAction {
  readonly id: string
  readonly label: string
  readonly hint?: string
  readonly icon: IconName
  readonly run: () => void
}

export interface Props {
  readonly bots: readonly BotRecord[]
  readonly pendingByBot: Readonly<Record<string, number>>
  readonly now: number
  readonly actions: readonly PaletteAction[]
  readonly onClose: () => void
  readonly onSelectBot: (botId: string) => void
}

interface Entry {
  readonly id: string
  readonly label: string
  readonly hint?: string
  readonly icon: IconName
  readonly bot?: BotRecord
  readonly run: () => void
}

export function CommandPalette({ bots, pendingByBot, now, actions, onClose, onSelectBot }: Props) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const entries = useMemo<Entry[]>(() => {
    const botEntries = bots.map<Entry>((bot) => ({
      id: `bot:${bot.id}`,
      label: `Open ${bot.name}`,
      hint: `${(pendingByBot[bot.id] ?? 0) > 0 ? 'Needs you · ' : ''}${relativeTime(bot.lastActivityAt, now)}`,
      icon: 'bot',
      bot,
      run: () => onSelectBot(bot.id),
    }))
    return [
      ...actions.map<Entry>((action) => ({
        id: `action:${action.id}`,
        label: action.label,
        icon: action.icon,
        ...(action.hint === undefined ? {} : { hint: action.hint }),
        run: action.run,
      })),
      ...botEntries,
    ]
  }, [actions, bots, now, onSelectBot, pendingByBot])

  const normalised = query.trim().toLowerCase()
  const filtered = entries.filter(
    (entry) => normalised === '' || `${entry.label} ${entry.hint ?? ''}`.toLowerCase().includes(normalised),
  )
  const current = filtered[Math.min(active, Math.max(filtered.length - 1, 0))]

  const choose = (entry: Entry | undefined): void => {
    if (entry === undefined) return
    onClose()
    entry.run()
  }

  return createPortal(
    <div className="overlay overlay--top" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette__search">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
            }}
            placeholder="Search bots and run a command"
            aria-label="Search bots and commands"
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setActive((value) => (filtered.length === 0 ? 0 : (value + 1) % filtered.length))
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setActive((value) => (filtered.length === 0 ? 0 : (value - 1 + filtered.length) % filtered.length))
              } else if (event.key === 'Enter') {
                event.preventDefault()
                choose(current)
              } else if (event.key === 'Escape') {
                event.stopPropagation()
                onClose()
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>

        <ul className="palette__list" aria-label="Results">
          {filtered.map((entry, index) => (
            <li key={entry.id}>
              <button
                type="button"
                className={`palette__item${index === active ? ' palette__item--active' : ''}`}
                onClick={() => choose(entry)}
                onMouseEnter={() => setActive(index)}
              >
                {entry.bot === undefined ? (
                  <span className="palette__icon">
                    <Icon name={entry.icon} size={16} />
                  </span>
                ) : (
                  <Avatar name={entry.bot.name} initials={entry.bot.initials} tint={entry.bot.tint} size="sm" />
                )}
                <span className="palette__label">{entry.label}</span>
                {entry.hint === undefined ? null : <span className="palette__hint">{entry.hint}</span>}
              </button>
            </li>
          ))}
        </ul>

        {filtered.length === 0 ? <p className="palette__empty">No bots or commands match “{query}”.</p> : null}

        <footer className="palette__foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>Enter</kbd> open
          </span>
          <span>
            <kbd>Esc</kbd> close
          </span>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
