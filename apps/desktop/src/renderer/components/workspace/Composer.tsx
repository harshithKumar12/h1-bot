import { useEffect, useId, useRef, useState } from 'react'
import type { PermissionLevel } from '@h1bot/contracts'
import { type AttachmentRecord, type BotRecord } from '../../data/types'
import {
  voiceCaptureMessage,
  type TranscriptionStatus,
  type VoiceCapture,
  type VoiceInput,
} from '../../data/transcription'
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
  /** Present only behind the transcription flag (D15); absent renders the old composer. */
  readonly voice?: VoiceInput
}

type RecordingState = 'idle' | 'starting' | 'recording' | 'transcribing'

/**
 * Glass pill composer (design-desktop §5): "+" attach, the message field, and
 * send. No model, folder or permission chips live here — those are bot settings.
 *
 * Push-to-talk (D15) is additive: a microphone appears only when the local
 * server proved the configured endpoint transcribes. A recording becomes a
 * draft, never a sent message.
 */
export function Composer({
  bot,
  locked,
  lockedReason,
  modelProblem = null,
  onSend,
  onOpenSettings,
  voice,
}: Props) {
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<AttachmentRecord[]>([])
  const [sending, setSending] = useState(false)
  const [voiceStatus, setVoiceStatus] = useState<TranscriptionStatus | null>(null)
  const [recording, setRecording] = useState<RecordingState>('idle')
  const [voiceError, setVoiceError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const captureRef = useRef<VoiceCapture | null>(null)
  const fileId = useId()

  useEffect(() => {
    setText('')
    setAttachments([])
  }, [bot.id])

  // A bot switch or unmount must never leave the microphone open.
  useEffect(() => {
    return () => {
      captureRef.current?.cancel()
      captureRef.current = null
    }
  }, [bot.id, voice])

  // Ask the local server whether the configured endpoint really transcribes.
  // Until it answers (and whenever it says no) no microphone is offered.
  useEffect(() => {
    if (voice === undefined) return
    let active = true
    setVoiceStatus(null)
    setVoiceError(null)
    setRecording('idle')
    void voice.availability
      .status()
      .then((status) => {
        if (active) setVoiceStatus(status)
      })
      .catch(() => {
        if (active) {
          setVoiceStatus({
            supported: false,
            capability: 'unreachable',
            model: '',
            reason: 'Voice input could not be checked.',
          })
        }
      })
    return () => {
      active = false
    }
  }, [voice])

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

  const startRecording = async (): Promise<void> => {
    if (voice === undefined || blocked || recording !== 'idle') return
    setVoiceError(null)
    setRecording('starting')
    const capture = voice.createCapture()
    try {
      await capture.start()
      captureRef.current = capture
      setRecording('recording')
    } catch (error) {
      capture.cancel()
      setVoiceError(voiceCaptureMessage(error))
      setRecording('idle')
    }
  }

  const stopRecording = async (): Promise<void> => {
    const capture = captureRef.current
    if (voice === undefined || capture === null) return
    captureRef.current = null
    setRecording('transcribing')
    try {
      const blob = await capture.stop()
      const result = await voice.transcription.transcribe({
        audio: new Uint8Array(await blob.arrayBuffer()),
        mimeType: blob.type === '' ? 'audio/webm' : blob.type,
      })
      const cleaned = result.text.trim()
      if (cleaned === '') {
        setVoiceError('No speech was detected in that recording.')
        return
      }
      // Insert for review only. Sending stays an explicit action.
      setVoiceError(null)
      setText((current) => (current.trim() === '' ? cleaned : `${current.replace(/\s+$/, '')} ${cleaned}`))
      inputRef.current?.focus()
    } catch (error) {
      setVoiceError(
        error instanceof Error && error.message !== ''
          ? error.message
          : 'The recording could not be transcribed. Try again.',
      )
    } finally {
      setRecording('idle')
    }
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
          ref={inputRef}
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

        {voice === undefined || voiceStatus === null || !voiceStatus.supported ? null : (
          <button
            type="button"
            className={`icon-btn composer__mic${recording === 'recording' ? ' composer__mic--recording' : ''}`}
            aria-label={recording === 'recording' ? 'Stop recording' : 'Record voice input'}
            aria-pressed={recording === 'recording'}
            title={
              recording === 'recording'
                ? 'Stop and turn the recording into text'
                : 'Push to talk: record, then review the text before sending'
            }
            onClick={() => {
              if (recording === 'recording') {
                void stopRecording()
              } else {
                void startRecording()
              }
            }}
            disabled={blocked || recording === 'starting' || recording === 'transcribing'}
          >
            <Icon name={recording === 'transcribing' ? 'refresh' : 'mic'} size={16} />
          </button>
        )}

        <button
          type="submit"
          className="composer__send"
          aria-label="Send"
          disabled={!canSend}
          title={locked ? (lockedReason ?? undefined) : (modelProblem ?? 'Send (Ctrl+Enter)')}
        >
          <Icon name="send" size={16} />
        </button>
      </div>

      {voice === undefined || voiceStatus === null || voiceStatus.supported ? null : (
        <p className="composer__voice composer__voice--muted">
          <Icon name="mic" size={12} />
          {voiceStatus.reason}
        </p>
      )}

      {voice === undefined || voiceStatus === null || !voiceStatus.supported || recording === 'idle' ? null : (
        <p className="composer__voice" role="status" aria-live="polite">
          {recording === 'recording'
            ? 'Recording. Stop to turn it into text.'
            : recording === 'starting'
              ? 'Starting the microphone...'
              : 'Transcribing...'}
        </p>
      )}

      {voiceError === null ? null : (
        <p className="composer__voice composer__voice--error" role="alert">
          <Icon name="alert" size={12} />
          {voiceError}
        </p>
      )}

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
