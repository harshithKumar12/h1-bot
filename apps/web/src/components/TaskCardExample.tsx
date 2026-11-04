import { useState } from 'react'
import './TaskCardExample.css'
import { CheckIcon, ComputerIcon, ShieldIcon } from './icons'

export type TaskCardState = 'recovered' | 'approval'

export interface Props {
  readonly state: TaskCardState
}

/**
 * One illustrated task card inside the hero's live tasks panel (design.md §6).
 * It is a static illustration: nothing here calls an API and no task is executed.
 * State is carried by an icon and text, never by colour alone.
 */
export function TaskCardExample({ state }: Props) {
  const [approved, setApproved] = useState(false)

  if (state === 'recovered') {
    return (
      <article className="task-card glass glass--text">
        <h3 className="task-card__title">Nightly test run</h3>
        <p className="task-card__state">
          <ComputerIcon size={16} className="task-card__state-icon" />
          Recovered after restart
        </p>
        <dl className="task-card__rows">
          <div className="task-card__row">
            <dt>Started</dt>
            <dd className="tabular">02:00</dd>
          </div>
          <div className="task-card__row">
            <dt>Resumed</dt>
            <dd className="tabular">02:14</dd>
          </div>
        </dl>
      </article>
    )
  }

  return (
    <article className="task-card glass glass--text">
      <h3 className="task-card__title">Update dependencies</h3>
      <p className="task-card__state">
        <ShieldIcon size={16} className="task-card__state-icon" />
        {approved ? 'Approved by you' : 'Waiting for your approval'}
      </p>
      <dl className="task-card__rows">
        <div className="task-card__row">
          <dt>Wants to run</dt>
          <dd>
            <code className="task-card__code">npm install</code>
          </dd>
        </div>
      </dl>
      <div className="task-card__actions">
        {approved ? (
          <span className="task-card__approved" role="status">
            <CheckIcon size={16} />
            Approved
          </span>
        ) : (
          <>
            <button
              className="task-card__approve"
              type="button"
              onClick={() => setApproved(true)}
            >
              Approve
            </button>
            <button className="task-card__reject" type="button">
              Reject
            </button>
          </>
        )}
      </div>
    </article>
  )
}
