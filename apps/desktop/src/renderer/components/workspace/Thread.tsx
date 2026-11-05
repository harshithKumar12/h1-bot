import { useEffect, useRef, useState } from 'react'
import type { ApprovalOutcome, Task } from '@h1bot/contracts'
import type { BannerModel } from '../../lib/plan'
import { PERMISSION_LABELS, modelLabel, type BotRecord, type ThreadItem } from '../../data/types'
import { Icon } from '../ui/Icon'
import { Avatar } from '../ui/Avatar'
import { StatusPill } from '../ui/StatusPill'
import { Banner } from '../ui/Banner'
import { MessageList } from './MessageList'
import { Composer, type SendInput } from './Composer'

export interface Props {
  readonly bot: BotRecord
  readonly items: readonly ThreadItem[]
  readonly task: Task | null
  readonly banners: readonly BannerModel[]
  readonly locked: boolean
  readonly lockedReason: string | null
  readonly decidingId: string | null
  readonly onDecision: (row: Extract<ThreadItem, { kind: 'approval' }>, outcome: ApprovalOutcome) => void
  readonly onSend: (input: SendInput) => Promise<boolean>
  readonly onEditBot: () => void
  readonly onNewTask: () => void
  readonly onManagePlan: () => void
  readonly onOpenSettings: () => void
}

export function Thread({
  bot,
  items,
  task,
  banners,
  locked,
  lockedReason,
  decidingId,
  onDecision,
  onSend,
  onEditBot,
  onNewTask,
  onManagePlan,
  onOpenSettings,
}: Props) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const [unseen, setUnseen] = useState(false)
  const lastCount = useRef(items.length)

  useEffect(() => {
    setAtBottom(true)
    setUnseen(false)
    lastCount.current = items.length
    const element = scrollRef.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [bot.id])

  useEffect(() => {
    if (items.length === lastCount.current) return
    lastCount.current = items.length
    const element = scrollRef.current
    if (element === null) return
    if (atBottom) {
      element.scrollTop = element.scrollHeight
    } else {
      setUnseen(true)
    }
  }, [items.length, atBottom])

  const jumpToLatest = (): void => {
    const element = scrollRef.current
    if (element !== null) element.scrollTop = element.scrollHeight
    setAtBottom(true)
    setUnseen(false)
  }

  return (
    <section className="pane thread" aria-label={`Conversation with ${bot.name}`} tabIndex={-1} data-region="thread">
      <header className="thread__head">
        <div className="thread__identity">
          <Avatar name={bot.name} initials={bot.initials} tint={bot.tint} size="sm" />
          <div className="thread__titles">
            <div className="thread__title-row">
              <h1 className="thread__title">{bot.name}</h1>
              <StatusPill status={task?.state ?? bot.status} />
            </div>
            <p className="thread__meta">
              <span className="thread__meta-item" title={bot.workspaceDir}>
                <Icon name="folder" size={13} />
                {bot.workspaceDir}
              </span>
              <span className="thread__meta-item">
                <Icon name="shield" size={13} />
                {PERMISSION_LABELS[bot.permissionLevel]}
              </span>
              <span className="thread__meta-item">
                <Icon name="key" size={13} />
                {modelLabel(bot.model)}
              </span>
            </p>
          </div>
        </div>
        <div className="thread__actions">
          <button type="button" className="icon-btn" onClick={onEditBot} aria-label={`Edit ${bot.name}`} title="Edit bot">
            <Icon name="pencil" size={17} />
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onNewTask}>
            <Icon name="plus" size={15} />
            New task
          </button>
        </div>
      </header>

      {banners.length > 0 ? (
        <div className="thread__banners">
          {banners.map((banner) => (
            <Banner key={banner.id} banner={banner} onManagePlan={onManagePlan} />
          ))}
        </div>
      ) : null}

      {bot.standingInstructions.trim() === '' ? null : (
        <details className="instructions">
          <summary>Standing instructions</summary>
          <p>{bot.standingInstructions}</p>
        </details>
      )}

      <div className="thread__scroll" ref={scrollRef} onScroll={(event) => {
        const element = event.currentTarget
        const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 48
        setAtBottom(nearBottom)
        if (nearBottom) setUnseen(false)
      }}>
        <div className="thread__column">
          <MessageList items={items} decidingId={decidingId} onDecision={onDecision} />
        </div>
      </div>

      {!atBottom ? (
        <button type="button" className="jump-latest" onClick={jumpToLatest}>
          <Icon name="arrow-right" size={14} className="jump-latest__icon" />
          {unseen ? 'New activity · Jump to latest' : 'Jump to latest'}
        </button>
      ) : null}

      <div className="thread__composer">
        <Composer
          bot={bot}
          locked={locked}
          lockedReason={lockedReason}
          onSend={onSend}
          onOpenSettings={onOpenSettings}
        />
      </div>
    </section>
  )
}
