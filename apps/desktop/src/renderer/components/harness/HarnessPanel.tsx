import { useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import type { ApprovalOutcome, ApprovalRequestRecord, AutonomyLevel, NotificationKind } from '@h1bot/contracts'
import type { BotRecord } from '../../data/types'
import type {
  HarnessClientPort,
  HarnessNotice,
  HarnessTickView,
} from '../../data/harness'
import { useHarnessData } from '../../data/harness-hooks'
import { decisionSummary, openRequests, toPolicyDecision } from '../../lib/harness'
import { formatDateTime } from '../../lib/format'
import { Dialog } from '../ui/Dialog'
import { Icon, type IconName } from '../ui/Icon'
import { ApprovalInbox } from './ApprovalInbox'
import { ApprovalBundle } from './ApprovalBundle'
import { AutonomyPanel } from './AutonomyPanel'
import { WhyAutoApproved } from './WhyAutoApproved'
import { StandingApprovals } from './StandingApprovals'
import { NotificationFeed } from './NotificationFeed'
import { BudgetMeter } from './BudgetMeter'
import { TakeOverBar } from './TakeOverBar'

type HarnessTab =
  | 'inbox'
  | 'bundle'
  | 'autonomy'
  | 'why'
  | 'standing'
  | 'notifications'
  | 'budget'
  | 'takeover'

const TABS: readonly { readonly id: HarnessTab; readonly label: string; readonly icon: IconName }[] = [
  { id: 'inbox', label: 'Inbox', icon: 'alert' },
  { id: 'bundle', label: 'Bundle', icon: 'list-check' },
  { id: 'autonomy', label: 'Autonomy', icon: 'shield' },
  { id: 'why', label: 'Why', icon: 'search' },
  { id: 'standing', label: 'Standing', icon: 'key' },
  { id: 'notifications', label: 'Alerts', icon: 'message' },
  { id: 'budget', label: 'Budget', icon: 'clock' },
  { id: 'takeover', label: 'Take over', icon: 'user' },
]

export interface HarnessPanelProps {
  /** Absent in the mock preview; the panel then says the runtime is missing. */
  readonly client?: HarnessClientPort
  readonly bot: BotRecord | null
  readonly bots: readonly BotRecord[]
  readonly taskId?: string
  /** Recorded as the deciding person / lease holder. */
  readonly accountName: string
  readonly now: number
  readonly onClose: () => void
  readonly onNotify?: (message: string, tone?: 'success' | 'error') => void
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="pane-empty">
      <p className="pane-empty__title">{title}</p>
      <p className="pane-empty__text">{text}</p>
    </div>
  )
}

function decisionKey(record: { at: number; tool: string; argsHash: string }): string {
  return `${record.at}:${record.tool}:${record.argsHash}`
}

function tickNotices(view: HarnessTickView, at: number): readonly HarnessNotice[] {
  const groups: readonly (readonly [NotificationKind, readonly ApprovalRequestRecord[]])[] = [
    ['approval.request', view.notified],
    ['approval.reminder', view.reminders],
    ['approval.escalation', view.escalations],
  ]
  const sent = groups.flatMap(([kind, requests]) =>
    requests.map((request) => ({
      id: `check:${kind}:${request.id}`,
      kind,
      title: request.tool,
      detail: request.riskSummary,
      channel: 'desktop' as const,
      at,
      status: 'sent' as const,
      requestId: request.id,
      taskId: request.taskId,
    })),
  )
  // A tick also closes asks whose deadline passed. They were not approved, so
  // the row says so instead of looking like a sent reminder.
  const expired = view.expired.map((request) => ({
    id: `check:expired:${request.id}`,
    kind: 'approval.resolved' as const,
    title: `${request.tool} expired`,
    detail: 'The deadline passed without an answer. Nothing was approved.',
    channel: 'desktop' as const,
    at,
    status: 'sent' as const,
    requestId: request.id,
    taskId: request.taskId,
  }))
  return [...sent, ...expired]
}

function bundleGroups(
  requests: readonly ApprovalRequestRecord[],
): readonly (readonly [string, readonly ApprovalRequestRecord[]])[] {
  const groups = new Map<string, ApprovalRequestRecord[]>()
  for (const request of requests) {
    if (request.bundleId === undefined) continue
    const bucket = groups.get(request.bundleId) ?? []
    bucket.push(request)
    groups.set(request.bundleId, bucket)
  }
  return [...groups.entries()]
}

