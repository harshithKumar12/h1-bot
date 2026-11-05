import './LiveTasksPanel.css'
import { TaskCardExample } from './TaskCardExample'
import { ComputerIcon } from './icons'

/**
 * The glass "live tasks" panel, top-right (design.md §6). It is the hero's
 * characteristic moment: an agent that was interrupted and recovered, and one
 * waiting for approval.
 *
 * This is a labelled illustration, not a live feed. The website never executes
 * tasks (ARCHITECTURE §1, CHECKLIST W8), so nothing here is wired to a runtime.
 */
export function LiveTasksPanel() {
  return (
    <section className="live-panel glass glass--text" aria-labelledby="live-panel-title">
      <span className="live-panel__handle" aria-hidden="true" />

      <div className="live-panel__head">
        <h2 className="live-panel__title" id="live-panel-title">
          <ComputerIcon size={16} className="live-panel__icon" />
          This computer
        </h2>
        <span className="live-panel__status">
          <span className="live-panel__pulse" aria-hidden="true" />
          Example
        </span>
      </div>

      <div className="live-panel__cards">
        <TaskCardExample state="recovered" />
        <TaskCardExample state="approval" />
      </div>

      <p className="live-panel__note">Illustration of the desktop app. Nothing runs on this page.</p>
    </section>
  )
}
