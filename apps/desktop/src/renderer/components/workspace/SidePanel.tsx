import { useEffect, useState } from 'react'
import type { Entitlement } from '@h1bot/contracts'
import type {
  BotRecord,
  CheckpointDiff,
  CheckpointSummary,
  DesktopBackend,
  McpServerSummary,
  RoutineRecord,
  ToolRow,
  TriggerSummary,
  WorkflowSummary,
  WorkspaceTree,
  WorkspaceTreeEntry,
} from '../../data/types'
import { Icon, type IconName } from '../ui/Icon'
import { MemoryTab } from './MemoryTab'

export type PanelTab = 'automation' | 'browser' | 'review' | 'terminal' | 'memory'

export const PANEL_TABS: readonly { readonly id: PanelTab; readonly label: string; readonly icon: IconName }[] = [
  { id: 'automation', label: 'Automation', icon: 'calendar' },
  { id: 'browser', label: 'Browser', icon: 'monitor' },
  { id: 'review', label: 'Review', icon: 'list-check' },
  { id: 'terminal', label: 'Terminal', icon: 'command' },
]

/**
 * The fifth tab exists only when the runtime reports memory on for the selected
 * bot, so a build without the flag keeps exactly the four tabs above.
 */
const MEMORY_TAB = { id: 'memory', label: 'Memory', icon: 'bookmark' } as const

export interface Props {
  readonly bot: BotRecord | null
  readonly tools: readonly ToolRow[]
  readonly routines: readonly RoutineRecord[]
  readonly entitlement: Entitlement
  readonly tab: PanelTab
  readonly activityDot: boolean
  /** Present only when the renderer is wired to a real local server. */
  readonly backend?: DesktopBackend
  /** Durable task backing the selected bot, when there is one. */
  readonly taskId?: string
  /** Injected clock, so entry ages are deterministic in tests. */
  readonly now: number
  readonly onTabChange: (tab: PanelTab) => void
  readonly onToggleRoutine: (routineId: string) => void
  readonly onManagePlan: () => void
  readonly onCreateRoutine: () => void
  readonly onNotify?: (message: string, tone?: 'success' | 'error') => void
  readonly onClose: () => void
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="pane-empty">
      <p className="pane-empty__title">{title}</p>
      <p className="pane-empty__text">{text}</p>
    </div>
  )
}

function RoutineCard({ routine, onToggle }: { routine: RoutineRecord; onToggle: () => void }) {
  const scheduled = routine.state === 'scheduled'
  return (
    <li className="routine-card">
      <div className="routine-card__top">
        <span className="routine-card__icon" aria-hidden="true">
          <Icon name="calendar" size={15} />
        </span>
        <span className="routine-card__name">{routine.name}</span>
        <span className={`chip chip--sm${scheduled ? ' chip--live' : ''}`}>{scheduled ? 'Scheduled' : 'Paused'}</span>
      </div>
      <p className="routine-card__schedule">{routine.cadence}</p>
      <div className="routine-card__foot">
        <span className="routine-card__next">{routine.nextRun}</span>
        <button
          type="button"
          className="btn btn--glass btn--sm"
          aria-label={`${scheduled ? 'Pause' : 'Resume'} ${routine.name}`}
          onClick={onToggle}
        >
          <Icon name={scheduled ? 'pause' : 'play'} size={13} />
          {scheduled ? 'Pause' : 'Resume'}
        </button>
      </div>
    </li>
  )
}

/** One trigger row: the kind is the runtime's own, the id keeps it traceable. */
function TriggerCard({ trigger }: { trigger: TriggerSummary }) {
  return (
    <li className="routine-card">
      <div className="routine-card__top">
        <span className="routine-card__icon" aria-hidden="true">
          <Icon name="calendar" size={15} />
        </span>
        <span className="routine-card__name">{trigger.kind}</span>
        <span className={`chip chip--sm${trigger.enabled ? ' chip--live' : ''}`}>
          {trigger.enabled ? 'Enabled' : 'Disabled'}
        </span>
      </div>
      <p className="routine-card__schedule">{trigger.id}</p>
    </li>
  )
}

