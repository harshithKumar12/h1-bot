import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { makeDeps, renderWorkspace, NOW } from './helpers'
import { previewEntitlement } from '../src/renderer/data/mock-workspace'
import {
  VoiceCaptureError,
  type TranscriptionCapability,
  type TranscriptionPort,
  type TranscriptionStatus,
  type VoiceCapture,
  type VoiceInput,
} from '../src/renderer/data/transcription'
import { transcriptionFlag } from '../src/renderer/config/flags'

const READY: TranscriptionStatus = {
  supported: true,
  capability: 'ready',
  model: 'whisper-1',
  reason: 'Voice input is ready.',
}

interface VoiceDouble {
  readonly voice: VoiceInput
  readonly capture: {
    start: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
    cancel: ReturnType<typeof vi.fn>
  }
  readonly status: ReturnType<typeof vi.fn>
  readonly transcribe: ReturnType<typeof vi.fn>
}

function makeVoice(
  options: {
    status?: TranscriptionStatus
    startError?: VoiceCaptureError
    transcript?: string
    transcribeError?: Error
  } = {},
): VoiceDouble {
  const capture = {
    start: vi.fn(async () => {
      if (options.startError !== undefined) throw options.startError
    }),
    stop: vi.fn(async () => new Blob(['recorded-audio'], { type: 'audio/webm' })),
    cancel: vi.fn(),
  }
  const status = vi.fn(async () => options.status ?? READY)
  const transcribe = vi.fn(async () => {
    if (options.transcribeError !== undefined) throw options.transcribeError
    return {
      text: options.transcript ?? 'buy milk',
      segments: [],
      durationMs: 0,
      model: 'whisper-1',
      at: NOW,
    }
  })
  return {
    voice: {
      transcription: { transcribe } as unknown as TranscriptionPort,
      availability: { status },
      createCapture: () => capture as unknown as VoiceCapture,
    },
    capture,
    status,
    transcribe,
  }
}

function thread() {
  return screen.getByRole('region', { name: 'Conversation with Build bot' })
}

describe('voice feature flag (D15)', () => {
  it('is off unless the build sets it', () => {
    expect(transcriptionFlag(undefined)).toBe(false)
    expect(transcriptionFlag('0')).toBe(false)
    expect(transcriptionFlag('true')).toBe(false)
    expect(transcriptionFlag('1')).toBe(true)
  })

  it('leaves the composer exactly as before when no voice dep is attached', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    expect(within(thread()).queryByRole('button', { name: 'Record voice input' })).toBeNull()
    expect(within(thread()).queryByText(/Voice input/)).toBeNull()
    expect(within(thread()).getByText(/Ctrl\+Enter sends/)).toBeInTheDocument()
  })
})

