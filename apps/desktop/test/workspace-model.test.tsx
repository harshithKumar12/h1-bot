import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { DesktopDeps, ModelSettingsView, SettingsClient } from '../src/renderer/data/types'
import { makeDeps, renderWorkspace } from './helpers'

const UNCONFIGURED: ModelSettingsView = { modelEndpoint: null, model: null, hasKey: false }
const NO_KEY: ModelSettingsView = {
  modelEndpoint: 'https://model.example.test/v1',
  model: { provider: 'openai-compatible', model: 'example-model' },
  hasKey: false,
}

/** A settings store that reports nothing configured, like a fresh install. */
function unconfiguredSettings(view: ModelSettingsView): SettingsClient {
  return {
    read: async () => view,
    save: async () => view,
    test: async () => ({ ok: false, message: 'Add the endpoint base URL first.' }),
  }
}

/** Bots as the runtime stores them before Settings names a model. */
async function withPlaceholderBots(view: ModelSettingsView): Promise<DesktopDeps> {
  const deps = await makeDeps({ settings: unconfiguredSettings(view) })
  return {
    ...deps,
    bots: deps.bots.map((bot) => ({
      ...bot,
      model: { provider: 'openai-compatible', model: 'unconfigured' },
    })),
  }
}

describe('model setup gate (F4)', () => {
  it('shows "Set up a model" and keeps the composer closed until one is saved', async () => {
    const deps = await withPlaceholderBots(UNCONFIGURED)
    renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: /Conversation with/ })
    expect(await within(thread).findByText('Set up a model')).toBeInTheDocument()
    expect(within(thread).getByRole('button', { name: 'Send' })).toBeDisabled()

    fireEvent.click(within(thread).getByRole('button', { name: 'Open settings' }))
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
  })

  it('asks for the key when a model is set but none is saved', async () => {
    const deps = await makeDeps({ settings: unconfiguredSettings(NO_KEY) })
    renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: /Conversation with/ })
    expect(await within(thread).findByText('Add your model API key')).toBeInTheDocument()
    expect(within(thread).getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it('opens Settings instead of failing when the server refuses a task for a missing model', async () => {
    const deps = await makeDeps()
    // The client gate stays out of the way while the settings view is unknown,
    // so the server's 409 is what must land as a clear message.
    const refusal = Object.assign(new Error('Set up a model in Settings before starting a task.'), {
      code: 'model_missing',
      status: 409,
    })
    const createTask = vi.spyOn(deps.runtime, 'createTask').mockRejectedValue(refusal)
    renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: /Conversation with/ })
    fireEvent.change(within(thread).getByRole('textbox', { name: /^Message / }), {
      target: { value: 'Do the thing' },
    })
    fireEvent.click(within(thread).getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1))
    expect(
      await screen.findByText('Set up a model in Settings before starting a task.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
    // The draft is kept in the composer: a refused task does not clear it.
    expect(within(thread).getByRole('textbox', { name: /^Message / })).toHaveValue('Do the thing')
  })

  it('starts a task once a model and a key are saved', async () => {
    const deps = await makeDeps({ settings: unconfiguredSettings({ ...NO_KEY, hasKey: true }) })
    const createTask = vi.spyOn(deps.runtime, 'createTask')
    renderWorkspace(deps)

    const thread = screen.getByRole('region', { name: /Conversation with/ })
    expect(within(thread).queryByText('Set up a model')).not.toBeInTheDocument()
    fireEvent.change(within(thread).getByRole('textbox', { name: /^Message / }), {
      target: { value: 'Do the thing' },
    })
    fireEvent.click(within(thread).getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1))
  })

  it('shows the saved model in the bot dialog, not "Set up a model"', async () => {
    // Bots created before Settings was filled in still hold the placeholder;
    // the dialog must read the saved model so a new bot does not look broken.
    const deps = await withPlaceholderBots({ ...NO_KEY, hasKey: true })
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: 'New bot' }))
    const dialog = screen.getByRole('dialog')
    expect(await within(dialog).findByText('example-model')).toBeInTheDocument()
    expect(within(dialog).queryByText('Set up a model')).not.toBeInTheDocument()
  })
})
