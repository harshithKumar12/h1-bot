import { useEffect, useId, useRef, useState } from 'react'
import type { PermissionLevel } from '@h1bot/contracts'
import {
  PERMISSION_LABELS,
  modelLabel,
  type AttachmentRecord,
  type BotRecord,
} from '../../data/types'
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
  readonly onSend: (input: SendInput) => Promise<boolean>
  readonly onOpenSettings: () => void
}

function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

export function Composer({ bot, locked, lockedReason, onSend, onOpenSettings }: Props) {
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<AttachmentRecord[]>([])
  const [permission, setPermission] = useState<PermissionLevel>(bot.permissionLevel)
  const [sending, setSending] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const fileId = useId()

  useEffect(() => {
    setPermission(bot.permissionLevel)
    setText('')
    setAttachments([])
  }, [bot.id, bot.permissionLevel])

  const canSend = !locked && !sending && text.trim().length > 0

  const submit = async (): Promise<void> => {
    if (!canSend) return
    setSending(true)
    try {
      const ok = await onSend({ text: text.trim(), attachments, permissionLevel: permission })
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

      <label className="visually-hidden" htmlFor={`${fileId}-message`}>
        Message {bot.name}
      </label>
      <textarea
        id={`${fileId}-message`}
        className="composer__input"
        rows={1}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={locked ? 'New tasks are locked. Manage your plan to continue.' : 'Give this bot a goal or reply'}
        disabled={locked}
        aria-describedby={`${fileId}-hint`}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault()
            void submit()
          }
        }}
      />

      <div className="composer__bar">
        <div className="composer__chips">
          <button
            type="button"
            className="chip chip--interactive chip--sm"
            onClick={onOpenSettings}
            title="Model provider and key"
          >
            <Icon name="key" size={14} />
            {modelLabel(bot.model)}
          </button>
          <span className="chip chip--sm" title={bot.workspaceDir}>
            <Icon name="folder" size={14} />
            {folderName(bot.workspaceDir)}
          </span>
          <label className="chip chip--sm chip--select">
            <Icon name="shield" size={14} />
            <span className="visually-hidden">Permission level</span>
            <select
              value={permission}
              onChange={(event) => setPermission(event.target.value as PermissionLevel)}
              disabled={locked}
              aria-label="Permission level"
            >
              <option value="read_only">{PERMISSION_LABELS.read_only}</option>
              <option value="workspace_write">{PERMISSION_LABELS.workspace_write}</option>
              <option value="restricted_shell">{PERMISSION_LABELS.restricted_shell}</option>
            </select>
            <Icon name="chevron-down" size={13} />
          </label>
        </div>

        <div className="composer__actions">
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
            className="icon-btn"
            aria-label="Attach files"
            onClick={() => fileRef.current?.click()}
            disabled={locked}
          >
            <Icon name="paperclip" size={18} />
          </button>
          <button
            type="submit"
            className="send-btn"
            aria-label="Send"
            disabled={!canSend}
            title={locked ? (lockedReason ?? undefined) : 'Send (Ctrl+Enter)'}
          >
            <Icon name="send" size={18} />
          </button>
        </div>
      </div>

      <p id={`${fileId}-hint`} className={`composer__hint${locked ? ' composer__hint--locked' : ''}`}>
        {locked ? (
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
