import { useEffect } from 'react'
import { Icon } from './Icon'

export interface ToastItem {
  readonly id: string
  readonly message: string
  readonly tone: 'success' | 'error'
}

export interface Props {
  readonly items: readonly ToastItem[]
  readonly onDismiss: (id: string) => void
}

function Toast({ item, onDismiss }: { item: ToastItem; onDismiss: (id: string) => void }) {
  useEffect(() => {
    const timer = window.setTimeout(() => onDismiss(item.id), 3400)
    return () => window.clearTimeout(timer)
  }, [item.id, onDismiss])

  return (
    <div className={`toast toast--${item.tone}`} role="status">
      <Icon name={item.tone === 'success' ? 'check' : 'alert'} size={16} />
      <span>{item.message}</span>
      <button type="button" className="icon-btn icon-btn--tiny" aria-label="Dismiss" onClick={() => onDismiss(item.id)}>
        <Icon name="close" size={14} />
      </button>
    </div>
  )
}

export function ToastStack({ items, onDismiss }: Props) {
  if (items.length === 0) return null
  return (
    <div className="toasts" aria-live="polite" aria-label="Notifications">
      {items.map((item) => (
        <Toast key={item.id} item={item} onDismiss={onDismiss} />
      ))}
    </div>
  )
}
