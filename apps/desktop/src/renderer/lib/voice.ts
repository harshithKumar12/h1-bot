import {
  VoiceCaptureError,
  type VoiceCapture,
} from '../data/transcription.js'

/**
 * Browser microphone capture (D15).
 *
 * `MediaRecorder` is only constructed when a recording starts, so importing
 * this module in jsdom or in a window without microphone support is harmless.
 * Every failure is mapped onto a `VoiceCaptureError` code the UI can explain.
 */

type RecorderFactory = new (stream: MediaStream, options?: MediaRecorderOptions) => MediaRecorder

interface CaptureEnvironment {
  readonly mediaDevices?: Pick<MediaDevices, 'getUserMedia'>
  readonly recorder?: RecorderFactory
  /** Prefer Opus when the platform claims support; otherwise let it choose. */
  readonly preferredMimeType?: string
}

function mapMediaError(error: unknown): VoiceCaptureError {
  const name = error instanceof Error ? error.name : ''
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
    case 'PermissionDeniedError':
      return new VoiceCaptureError('permission_denied', 'Microphone access was denied.')
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return new VoiceCaptureError('no_microphone', 'No microphone was found.')
    case 'NotReadableError':
    case 'TrackStartError':
      return new VoiceCaptureError('microphone_busy', 'The microphone is in use.')
    default:
      return new VoiceCaptureError('failed', 'The microphone could not be started.')
  }
}

export function createMediaRecorderCapture(environment: CaptureEnvironment = {}): VoiceCapture {
  const mediaDevices =
    environment.mediaDevices ??
    (typeof navigator === 'undefined' ? undefined : navigator.mediaDevices)
  const Recorder: RecorderFactory | undefined =
    environment.recorder ??
    (typeof MediaRecorder === 'undefined' ? undefined : (MediaRecorder as unknown as RecorderFactory))

  let recorder: MediaRecorder | null = null
  let stream: MediaStream | null = null
  let chunks: BlobPart[] = []

  const release = (): void => {
    recorder = null
    chunks = []
    if (stream !== null) {
      for (const track of stream.getTracks()) track.stop()
      stream = null
    }
  }

  return {
    async start(): Promise<void> {
      if (recorder !== null) return
      if (mediaDevices === undefined || Recorder === undefined) {
        throw new VoiceCaptureError('unsupported', 'Audio capture is not available in this window.')
      }
      let media: MediaStream
      try {
        media = await mediaDevices.getUserMedia({ audio: true })
      } catch (error) {
        throw mapMediaError(error)
      }
      try {
        const preferred = environment.preferredMimeType ?? 'audio/webm;codecs=opus'
        const supported =
          typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(preferred)
        recorder = supported ? new Recorder(media, { mimeType: preferred }) : new Recorder(media)
        chunks = []
        recorder.addEventListener('dataavailable', (event) => {
          if (event.data.size > 0) chunks.push(event.data)
        })
        recorder.start()
        stream = media
      } catch (error) {
        for (const track of media.getTracks()) track.stop()
        throw mapMediaError(error)
      }
    },

    stop(): Promise<Blob> {
      const active = recorder
      if (active === null) {
        return Promise.reject(new VoiceCaptureError('failed', 'No recording is in progress.'))
      }
      return new Promise<Blob>((resolve, reject) => {
        active.addEventListener(
          'error',
          () => {
            release()
            reject(new VoiceCaptureError('failed', 'The recording failed.'))
          },
          { once: true },
        )
        active.addEventListener(
          'stop',
          () => {
            const type = active.mimeType === '' ? 'audio/webm' : active.mimeType
            const blob = new Blob(chunks, { type })
            release()
            resolve(blob)
          },
          { once: true },
        )
        try {
          active.stop()
        } catch {
          release()
          reject(new VoiceCaptureError('failed', 'The recording could not be stopped.'))
        }
      })
    },

    cancel(): void {
      const active = recorder
      if (active !== null && active.state !== 'inactive') {
        try {
          active.stop()
        } catch {
          // Cancelling is best-effort; the tracks are released either way.
        }
      }
      release()
    },
  }
}
