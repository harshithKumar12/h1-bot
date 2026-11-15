import { useEffect, useRef, useState } from 'react'
import type { ApprovalOutcome, Task } from '@h1bot/contracts'
import type { BannerModel } from '../../lib/plan'
import {
  PERMISSION_LABELS,
  type BotRecord,
  type LiveStep,
  type ThreadItem,
} from '../../data/types'
import type { VoiceInput } from '../../data/transcription'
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
  readonly liveSteps: readonly LiveStep[]
  readonly pendingApprovals: number
  readonly banners: readonly BannerModel[]
  readonly locked: boolean
  readonly lockedReason: string | null
  /** Set when nothing is configured to run a model; blocks the composer (F4). */
  readonly modelProblem?: string | null
  /** Push-to-talk (D15); absent unless the transcription flag is on. */
  readonly voice?: VoiceInput
  readonly readOnly: boolean
  readonly decidingId: string | null
  /** True while a parked task whose ask can no longer be answered is restarting. */
  readonly resuming: boolean
  readonly panelOpen: boolean
  readonly hasToolActivity: boolean
  readonly onDecision: (row: Extract<ThreadItem, { kind: 'approval' }>, outcome: ApprovalOutcome) => void
  /** Continues a task that is waiting on an ask nobody can answer any more (S10 D2). */
  readonly onResume: () => void
  readonly onSend: (input: SendInput) => Promise<boolean>
  readonly onEditBot: () => void
  readonly onDeleteBot: () => void
  readonly onManagePlan: () => void
  readonly onOpenSettings: () => void
  readonly onOpenHarness: () => void
  readonly onTogglePanel: () => void
}

/** One-line status for the thread header (design-desktop §5). */
function statusLine(bot: BotRecord, task: Task | null, pending: number): string {
  if (pending > 0) return 'Waiting for approval'
  // A parked task with no open ask cannot be decided: it is waiting to resume,
  // not waiting for a human (S10 D2).
  if (task?.state === 'waiting_approval') return 'Paused'
  if (task?.state === 'running' || bot.status === 'running') return 'Working'
  if (task?.state === 'queued') return 'Queued'
  if (task?.state === 'paused' || bot.status === 'paused') return 'Paused'
  if (task?.state === 'failed') return 'Failed'
  if (task?.state === 'cancelled') return 'Cancelled'
  if (task?.state === 'done' || bot.status === 'idle') return 'Idle'
  return 'Idle'
}

