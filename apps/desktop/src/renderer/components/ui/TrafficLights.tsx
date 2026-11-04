import type { WindowControls } from '../window/WindowShell'

export interface Props {
  readonly controls: WindowControls
  readonly floating?: boolean
}

/** Mac-style caption dots. Each one has an accessible name, not colour alone. */
export function TrafficLights({ controls, floating = false }: Props) {
  return (
    <div className={`traffic${floating ? ' traffic--floating' : ''}`} aria-label="Window controls">
      <button
        type="button"
        className="traffic__dot traffic__dot--close"
        onClick={controls.close}
        aria-label="Close window"
        title="Close window"
      />
      <button
        type="button"
        className="traffic__dot traffic__dot--min"
        onClick={controls.minimize}
        aria-label="Minimize window"
        title="Minimize window"
      />
      <button
        type="button"
        className="traffic__dot traffic__dot--zoom"
        onClick={controls.toggleMaximize}
        aria-label={controls.maximized ? 'Restore window size' : 'Maximize window'}
        aria-pressed={controls.maximized}
        title={controls.maximized ? 'Restore window size' : 'Maximize window'}
      />
    </div>
  )
}
