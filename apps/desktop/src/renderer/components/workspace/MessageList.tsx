import { useState } from 'react'
import type { ApprovalOutcome } from '@h1bot/contracts'
import type { AttachmentRecord, ThreadItem } from '../../data/types'
import { formatTime } from '../../lib/format'
import { Icon } from '../ui/Icon'
import { ApprovalCard } from './ApprovalCard'

export interface Props {
  readonly items: readonly ThreadItem[]
  readonly decidingId: string | null
  readonly onDecision: (row: Extract<ThreadItem, { kind: 'approval' }>, outcome: ApprovalOutcome) => void
}

function Attachments({ items }: { items: readonly AttachmentRecord[] }) {
  if (items.length === 0) return null
  return (
    <ul className="attachments" aria-label="Attachments">
      {items.map((item) => (
        <li key={item.id} className="attachment">
          <span className="attachment__icon" aria-hidden="true">
            <Icon name={item.kind === 'image' ? 'image' : item.kind === 'folder' ? 'folder' : 'file'} size={15} />
          </span>
          <span className="attachment__name">{item.name}</span>
          {item.sizeLabel === undefined ? null : <span className="attachment__size">{item.sizeLabel}</span>}
        </li>
      ))}
    </ul>
  )
}

function ToolRow({ item }: { item: Extract<ThreadItem, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false)
  const duration = item.durationMs === undefined ? null : `${(item.durationMs / 1000).toFixed(1)}s`
  return (
    <div className={`tool-row${open ? ' tool-row--open' : ''}`}>
      <button
        type="button"
        className="tool-row__head"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <Icon name="chevron-down" size={14} className="tool-row__chevron" />
        <span className="tool-row__name">{item.name}</span>
        <span className="tool-row__summary">{item.summary}</span>
        {duration === null ? null : <span className="tool-row__duration">{duration}</span>}
      </button>
      {open ? (
        <pre className="code tool-row__detail">
          <code>{item.detail}</code>
        </pre>
      ) : null}
    </div>
  )
}

function MessageItem({ item }: { item: Extract<ThreadItem, { kind: 'message' }> }) {
  if (item.role === 'agent') {
    return (
      <article className="msg msg--agent">
        <p className="msg__text">{item.text}</p>
        <Attachments items={item.attachments} />
        <span className="msg__time">{formatTime(item.ts)}</span>
      </article>
    )
  }
  return (
    <article className="msg msg--user">
      <span className="msg__label">You</span>
      <div className="msg__bubble">
        <p className="msg__text">{item.text}</p>
        <Attachments items={item.attachments} />
      </div>
      <span className="msg__time">{formatTime(item.ts)}</span>
    </article>
  )
}

export function MessageList({ items, decidingId, onDecision }: Props) {
  if (items.length === 0) {
    return (
      <div className="thread__empty">
        <Icon name="message" size={22} />
        <p>No messages yet. Give this bot a goal in the composer.</p>
      </div>
    )
  }

  return (
    <div className="messages">
      {items.map((item) => {
        switch (item.kind) {
          case 'message':
            return <MessageItem key={item.id} item={item} />
          case 'tool':
            return <ToolRow key={item.id} item={item} />
          case 'checkpoint':
            return (
              <div key={item.id} className="checkpoint">
                <span className="checkpoint__rule" aria-hidden="true" />
                <p className="checkpoint__label">
                  <Icon name="check" size={13} />
                  {item.label}
                </p>
                <span className="checkpoint__rule" aria-hidden="true" />
              </div>
            )
          case 'approval':
            return (
              <ApprovalCard
                key={item.id}
                row={item}
                busy={decidingId === item.id}
                onDecision={onDecision}
              />
            )
        }
      })}
    </div>
  )
}