describe('push-to-talk composer (D15)', () => {
  it('records, transcribes and inserts the text for review without sending', async () => {
    const double = makeVoice({ transcript: 'summarise the build log' })
    const deps = await makeDeps({ voice: double.voice })
    renderWorkspace(deps)

    const mic = await within(thread()).findByRole('button', { name: 'Record voice input' })
    fireEvent.click(mic)

    await waitFor(() => expect(double.capture.start).toHaveBeenCalledTimes(1))
    const stop = await within(thread()).findByRole('button', { name: 'Stop recording' })
    expect(stop).toHaveAttribute('aria-pressed', 'true')
    expect(within(thread()).getByText('Recording. Stop to turn it into text.')).toBeInTheDocument()

    fireEvent.click(stop)

    const input = within(thread()).getByRole('textbox', { name: 'Message Build bot' })
    await waitFor(() => expect(input).toHaveValue('summarise the build log'))
    expect(input).toHaveFocus()
    expect(double.transcribe).toHaveBeenCalledTimes(1)
    expect(double.transcribe.mock.calls[0]?.[0]).toMatchObject({ mimeType: 'audio/webm' })

    // Nothing was sent: the transcript is a draft the person reviews first.
    expect(within(thread()).queryByText('summarise the build log', { selector: '.msg__text' })).toBeNull()
    expect(within(thread()).getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  it('appends to an existing draft with a single space', async () => {
    const double = makeVoice({ transcript: 'before Friday' })
    const deps = await makeDeps({ voice: double.voice })
    renderWorkspace(deps)

    const input = within(thread()).getByRole('textbox', { name: 'Message Build bot' })
    fireEvent.change(input, { target: { value: 'Send the report  ' } })

    fireEvent.click(await within(thread()).findByRole('button', { name: 'Record voice input' }))
    fireEvent.click(await within(thread()).findByRole('button', { name: 'Stop recording' }))

    await waitFor(() => expect(input).toHaveValue('Send the report before Friday'))
  })

  it('explains a denied microphone and does not call the endpoint', async () => {
    const double = makeVoice({
      startError: new VoiceCaptureError('permission_denied', 'denied'),
    })
    const deps = await makeDeps({ voice: double.voice })
    renderWorkspace(deps)

    fireEvent.click(await within(thread()).findByRole('button', { name: 'Record voice input' }))

    expect(await within(thread()).findByRole('alert')).toHaveTextContent(
      'Microphone access was denied. Allow it in your system settings to use voice input.',
    )
    expect(double.capture.cancel).toHaveBeenCalled()
    expect(double.transcribe).not.toHaveBeenCalled()
    expect(within(thread()).getByRole('button', { name: 'Record voice input' })).toBeEnabled()
  })

  it('keeps the draft and explains a failed transcription', async () => {
    const double = makeVoice({
      transcribeError: new Error('Add your API key in Settings to use voice input.'),
    })
    const deps = await makeDeps({ voice: double.voice })
    renderWorkspace(deps)

    const input = within(thread()).getByRole('textbox', { name: 'Message Build bot' })
    fireEvent.change(input, { target: { value: 'Keep this' } })

    fireEvent.click(await within(thread()).findByRole('button', { name: 'Record voice input' }))
    fireEvent.click(await within(thread()).findByRole('button', { name: 'Stop recording' }))

    expect(await within(thread()).findByRole('alert')).toHaveTextContent(
      'Add your API key in Settings',
    )
    expect(input).toHaveValue('Keep this')
  })

  it('explains an empty transcript instead of inserting nothing', async () => {
    const double = makeVoice({ transcript: '   ' })
    const deps = await makeDeps({ voice: double.voice })
    renderWorkspace(deps)

    fireEvent.click(await within(thread()).findByRole('button', { name: 'Record voice input' }))
    fireEvent.click(await within(thread()).findByRole('button', { name: 'Stop recording' }))

    expect(await within(thread()).findByRole('alert')).toHaveTextContent(
      'No speech was detected in that recording.',
    )
    expect(within(thread()).getByRole('textbox', { name: 'Message Build bot' })).toHaveValue('')
  })

  it('offers the microphone only when the probe says ready', async () => {
    const double = makeVoice()
    const deps = await makeDeps({ voice: double.voice })
    renderWorkspace(deps)

    expect(await within(thread()).findByRole('button', { name: 'Record voice input' })).toBeEnabled()
    expect(double.status).toHaveBeenCalledTimes(1)
    // A ready answer is not a warning line: nothing is explained away.
    expect(within(thread()).queryByText('Voice input is ready.')).toBeNull()
  })

  const PROBE_FAILURES: ReadonlyArray<readonly [TranscriptionCapability, string]> = [
    ['unauthorized', 'The transcription endpoint rejected the saved key.'],
    ['unsupported', 'The configured endpoint does not offer transcription.'],
    ['unreachable', 'The transcription endpoint could not be reached.'],
  ]

  it.each(PROBE_FAILURES)(
    'explains the %s probe and offers no microphone',
    async (capability, reason) => {
      const double = makeVoice({
        status: { supported: false, capability, model: 'whisper-1', reason },
      })
      renderWorkspace(await makeDeps({ voice: double.voice }))

      expect(await within(thread()).findByText(reason)).toBeInTheDocument()
      expect(within(thread()).queryByRole('button', { name: 'Record voice input' })).toBeNull()
      expect(double.status).toHaveBeenCalledTimes(1)
      expect(double.transcribe).not.toHaveBeenCalled()
    },
  )

  it('offers no microphone when the endpoint cannot transcribe', async () => {
    const double = makeVoice({
      status: {
        supported: false,
        capability: 'no_endpoint',
        model: 'whisper-1',
        reason: 'Add your model endpoint in Settings to use voice input.',
      },
    })
    const deps = await makeDeps({ voice: double.voice })
    renderWorkspace(deps)

    expect(
      await within(thread()).findByText('Add your model endpoint in Settings to use voice input.'),
    ).toBeInTheDocument()
    expect(within(thread()).queryByRole('button', { name: 'Record voice input' })).toBeNull()
  })

  it('offers no microphone on a read-only plan', async () => {
    const double = makeVoice()
    const deps = await makeDeps({
      voice: double.voice,
      entitlement: previewEntitlement('trial-ended', NOW),
    })
    renderWorkspace(deps)

    expect(within(thread()).queryByRole('button', { name: 'Record voice input' })).toBeNull()
    expect(within(thread()).getByText(/read-only/)).toBeInTheDocument()
  })
})