function WorkflowCard({ workflow }: { workflow: WorkflowSummary }) {
  return (
    <li className="routine-card">
      <div className="routine-card__top">
        <span className="routine-card__icon" aria-hidden="true">
          <Icon name="list-check" size={15} />
        </span>
        <span className="routine-card__name">{workflow.name}</span>
        <span className={`chip chip--sm${workflow.enabled ? ' chip--live' : ''}`}>
          {workflow.enabled ? 'Enabled' : 'Disabled'}
        </span>
      </div>
      <p className="routine-card__schedule">{workflow.id}</p>
    </li>
  )
}

function ServerCard({ server }: { server: McpServerSummary }) {
  const tools = server.tools.length
  return (
    <li className="routine-card">
      <div className="routine-card__top">
        <span className="routine-card__icon" aria-hidden="true">
          <Icon name="plug" size={15} />
        </span>
        <span className="routine-card__name">{server.info?.name ?? server.id}</span>
        <span className="chip chip--sm">{tools === 1 ? '1 tool' : `${tools} tools`}</span>
      </div>
      <p className="routine-card__schedule">{server.id}</p>
    </li>
  )
}

function CheckpointChangeCard({ change }: { change: CheckpointDiff['files'][number] }) {
  return (
    <li className="routine-card">
      <div className="routine-card__top">
        <span className="routine-card__name">{change.path}</span>
        <span className="chip chip--sm">{change.status}</span>
      </div>
    </li>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** One workspace row: depth indents the name, the chip says what it is. */
function FileCard({ entry }: { entry: WorkspaceTreeEntry }) {
  const directory = entry.type === 'directory'
  return (
    <li className="routine-card" style={{ marginLeft: `${Math.min(entry.depth, 8) * 14}px` }}>
      <div className="routine-card__top">
        <span className="routine-card__icon" aria-hidden="true">
          <Icon name={directory ? 'folder' : 'file'} size={15} />
        </span>
        <span className="routine-card__name">{entry.name}</span>
        <span className="chip chip--sm">
          {directory ? 'Folder' : entry.type === 'file' ? formatBytes(entry.size) : entry.type}
        </span>
      </div>
    </li>
  )
}

/**
 * Work panel (design-desktop §6). Four tabs, closed by default at the
 * Workspace level. Every tab shows only what the runtime reports; a missing
 * route is an honest empty state, never invented content.
 */
export function SidePanel({
  bot,
  tools,
  routines,
  entitlement,
  tab,
  activityDot,
  backend,
  taskId,
  now,
  onTabChange,
  onToggleRoutine,
  onManagePlan,
  onCreateRoutine,
  onNotify,
  onClose,
}: Props) {
  const scheduled = routines.filter((routine) => routine.state === 'scheduled')
  const paused = routines.filter((routine) => routine.state === 'paused')
  const automationOn = entitlement.features.automation
  const hasBot = bot !== null

  const [triggers, setTriggers] = useState<readonly TriggerSummary[] | null>(null)
  const [workflows, setWorkflows] = useState<readonly WorkflowSummary[] | null>(null)
  const [servers, setServers] = useState<readonly McpServerSummary[] | null>(null)
  const [checkpoints, setCheckpoints] = useState<readonly CheckpointSummary[] | null>(null)
  const [diff, setDiff] = useState<CheckpointDiff | null>(null)
  const [pendingRevert, setPendingRevert] = useState<string | null>(null)
  const [reviewView, setReviewView] = useState<'changes' | 'files'>('changes')
  const [tree, setTree] = useState<WorkspaceTree | null>(null)
  const [treeFailed, setTreeFailed] = useState(false)

  const notify = (message: string, tone: 'success' | 'error' = 'success'): void => onNotify?.(message, tone)

  // The memory tab is gated twice: the runtime flag and the bot's own opt-in.
  // A route that does not answer (flag off) leaves the four-tab panel intact.
  const memoryClient = backend?.memory
  const memoryBotId = bot?.id
  const [memoryOn, setMemoryOn] = useState(false)

  useEffect(() => {
    setMemoryOn(false)
    if (memoryClient === undefined || memoryBotId === undefined) return
    let active = true
    memoryClient
      .status(memoryBotId)
      .then((view) => {
        if (active) setMemoryOn(view.enabled)
      })
      .catch(() => {
        if (active) setMemoryOn(false)
      })
    return () => {
      active = false
    }
  }, [memoryClient, memoryBotId])

  const panels = memoryOn ? [...PANEL_TABS, MEMORY_TAB] : PANEL_TABS

  // The automation lists are runtime-wide, so they load when the tab is shown
  // and refresh each time the user comes back to it.
  useEffect(() => {
    const client = backend
    if (client?.listTriggers === undefined || !hasBot || tab !== 'automation' || !automationOn) return
    let active = true
    client
      .listTriggers()
      .then((rows) => {
        if (active) setTriggers(rows)
      })
      .catch(() => {
        if (active) setTriggers([])
      })
    return () => {
      active = false
    }
  }, [backend, hasBot, tab, automationOn])

  useEffect(() => {
    const client = backend
    if (client?.listWorkflows === undefined || !hasBot || tab !== 'automation' || !automationOn) return
    let active = true
    client
      .listWorkflows()
      .then((rows) => {
        if (active) setWorkflows(rows)
      })
      .catch(() => {
        if (active) setWorkflows([])
      })
    return () => {
      active = false
    }
  }, [backend, hasBot, tab, automationOn])

  useEffect(() => {
    const client = backend
    if (client?.listMcpServers === undefined || !hasBot || tab !== 'automation' || !automationOn) return
    let active = true
    client
      .listMcpServers()
      .then((rows) => {
        if (active) setServers(rows)
      })
      .catch(() => {
        if (active) setServers([])
      })
    return () => {
      active = false
    }
  }, [backend, hasBot, tab, automationOn])

  // Checkpoints belong to the selected task, so a new task clears the old one.
  useEffect(() => {
    setCheckpoints(null)
    setDiff(null)
    setPendingRevert(null)
  }, [taskId])

  // The workspace tree is per bot, so a new bot clears the previous listing.
  const treeBotId = bot?.id
  useEffect(() => {
    setTree(null)
    setTreeFailed(false)
  }, [treeBotId])

  useEffect(() => {
    const client = backend
    if (client?.workspaceTree === undefined || treeBotId === undefined || tab !== 'review' || reviewView !== 'files') return
    let active = true
    client
      .workspaceTree(treeBotId)
      .then((next) => {
        if (active) setTree(next)
      })
      .catch(() => {
        if (!active) return
        setTree(null)
        setTreeFailed(true)
      })
    return () => {
      active = false
    }
  }, [backend, treeBotId, tab, reviewView])

  useEffect(() => {
    const client = backend
    if (client?.listCheckpoints === undefined || taskId === undefined || !hasBot || tab !== 'review') return
    let active = true
    client
      .listCheckpoints(taskId)
      .then((rows) => {
        if (active) setCheckpoints(rows)
      })
      .catch(() => {
        if (active) setCheckpoints([])
      })
    return () => {
      active = false
    }
  }, [backend, taskId, hasBot, tab])

  const openDiff = (checkpointId: string): void => {
    const client = backend
    if (client?.checkpointDiff === undefined || taskId === undefined) return
    setPendingRevert(null)
    client
      .checkpointDiff(taskId, checkpointId)
      .then((next) => setDiff(next))
      .catch(() => {
        setDiff(null)
        notify('Could not load that checkpoint diff.', 'error')
      })
  }

  const revert = (checkpointId: string): void => {
    const client = backend
    if (client?.revertCheckpoint === undefined || taskId === undefined) return
    // The route needs explicit consent, so the first click only arms the button.
    if (pendingRevert !== checkpointId) {
      setPendingRevert(checkpointId)
      return
    }
    setPendingRevert(null)
    client
      .revertCheckpoint(taskId, checkpointId)
      .then((result) => {
        setDiff(null)
        notify(`Checkpoint reverted: ${result.restored.length} restored, ${result.removed.length} removed.`)
        if (client.listCheckpoints !== undefined) {
          void client
            .listCheckpoints(taskId)
            .then((rows) => setCheckpoints(rows))
            .catch(() => setCheckpoints([]))
        }
      })
      .catch(() => notify('Could not revert that checkpoint.', 'error'))
  }

  const move = (delta: number): void => {
    const index = panels.findIndex((entry) => entry.id === tab)
    const next = panels[(index + delta + panels.length) % panels.length]
    if (next !== undefined) onTabChange(next.id)
  }

  return (
    <aside className="pane panel" aria-label="Work panel" tabIndex={-1} data-region="panel">
      <div className="panel__head">
        <span className="panel__heading">Work</span>
        {bot === null ? null : <span className="panel__bot">{bot.name}</span>}
        <button type="button" className="icon-btn icon-btn--tiny" aria-label="Close work panel" onClick={onClose}>
          <Icon name="close" size={15} />
        </button>
      </div>

      <div
        className="navpill"
        role="tablist"
        aria-label="Work panel"
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
          event.preventDefault()
          move(event.key === 'ArrowRight' ? 1 : -1)
        }}
      >
        {panels.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`panel-tab-${entry.id}`}
            aria-selected={tab === entry.id}
            aria-controls={`panel-body-${entry.id}`}
            tabIndex={tab === entry.id ? 0 : -1}
            className={`navpill__item${tab === entry.id ? ' navpill__item--active' : ''}`}
            onClick={() => onTabChange(entry.id)}
          >
            <Icon name={entry.icon} size={14} />
            <span>{entry.label}</span>
            {tab === entry.id && activityDot ? (
              // Decorative: the tab's name must stay exactly its label.
              <span className="dot dot--running navpill__dot" aria-hidden="true" />
            ) : null}
          </button>
        ))}
      </div>

      <div className="panel__body" role="tabpanel" id={`panel-body-${tab}`} aria-labelledby={`panel-tab-${tab}`}>
        {bot === null ? (
          <Empty title="No bot selected" text="Select a bot to see its automation, browser, review and terminal." />
        ) : null}

        {bot !== null && tab === 'automation' ? (
          !automationOn ? (
            <div className="locked-card">
              <Icon name="lock" size={16} />
              <p>Automation needs a paid plan. Routines, triggers and connected servers stay here until you upgrade.</p>
              <button type="button" className="btn btn--glass btn--sm" onClick={onManagePlan}>
                Manage plan
                <Icon name="external" size={13} />
              </button>
            </div>
          ) : (
            <>
              <section className="panel__section" aria-labelledby="automation-routines">
                <h3 id="automation-routines" className="panel__subhead">
                  Routines
                </h3>
                {routines.length === 0 ? (
                  <div className="pane-empty">
                    <p className="pane-empty__title">No routines yet</p>
                    <p className="pane-empty__text">
                      Routines run a goal on a schedule. None are set up for this bot.
                    </p>
                    <button type="button" className="btn btn--primary btn--sm" onClick={onCreateRoutine}>
                      <Icon name="plus" size={13} />
                      Create routine
                    </button>
                  </div>
                ) : (
                  <>
                    {scheduled.length === 0 ? null : (
                      <>
                        <h4 className="panel__label">Scheduled</h4>
                        <ul className="routines">
                          {scheduled.map((routine) => (
                            <RoutineCard
                              key={routine.id}
                              routine={routine}
                              onToggle={() => onToggleRoutine(routine.id)}
                            />
                          ))}
                        </ul>
                      </>
                    )}
                    {paused.length === 0 ? null : (
                      <>
                        <h4 className="panel__label">Paused</h4>
                        <ul className="routines">
                          {paused.map((routine) => (
                            <RoutineCard
                              key={routine.id}
                              routine={routine}
                              onToggle={() => onToggleRoutine(routine.id)}
                            />
                          ))}
                        </ul>
                      </>
                    )}
                  </>
                )}
              </section>

              <section className="panel__section" aria-labelledby="automation-triggers">
                <h3 id="automation-triggers" className="panel__subhead">
                  Triggers
                </h3>
                {backend === undefined ? (
                  <Empty title="No triggers yet" text="The local runtime does not report triggers yet." />
                ) : triggers === null ? (
                  <p className="panel__label">Loading triggers…</p>
                ) : triggers.length === 0 ? (
                  <Empty title="No triggers yet" text="Triggers live on the local runtime; none are defined yet." />
                ) : (
                  <ul className="routines">
                    {triggers.map((trigger) => (
                      <TriggerCard key={trigger.id} trigger={trigger} />
                    ))}
                  </ul>
                )}
              </section>

              <section className="panel__section" aria-labelledby="automation-workflows">
                <h3 id="automation-workflows" className="panel__subhead">
                  Workflows
                </h3>
                {backend === undefined ? (
                  <Empty title="No workflows yet" text="The local runtime does not report workflows yet." />
                ) : workflows === null ? (
                  <p className="panel__label">Loading workflows…</p>
                ) : workflows.length === 0 ? (
                  <Empty title="No workflows yet" text="Workflows live on the local runtime; none are defined yet." />
                ) : (
                  <ul className="routines">
                    {workflows.map((workflow) => (
                      <WorkflowCard key={workflow.id} workflow={workflow} />
                    ))}
                  </ul>
                )}
              </section>

              <section className="panel__section" aria-labelledby="automation-integrations">
                <h3 id="automation-integrations" className="panel__subhead">
                  Integrations
                </h3>
                {backend === undefined ? (
                  <Empty
                    title="No connected integrations"
                    text="Connected servers appear here once the runtime exposes them."
                  />
                ) : servers === null ? (
                  <p className="panel__label">Loading integrations…</p>
                ) : servers.length === 0 ? (
                  <Empty title="No connected integrations" text="Connect an MCP server and it appears here." />
                ) : (
                  <ul className="routines">
                    {servers.map((server) => (
                      <ServerCard key={server.id} server={server} />
                    ))}
                  </ul>
                )}
              </section>
            </>
          )
        ) : null}

        {bot !== null && tab === 'browser' ? (
          <Empty
            title="No browser session yet"
            text="When a task opens a page, the live session appears here. Nothing is recorded until then."
          />
        ) : null}

        {bot !== null && tab === 'review' ? (
          backend === undefined ? (
            <Empty
              title="No changes to review"
              text="Files the bot changes and their checkpoints appear here. The local runtime does not report diffs yet."
            />
          ) : (
            <>
              <div className="panel__switch" role="group" aria-label="Review view">
                <button
                  type="button"
                  className="btn btn--glass btn--sm"
                  aria-pressed={reviewView === 'changes'}
                  onClick={() => setReviewView('changes')}
                >
                  Changes
                </button>
                <button
                  type="button"
                  className="btn btn--glass btn--sm"
                  aria-pressed={reviewView === 'files'}
                  onClick={() => setReviewView('files')}
                >
                  All files
                </button>
              </div>

              {reviewView === 'files' ? (
                backend.workspaceTree === undefined ? (
                  <Empty
                    title="No files to show"
                    text="The local runtime does not report a workspace tree yet."
                  />
                ) : treeFailed ? (
                  <Empty
                    title="Could not read the workspace"
                    text="The local runtime did not answer for this bot's folder. Try again in a moment."
                  />
                ) : tree === null ? (
                  <p className="panel__label">Loading files…</p>
                ) : tree.entries.length === 0 ? (
                  <Empty
                    title="No files in this workspace yet"
                    text="Files appear here once the bot creates them in its folder."
                  />
                ) : (
                  <>
                    <ul className="routines">
                      {tree.entries.map((entry) => (
                        <FileCard key={entry.path} entry={entry} />
                      ))}
                    </ul>
                    {tree.truncated ? (
                      <p className="panel__label">The listing is truncated; the folder is large.</p>
                    ) : null}
                  </>
                )
              ) : taskId === undefined ? (
                <Empty title="No changes to review" text="Checkpoints appear here once this bot starts a task." />
              ) : checkpoints === null ? (
                <p className="panel__label">Loading checkpoints…</p>
              ) : (
                <>
                  {checkpoints.length === 0 ? (
                <Empty title="No changes to review" text="This task has no checkpoints yet." />
              ) : (
                <ul className="routines">
                  {checkpoints.map((checkpoint) => (
                    <li key={checkpoint.id} className="routine-card">
                      <div className="routine-card__top">
                        <span className="routine-card__icon" aria-hidden="true">
                          <Icon name="list-check" size={15} />
                        </span>
                        <span className="routine-card__name">
                          {checkpoint.label ?? checkpoint.stepId ?? checkpoint.id}
                        </span>
                        <span className="chip chip--sm">{checkpoint.hasSnapshot ? 'Snapshot' : 'Metadata'}</span>
                      </div>
                      <div className="routine-card__foot">
                        <span className="routine-card__next">
                          {checkpoint.files === undefined
                            ? checkpoint.hasSnapshot
                              ? 'Files recorded'
                              : 'No files recorded'
                            : `${checkpoint.files} ${checkpoint.files === 1 ? 'file' : 'files'}`}
                        </span>
                        <button
                          type="button"
                          className="btn btn--glass btn--sm"
                          aria-label={`Diff ${checkpoint.label ?? checkpoint.id}`}
                          onClick={() => openDiff(checkpoint.id)}
                        >
                          Diff
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {diff === null ? null : (
                <section className="panel__section" aria-label="Checkpoint changes">
                  <h4 className="panel__label">Changes</h4>
                  {diff.files.length === 0 ? (
                    <Empty title="No changed files" text="This checkpoint recorded no file changes." />
                  ) : (
                    <ul className="routines">
                      {diff.files.map((change) => (
                        <CheckpointChangeCard key={change.path} change={change} />
                      ))}
                    </ul>
                  )}
                  {diff.truncated ? (
                    <p className="panel__label">The diff is truncated; more files changed.</p>
                  ) : null}
                  {backend.revertCheckpoint === undefined ? null : (
                    <button
                      type="button"
                      className="btn btn--glass btn--sm"
                      onClick={() => revert(diff.checkpointId)}
                    >
                      {pendingRevert === diff.checkpointId ? 'Confirm revert' : 'Revert'}
                    </button>
                  )}
                </section>
              )}
                </>
              )}
            </>
          )
        ) : null}

        {bot !== null && tab === 'terminal' ? (
          tools.length === 0 ? (
            <Empty
              title="No commands yet"
              text="Commands appear here as the task runs: the command, its result and how long it took."
            />
          ) : (
            <div className="terminal">
              {tools.map((tool) => (
                <div key={tool.id} className="terminal__row">
                  <div className="terminal__head">
                    <span className="terminal__name">{tool.name}</span>
                    <span className="terminal__meta">
                      {tool.summary}
                      {tool.durationMs === undefined ? '' : ` · ${(tool.durationMs / 1000).toFixed(1)}s`}
                    </span>
                  </div>
                  {tool.detail.trim() === '' ? null : (
                    <pre className="code">
                      <code>{tool.detail}</code>
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )
        ) : null}
        {bot !== null && tab === 'memory' && memoryClient !== undefined && memoryOn ? (
          <MemoryTab client={memoryClient} botId={bot.id} now={now} onNotify={onNotify} />
        ) : null}
      </div>
    </aside>
  )
}
