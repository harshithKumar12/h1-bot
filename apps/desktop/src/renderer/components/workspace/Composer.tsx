import { useEffect, useId, useRef, useState } from 'react'
import type { PermissionLevel } from '@h1bot/contracts'
import { type AttachmentRecord, type BotRecord } from '../../data/types'
import { fileKind, formatBytes, uid } from '../../lib/format'
import { Icon } from '../ui/Icon'

export interface SendInput {
  readonly text: string
  readonly attachments: readonly AttachmentRecord[]
  readonly permissionLevel: PermissionLevel
}

export interface Props {
  readonly bot: BotRecord
  readonly locked: boolean
  readonly lockedReason: string | null
  /** "Set up a model" when no endpoint/model/key is saved yet (F4). */
  readonly modelProblem?: string | null
  readonly onSend: (input: SendInput) => Promise<boolean>
  readonly onOpenSettings: () => void
}

/**
 * Glass pill composer (design-desktop §5): "+" attach, the message field, and
 * send. No model, folder or permission chips live here — those are bot settings.
 */
export function Composer({ bot, locked, lockedReason, modelProblem = null, onSend, onOpenSettings }: Props) {
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<AttachmentRecord[]>([])
  const [sending, setSending] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const fileId = useId()

  useEffect(() => {
    setText('')
    setAttachments([])
  }, [bot.id])

  const blocked = locked || modelProblem !== null
  const canSend = !blocked && !sending && text.trim().length > 0

  const submit = async (): Promise<void> => {
    if (!canSend) return
    setSending(true)
    try {
      const ok = await onSend({
        text: text.trim(),
        attachments,
        permissionLevel: bot.permissionLevel,
      })
      if (ok) {
        setText('')
        setAttachments([])
      }
    } finally {
      setSending(false)
    }
  }

  const addFiles = (files: FileList | null): void => {
    if (files === null) return
    const next = [...files].map<AttachmentRecord>((file) => ({
      id: uid('att'),
      name: file.name,
      kind: fileKind(file),
      sizeLabel: formatBytes(file.size),
    }))
    setAttachments((current) => [...current, ...next])
  }

  return (
    <form
      className="composer"
      aria-label="Composer"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      {attachments.length === 0 ? null : (
        <ul className="attachments composer__attachments" aria-label="Attached files">
          {attachments.map((item) => (
            <li key={item.id} className="attachment">
              <Icon name={item.kind === 'image' ? 'image' : item.kind === 'folder' ? 'folder' : 'file'} size={14} />
              <span className="attachment__name">{item.name}</span>
              {item.sizeLabel === undefined ? null : <span className="attachment__size">{item.sizeLabel}</span>}
              <button
                type="button"
                className="icon-btn icon-btn--tiny"
                aria-label={`Remove ${item.name}`}
                onClick={() => setAttachments((current) => current.filter((entry) => entry.id !== item.id))}
              >
                <Icon name="close" size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="composer__pill">
        <input
          ref={fileRef}
          id={`${fileId}-files`}
          type="file"
          multiple
          className="visually-hidden"
          onChange={(event) => {
            addFiles(event.target.files)
            event.target.value = ''
          }}
        />
        <button
          type="button"
          className="icon-btn composer__attach"
          aria-label="Attach files"
          title="Attach files"
          onClick={() => fileRef.current?.click()}
          disabled={blocked}
        >
          <Icon name="plus" size={18} />
        </button>

        <textarea
          id={`${fileId}-message`}
          className="composer__input"
          rows={1}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={`Message ${bot.name}`}
          aria-label={`Message ${bot.name}`}
          disabled={blocked}
          aria-describedby={`${fileId}-hint`}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
              event.preventDefault()
              void submit()
            }
          }}
        />

        <button
          type="submit"
          className="composer__send"
          aria-label="Send"
          disabled={!canSend}
          title={locked ? (lockedReason ?? undefined) : modelProblem ?? 'Send (Ctrl+Enter)'}
        >
          <Icon name="send" size={16} />
        </button>
      </div>

      <p id={`${fileId}-hint`} className={`composer__hint${blocked ? ' composer__hint--locked' : ''}`}>
        {modelProblem !== null ? (
          <>
            <Icon name="alert" size={13} />
            {modelProblem}
            <button type="button" className="link-btn" onClick={onOpenSettings}>
              Open settings
            </button>
          </>
        ) : locked ? (
          <>
            <Icon name="lock" size={13} />
            {lockedReason}
          </>
        ) : (
          'Ctrl+Enter sends. Attachments stay on this computer.'
        )}
      </p>
    </form>
  )
}