/**
 * Composes the harness surfaces into one panel inside the workspace shell.
 *
 * Every value is read from the local runtime through `HarnessClientPort`; the
 * panel never holds a decision in memory. Sections that need a task say so
 * plainly when the bot has none.
 */
export function HarnessPanel({
  client,
  bot,
  bots,
  taskId,
  accountName,
  now,
  onClose,
  onNotify,
}: HarnessPanelProps) {
  const [tab, setTab] = useState<HarnessTab>('inbox')
  const [decidingId, setDecidingId] = useState<string | null>(null)
  const [bundleBusy, setBundleBusy] = useState(false)
  const [autonomySaving, setAutonomySaving] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [holdBusy, setHoldBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [selectedDecision, setSelectedDecision] = useState<string | null>(null)
  const [checkedRows, setCheckedRows] = useState<readonly HarnessNotice[]>([])
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const state = useHarnessData(client, bots, bot?.id, taskId)
  const data = state.data

  const notify = (message: string, tone: 'success' | 'error' = 'success'): void => {
    onNotify?.(message, tone)
  }

  const pending = useMemo(() => openRequests(data.approvals), [data.approvals])
  const bundles = useMemo(() => bundleGroups(data.taskApprovals), [data.taskApprovals])
  const currentAutonomy =
    data.autonomy.find((entry) => entry.botId === bot?.id)?.autonomy ?? null

  const decisions = useMemo(
    () =>
      (data.why?.decisions ?? []).flatMap((value) => {
        const record = toPolicyDecision(value)
        return record === null ? [] : [record]
      }),
    [data.why],
  )
  const activeDecision =
    decisions.find((record) => decisionKey(record) === selectedDecision) ?? decisions[0] ?? null

  const notices = useMemo(() => {
    const inbox: HarnessNotice[] = data.inbox.map((message, index) => ({
      id: message.id ?? message.dedupeKey ?? `inbox:${index}`,
      kind: message.kind,
      title: message.title,
      ...(message.body.trim() === '' ? {} : { detail: message.body }),
      channel: 'inbox',
      at: message.createdAt,
      status: 'waiting',
      ...(message.requestId === undefined ? {} : { requestId: message.requestId }),
      taskId: message.taskId,
    }))
    return [...checkedRows, ...inbox]
  }, [checkedRows, data.inbox])

  const selectTab = (next: HarnessTab): void => {
    setTab(next)
    setActionError(null)
  }

  const moveTab = (delta: number): void => {
    const index = TABS.findIndex((entry) => entry.id === tab)
    const next = TABS[(index + delta + TABS.length) % TABS.length]
    if (next === undefined) return
    selectTab(next.id)
    tabRefs.current[next.id]?.focus()
  }

  const onTabsKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      moveTab(1)
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      moveTab(-1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      selectTab(TABS[0]!.id)
      tabRefs.current[TABS[0]!.id]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      const last = TABS[TABS.length - 1]!
      selectTab(last.id)
      tabRefs.current[last.id]?.focus()
    }
  }

  const decide = async (request: ApprovalRequestRecord, outcome: ApprovalOutcome): Promise<void> => {
    if (client === undefined) return
    setDecidingId(request.id)
    setActionError(null)
    try {
      await client.decide({
        taskId: request.taskId,
        requestId: request.id,
        outcome,
        decidedBy: accountName,
      })
      await state.refresh()
      notify(outcome === 'approved' ? 'Approved' : 'Rejected')
    } catch {
      setActionError('Could not save that decision. The request is still waiting.')
      notify('Could not save the decision.', 'error')
    } finally {
      setDecidingId(null)
    }
  }

  const approveAll = async (requests: readonly ApprovalRequestRecord[]): Promise<void> => {
    if (client === undefined) return
    setBundleBusy(true)
    setActionError(null)
    let saved = 0
    for (const request of requests) {
      try {
        await client.decide({
          taskId: request.taskId,
          requestId: request.id,
          outcome: 'approved',
          decidedBy: accountName,
        })
        saved += 1
      } catch {
        // Keep going: one failed row must not hide the others.
      }
    }
    await state.refresh()
    setBundleBusy(false)
    if (saved < requests.length) {
      setActionError(
        `Saved ${saved} of ${requests.length} asks. The rest are still open; decide them one by one.`,
      )
      notify('Some bundle asks could not be saved.', 'error')
    } else {
      notify(`Approved ${saved === 1 ? '1 ask' : `${saved} asks`}`)
    }
  }

  const saveAutonomy = async (level: AutonomyLevel): Promise<void> => {
    if (client === undefined || bot === null) return
    setAutonomySaving(true)
    setActionError(null)
    try {
      await client.setAutonomy(bot.id, level)
      await state.refresh()
      notify('Autonomy saved')
    } catch {
      setActionError('Could not save the autonomy level.')
      notify('Could not save the autonomy level.', 'error')
    } finally {
      setAutonomySaving(false)
    }
  }

  const revoke = async (approvalId: string): Promise<void> => {
    if (client === undefined || bot === null) return
    setRevokingId(approvalId)
    setActionError(null)
    try {
      const result = await client.revokeStanding(bot.id, approvalId)
      await state.refresh()
      if (result.revoked) {
        notify('Standing approval revoked')
      } else {
        setActionError('That standing approval was already gone.')
      }
    } catch {
      setActionError('Could not revoke that standing approval.')
      notify('Could not revoke the approval.', 'error')
    } finally {
      setRevokingId(null)
    }
  }

  const checkNotifications = async (): Promise<void> => {
    if (client === undefined) return
    setChecking(true)
    setActionError(null)
    try {
      const view = await client.tick(now)
      setCheckedRows((current) => [...tickNotices(view, now), ...current])
      await state.refresh()
      const sent = view.notified.length + view.reminders.length + view.escalations.length
      notify(sent === 0 ? 'No notifications were due' : `Sent ${sent === 1 ? '1 message' : `${sent} messages`}`)
    } catch {
      setActionError('Could not run the notification check.')
      notify('Could not check notifications.', 'error')
    } finally {
      setChecking(false)
    }
  }

  const beginTakeOver = async (): Promise<void> => {
    if (client === undefined || taskId === undefined) return
    setHoldBusy(true)
    setActionError(null)
    try {
      const result = await client.beginTakeOver({ taskId, by: accountName })
      await state.refresh()
      if (!result.decision.granted) {
        setActionError(`${result.decision.holder} already holds this workspace.`)
        notify('Someone else holds this workspace.', 'error')
      } else {
        notify('You hold the workspace. The bot is stopped.')
      }
    } catch {
      setActionError('Could not take over the workspace.')
      notify('Could not take over the workspace.', 'error')
    } finally {
      setHoldBusy(false)
    }
  }

  const endTakeOver = async (): Promise<void> => {
    if (client === undefined || taskId === undefined) return
    setHoldBusy(true)
    setActionError(null)
    try {
      await client.endTakeOver({ taskId, by: accountName })
      await state.refresh()
      notify('Take-over ended')
    } catch {
      setActionError('Could not end the take-over.')
      notify('Could not end the take-over.', 'error')
    } finally {
      setHoldBusy(false)
    }
  }

  const taskRequired = (
    <Empty
      title="No task selected"
      text="This section reads from a task. Start a task for this bot and come back."
    />
  )

  let content: ReactElement
  if (client === undefined) {
    content = (
      <Empty
        title="Harness needs the local runtime"
        text="Approvals, budgets and take-over are stored by the local H1bot service. Start the desktop app to load them."
      />
    )
  } else if (state.loading && !state.loaded) {
    content = (
      <p className="harness-loading" role="status">
        Loading harness state…
      </p>
    )
  } else if (bot === null) {
    content = <Empty title="No bot selected" text="Select a bot to see what it may do on its own." />
  } else if (tab === 'inbox') {
    content = (
      <ApprovalInbox
        requests={data.approvals}
        now={now}
        busyId={decidingId}
        disabled={state.loading}
        onDecide={(request, outcome) => void decide(request, outcome)}
      />
    )
  } else if (tab === 'bundle') {
    content =
      taskId === undefined ? (
        taskRequired
      ) : bundles.length === 0 ? (
        <Empty
          title="No pre-flight bundle"
          text="A bundle appears when the runtime prepares a task's asks before it starts. This task has none."
        />
      ) : (
        <>
          {bundles.map(([bundleId, requests]) => (
            <ApprovalBundle
              key={bundleId}
              bundleId={bundleId}
              requests={requests}
              busy={bundleBusy}
              disabled={state.loading}
              onApproveAll={(open) => void approveAll(open)}
              onDecide={(request, outcome) => void decide(request, outcome)}
            />
          ))}
        </>
      )
  } else if (tab === 'autonomy') {
    content = (
      <AutonomyPanel
        botName={bot.name}
        current={currentAutonomy}
        entries={data.autonomy}
        saving={autonomySaving}
        disabled={state.loading}
        onSave={(level) => void saveAutonomy(level)}
      />
    )
  } else if (tab === 'why') {
    content =
      taskId === undefined ? (
        taskRequired
      ) : decisions.length === 0 ? (
        <Empty
          title="No policy decisions yet"
          text="The runtime records a verdict for each tool call. None exist for this task."
        />
      ) : (
        <>
          <div className="harness-section">
            <h3 className="harness-section__title">Recorded tool calls</h3>
            <ul className="harness-choices">
              {decisions.map((record) => {
                const key = decisionKey(record)
                return (
                  <li key={key}>
                    <button
                      type="button"
                      className="harness-choice"
                      aria-pressed={activeDecision !== null && decisionKey(activeDecision) === key}
                      onClick={() => setSelectedDecision(key)}
                    >
                      <span className="harness-choice__tool">
                        <code>{record.tool}</code>
                      </span>
                      <span className="harness-choice__verdict">{decisionSummary(record)}</span>
                      <span className="harness-choice__time">{formatDateTime(record.at)}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
          <WhyAutoApproved
            call={
              activeDecision === null
                ? null
                : { tool: activeDecision.tool, argsHash: activeDecision.argsHash }
            }
            record={activeDecision}
            audit={data.why?.audit ?? []}
          />
        </>
      )
  } else if (tab === 'standing') {
    content = (
      <StandingApprovals
        approvals={data.standing}
        now={now}
        busyId={revokingId}
        disabled={state.loading}
        onRevoke={(approval) => void revoke(approval.id)}
      />
    )
  } else if (tab === 'notifications') {
    content = (
      <NotificationFeed
        rows={notices}
        now={now}
        checking={checking}
        onCheck={() => void checkNotifications()}
      />
    )
  } else if (tab === 'budget') {
    content =
      taskId === undefined ? (
        taskRequired
      ) : data.budget === null ? (
        <Empty
          title="No budget recorded"
          text="The runtime writes budget rows when a task starts. This task has none yet."
        />
      ) : (
        <BudgetMeter usage={data.budget.usage} limits={data.budget.limits} />
      )
  } else {
    content =
      taskId === undefined ? (
        taskRequired
      ) : (
        <TakeOverBar
          botName={bot.name}
          holder={data.lease?.holder ?? null}
          me={accountName}
          now={now}
          {...(data.lease === null ? {} : { leaseExpiresAt: data.lease.expiresAt })}
          busy={holdBusy}
          onBegin={() => void beginTakeOver()}
          onEnd={() => void endTakeOver()}
        />
      )
  }

  const waiting = pending.length

  return (
    <Dialog
      title="Approvals and safety"
      description={
        bot === null ? 'Approvals, budget and take-over' : `${bot.name} · approvals, budget and take-over`
      }
      size="lg"
      onClose={onClose}
    >
      <div className="harness">
        {client === undefined ? null : (
          <div className="harness__tabs" role="tablist" aria-label="Harness sections" onKeyDown={onTabsKeyDown}>
            {TABS.map((entry) => (
              <button
                key={entry.id}
                ref={(element) => {
                  tabRefs.current[entry.id] = element
                }}
                type="button"
                role="tab"
                id={`harness-tab-${entry.id}`}
                aria-selected={tab === entry.id}
                aria-controls={`harness-body-${entry.id}`}
                tabIndex={tab === entry.id ? 0 : -1}
                className={`harness__tab${tab === entry.id ? ' harness__tab--active' : ''}`}
                onClick={() => selectTab(entry.id)}
              >
                <Icon name={entry.icon} size={14} />
                <span>{entry.label}</span>
                {entry.id === 'inbox' && waiting > 0 ? (
                  <span className="harness__count">{waiting}</span>
                ) : null}
              </button>
            ))}
          </div>
        )}

        {state.error === null ? null : (
          <p className="form__error" role="alert">
            {state.error}
          </p>
        )}
        {actionError === null ? null : (
          <p className="form__error" role="alert">
            {actionError}
          </p>
        )}

        <div
          className="harness__body"
          role="tabpanel"
          id={`harness-body-${tab}`}
          aria-labelledby={client === undefined ? undefined : `harness-tab-${tab}`}
        >
          {content}
        </div>
      </div>
    </Dialog>
  )
}