/** Inline task card: goal, collapsible todo list, step counter. */
function TaskCard({
  task,
  liveSteps,
  pendingApprovals,
}: {
  task: Task
  liveSteps: readonly LiveStep[]
  pendingApprovals: number
}) {
  const done = liveSteps.filter((step) => step.done).length
  return (
    <details className="task-card" open={pendingApprovals > 0}>
      <summary className="task-card__head">
        <Icon name="list-check" size={15} />
        <StatusPill status={task.state} />
        <span className="task-card__goal">{task.goal}</span>
        <span className="task-card__count">
          {liveSteps.length === 0 ? 'No steps yet' : `${done} of ${liveSteps.length} steps`}
        </span>
        <Icon name="chevron-down" size={14} className="task-card__chevron" />
      </summary>
      <div className="task-card__body">
        {liveSteps.length === 0 ? (
          <p className="muted">This task has not reported any steps.</p>
        ) : (
          <ol className="todo">
            {liveSteps.map((step) => (
              <li key={step.id} className={`todo__item${step.done ? ' todo__item--done' : ''}`}>
                <span className="todo__marker" aria-hidden="true">
                  {step.done ? <Icon name="check" size={11} /> : null}
                </span>
                <span>{step.label}</span>
                <span className="visually-hidden">{step.done ? 'done' : 'not done yet'}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </details>
  )
}

export function Thread({
  bot,
  items,
  task,
  liveSteps,
  pendingApprovals,
  banners,
  locked,
  lockedReason,
  modelProblem = null,
  readOnly,
  decidingId,
  resuming,
  panelOpen,
  hasToolActivity,
  onDecision,
  onResume,
  onSend,
  onEditBot,
  onDeleteBot,
  onManagePlan,
  onOpenSettings,
  onOpenHarness,
  onTogglePanel,
  voice,
}: Props) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const [unseen, setUnseen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const lastCount = useRef(items.length)

  useEffect(() => {
    setAtBottom(true)
    setUnseen(false)
    setMenuOpen(false)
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

  const jumpToApproval = (): void => {
    const row = scrollRef.current?.querySelector<HTMLElement>('.approval')
    row?.scrollIntoView?.({ block: 'center' })
    row?.querySelector<HTMLElement>('button')?.focus()
  }

  const runMenu = (action: () => void): void => {
    setMenuOpen(false)
    action()
  }

  return (
    <section className="pane thread" aria-label={`Conversation with ${bot.name}`} tabIndex={-1} data-region="thread">
      <header className="thread__head">
        <div className="thread__identity">
          <Avatar name={bot.name} initials={bot.initials} tint={bot.tint} size="sm" />
          <div className="thread__titles">
            <div className="thread__title-row">
              <h1 className="thread__title">{bot.name}</h1>
              <span className="thread__status">{statusLine(bot, task, pendingApprovals)}</span>
              {pendingApprovals > 0 ? (
                <button type="button" className="chip chip--needs chip--interactive" onClick={jumpToApproval}>
                  <Icon name="alert" size={13} />
                  {pendingApprovals === 1 ? '1 approval needed' : `${pendingApprovals} approvals needed`}
                </button>
              ) : null}
              {task?.state === 'waiting_approval' && pendingApprovals === 0 ? (
                <button
                  type="button"
                  className="chip chip--needs chip--interactive"
                  onClick={onResume}
                  disabled={resuming}
                >
                  <Icon name="play" size={13} />
                  {resuming ? 'Resuming…' : 'Resume task'}
                </button>
              ) : null}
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
            </p>
          </div>
        </div>
        <div className="thread__actions">
          <button
            type="button"
            className="icon-btn panel-toggle"
            onClick={onTogglePanel}
            aria-label={panelOpen ? 'Hide work panel' : 'Show work panel'}
            aria-pressed={panelOpen}
            title={panelOpen ? 'Hide work' : 'Show work'}
          >
            <Icon name="panel" size={16} />
            {!panelOpen && hasToolActivity ? (
              <span className="dot dot--running panel-toggle__dot" role="img" aria-label="Tool activity" />
            ) : null}
          </button>
          <div className="menu-wrap" data-keep-overlay="true">
            <button
              type="button"
              className="icon-btn"
              aria-label="Bot actions"
              aria-expanded={menuOpen}
              title="Bot actions"
              onClick={() => setMenuOpen((value) => !value)}
            >
              <Icon name="more" size={16} />
            </button>
            {menuOpen ? (
              <div className="menu thread-menu" role="menu" aria-label="Bot actions">
                <button type="button" role="menuitem" className="menu__item" onClick={() => runMenu(onEditBot)}>
                  <Icon name="pencil" size={14} />
                  Edit bot
                </button>
                <button type="button" role="menuitem" className="menu__item" onClick={() => runMenu(onEditBot)}>
                  <Icon name="list-check" size={14} />
                  Standing instructions
                </button>
                <button type="button" role="menuitem" className="menu__item" onClick={() => runMenu(onOpenHarness)}>
                  <Icon name="shield" size={14} />
                  Approvals and safety
                </button>
                <button type="button" role="menuitem" className="menu__item" onClick={() => runMenu(onDeleteBot)}>
                  <Icon name="trash" size={14} />
                  Delete bot
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      {banners.length > 0 ? (
        <div className="thread__banners">
          {banners.map((banner) => (
            <Banner key={banner.id} banner={banner} onManagePlan={onManagePlan} />
          ))}
        </div>
      ) : null}

      {task === null ? null : (
        <TaskCard task={task} liveSteps={liveSteps} pendingApprovals={pendingApprovals} />
      )}

      {bot.standingInstructions.trim() === '' ? null : (
        <details className="instructions">
          <summary>Standing instructions</summary>
          <p>{bot.standingInstructions}</p>
        </details>
      )}

      <div
        className="thread__scroll"
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget
          const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 48
          setAtBottom(nearBottom)
          if (nearBottom) setUnseen(false)
        }}
      >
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

      {readOnly ? (
        <div className="readonly-notice" role="status">
          <Icon name="lock" size={15} />
          <p>This bot is read-only on your current plan</p>
          <button type="button" className="btn btn--primary btn--sm" onClick={onManagePlan}>
            Upgrade
          </button>
        </div>
      ) : (
        <div className="thread__composer">
          <Composer
            bot={bot}
            locked={locked}
            lockedReason={lockedReason}
            modelProblem={modelProblem}
            onSend={onSend}
            onOpenSettings={onOpenSettings}
            {...(voice === undefined ? {} : { voice })}
          />
        </div>
      )}
    </section>
  )
}
