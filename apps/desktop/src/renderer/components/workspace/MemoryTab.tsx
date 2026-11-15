import { useEffect, useState, type FormEvent } from 'react'
import { Icon } from '../ui/Icon'
import { formatBytes, plural, relativeTime } from '../../lib/format'
import {
  MEMORY_KIND_LABELS,
  MEMORY_STATUS_LABELS,
  memoryValuePreview,
  type MemoryClient,
  type MemoryEntryView,
  type MemoryStatusView,
} from '../../data/memory'

export interface MemoryTabProps {
  readonly client: MemoryClient
  readonly botId: string
  readonly now: number
  readonly onNotify?: (message: string, tone?: 'success' | 'error') => void
}

interface EditState {
  readonly id: string
  readonly text: string
}

function downloadJson(value: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

/** Editing starts from the stored JSON; a plain string stays a plain string. */
function editText(value: unknown): string {
  return typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? '')
}

function parseEdit(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

function workflowName(entry: MemoryEntryView): string {
  const value = entry.value
  if (typeof value === 'object' && value !== null) {
    const name = (value as { readonly name?: unknown }).name
    if (typeof name === 'string' && name.trim() !== '') return name
  }
  return entry.key
}

function Empty({ title, text }: { readonly title: string; readonly text: string }) {
  return (
    <div className="pane-empty">
      <p className="pane-empty__title">{title}</p>
      <p className="pane-empty__text">{text}</p>
    </div>
  )
}

/**
 * Memory tab (M1/FB8), mounted by the work panel only when the runtime reports
 * the flag on for this bot. Every row here came from `/api/memory*`; when the
 * flag is off the whole tab is absent rather than empty.
 */
export function MemoryTab({ client, botId, now, onNotify }: MemoryTabProps) {
  const [status, setStatus] = useState<MemoryStatusView | null>(null)
  const [failed, setFailed] = useState(false)
  const [results, setResults] = useState<readonly MemoryEntryView[] | null>(null)
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<EditState | null>(null)
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const [pendingForget, setPendingForget] = useState(false)
  const [workflows, setWorkflows] = useState<readonly MemoryEntryView[]>([])

  const notify = (message: string, tone: 'success' | 'error' = 'success'): void =>
    onNotify?.(message, tone)

  useEffect(() => {
    let active = true
    Promise.all([client.status(botId), client.workflows(botId)])
      .then(([next, rows]) => {
        if (!active) return
        setStatus(next)
        setFailed(false)
        setWorkflows(rows)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [client, botId])

  const reload = (): void => {
    Promise.all([client.status(botId), client.workflows(botId)])
      .then(([next, rows]) => {
        setStatus(next)
        setWorkflows(rows)
      })
      .catch(() => notify('Could not reload memory.', 'error'))
  }

  const optIn = (): void => {
    client
      .optIn(botId, true)
      .then(() => {
        notify('Memory is on for this bot.')
        reload()
      })
      .catch(() => notify('Could not turn on memory.', 'error'))
  }

  const runSearch = (event: FormEvent): void => {
    event.preventDefault()
    const text = query.trim()
    if (text === '') {
      setResults(null)
      return
    }
    client
      .search(botId, text)
      .then((rows) => setResults(rows))
      .catch(() => notify('Could not search memory.', 'error'))
  }

  const clearSearch = (): void => {
    setQuery('')
    setResults(null)
  }

  const saveEdit = (): void => {
    if (editing === null) return
    client
      .update(editing.id, { value: parseEdit(editing.text) })
      .then(() => {
        setEditing(null)
        notify('Memory updated.')
        reload()
      })
      .catch(() => notify('Could not update that memory.', 'error'))
  }

  const remove = (id: string): void => {
    // Deletion is destructive, so the first click only arms the button.
    if (pendingDelete !== id) {
      setPendingDelete(id)
      return
    }
    setPendingDelete(null)
    client
      .remove(id)
      .then(() => {
        setResults((rows) => (rows === null ? null : rows.filter((row) => row.id !== id)))
        notify('Memory deleted.')
        reload()
      })
      .catch(() => notify('Could not delete that memory.', 'error'))
  }

  const forgetAll = (): void => {
    if (!pendingForget) {
      setPendingForget(true)
      return
    }
    setPendingForget(false)
    client
      .forgetAll(botId)
      .then((deleted) => {
        setResults(null)
        setQuery('')
        notify(`Forgot ${plural(deleted, 'memory', 'memories')}.`)
        reload()
      })
      .catch(() => notify('Could not forget memory.', 'error'))
  }

  const exportAll = (): void => {
    client
      .exportBot(botId)
      .then((bundle) => {
        downloadJson(bundle, `h1bot-memory-${botId}.json`)
        notify('Memory exported.')
      })
      .catch(() => notify('Could not export memory.', 'error'))
  }

  const setWorkflowStatus = (id: string, action: 'confirm' | 'dismiss'): void => {
    client
      .setWorkflowStatus(id, botId, action)
      .then((updated) => {
        setWorkflows((rows) => rows.map((row) => (row.id === updated.id ? updated : row)))
        notify(action === 'confirm' ? 'Workflow confirmed.' : 'Workflow dismissed.')
      })
      .catch(() => notify(`Could not ${action} that workflow.`, 'error'))
  }

  if (failed) {
    return (
      <Empty
        title="Memory is not available"
        text="The local runtime did not answer for memory, so the tab is hidden. Restart the service and try again."
      />
    )
  }

  if (status === null) return <p className="panel__label">Loading memory…</p>

  if (!status.botEnabled) {
    return (
      <div className="locked-card">
        <Icon name="bookmark" size={16} />
        <p>
          Memory is off for this bot. When it is on, the bot keeps notes and learned workflows between
          tasks. Nothing is recorded until then.
        </p>
        <button type="button" className="btn btn--glass btn--sm" onClick={optIn}>
          Turn on memory
        </button>
      </div>
    )
  }

  const entries = results ?? status.entries.filter((entry) => entry.kind !== 'workflow')
  const proposals = workflows.filter((entry) => entry.status === 'proposed' || entry.status === 'confirmed')

  return (
    <>
      <section className="panel__section" aria-labelledby="memory-entries">
        <h3 id="memory-entries" className="panel__subhead">
          Memory
        </h3>
        <p className="panel__label">
          {plural(status.usage.entries, 'entry', 'entries')} · {formatBytes(status.usage.bytes)} of{' '}
          {formatBytes(status.usage.budgetBytes)}
        </p>

        <form className="memory-search" role="search" onSubmit={runSearch}>
          <div className="search">
            <Icon name="search" size={14} />
            <input
              type="search"
              aria-label="Search memory"
              placeholder="Search memory"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="memory-actions">
            <button type="submit" className="btn btn--glass btn--sm">
              Search
            </button>
            {results === null ? null : (
              <button type="button" className="btn btn--ghost btn--sm" onClick={clearSearch}>
                Clear
              </button>
            )}
          </div>
        </form>

        {entries.length === 0 ? (
          <Empty
            title={results === null ? 'Nothing remembered yet' : 'No matches'}
            text={
              results === null
                ? 'Facts and summaries this bot keeps across tasks appear here.'
                : 'No memory entry contains that text.'
            }
          />
        ) : (
          <ul className="routines">
            {entries.map((entry) => (
              <li key={entry.id} className="routine-card">
                <div className="routine-card__top">
                  <span className="routine-card__icon" aria-hidden="true">
                    <Icon name="bookmark" size={15} />
                  </span>
                  <span className="routine-card__name">{entry.key}</span>
                  <span className="chip chip--sm">{MEMORY_KIND_LABELS[entry.kind]}</span>
                </div>

                {editing?.id === entry.id ? (
                  <div className="field">
                    <label className="field__label" htmlFor={`memory-edit-${entry.id}`}>
                      Value
                    </label>
                    <textarea
                      id={`memory-edit-${entry.id}`}
                      rows={4}
                      value={editing.text}
                      onChange={(event) => setEditing({ id: entry.id, text: event.target.value })}
                    />
                  </div>
                ) : (
                  <p className="routine-card__schedule">{memoryValuePreview(entry.value)}</p>
                )}

                <div className="routine-card__foot">
                  <span className="routine-card__next">{relativeTime(entry.updatedAt, now)}</span>
                  {editing?.id === entry.id ? (
                    <div className="memory-actions">
                      <button type="button" className="btn btn--glass btn--sm" onClick={saveEdit}>
                        Save
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => setEditing(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="memory-actions">
                      <button
                        type="button"
                        className="btn btn--glass btn--sm"
                        aria-label={`Edit ${entry.key}`}
                        onClick={() => {
                          setPendingDelete(null)
                          setEditing({ id: entry.id, text: editText(entry.value) })
                        }}
                      >
                        <Icon name="pencil" size={13} />
                        Edit
                      </button>
                      <button
                        type="button"
                        className={`btn btn--sm ${pendingDelete === entry.id ? 'btn--danger' : 'btn--danger-quiet'}`}
                        aria-label={`Delete ${entry.key}`}
                        onClick={() => remove(entry.id)}
                      >
                        <Icon name="trash" size={13} />
                        {pendingDelete === entry.id ? 'Confirm delete' : 'Delete'}
                      </button>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="memory-actions">
          <button type="button" className="btn btn--glass btn--sm" onClick={exportAll}>
            <Icon name="external" size={13} />
            Export
          </button>
          <button
            type="button"
            className={`btn btn--sm ${pendingForget ? 'btn--danger' : 'btn--danger-quiet'}`}
            onClick={forgetAll}
          >
            <Icon name="trash" size={13} />
            {pendingForget ? 'Confirm forget all' : 'Forget all'}
          </button>
        </div>
        {pendingForget ? (
          <p className="form__text form__notice--danger">
            Forget all deletes every memory for this bot. It cannot be undone.
          </p>
        ) : null}
      </section>

      <section className="panel__section" aria-labelledby="memory-workflows">
        <h3 id="memory-workflows" className="panel__subhead">
          Learned workflows
        </h3>
        {proposals.length === 0 ? (
          <Empty
            title="No learned workflows"
            text="When a task succeeds, its steps are proposed here and are not reused until you confirm them."
          />
        ) : (
          <ul className="routines">
            {proposals.map((workflow) => (
              <li key={workflow.id} className="routine-card">
                <div className="routine-card__top">
                  <span className="routine-card__icon" aria-hidden="true">
                    <Icon name="list-check" size={15} />
                  </span>
                  <span className="routine-card__name">{workflowName(workflow)}</span>
                  {workflow.status === undefined ? null : (
                    <span className="chip chip--sm">{MEMORY_STATUS_LABELS[workflow.status]}</span>
                  )}
                </div>
                <p className="routine-card__schedule">{memoryValuePreview(workflow.value)}</p>
                <div className="routine-card__foot">
                  <span className="routine-card__next">{relativeTime(workflow.updatedAt, now)}</span>
                  {workflow.status === 'proposed' ? (
                    <div className="memory-actions">
                      <button
                        type="button"
                        className="btn btn--glass btn--sm"
                        aria-label={`Confirm ${workflowName(workflow)}`}
                        onClick={() => setWorkflowStatus(workflow.id, 'confirm')}
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        aria-label={`Dismiss ${workflowName(workflow)}`}
                        onClick={() => setWorkflowStatus(workflow.id, 'dismiss')}
                      >
                        Dismiss
                      </button>
                    </div>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
