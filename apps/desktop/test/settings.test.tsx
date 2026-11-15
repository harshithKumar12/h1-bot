import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SECRET_KEYS } from '@h1bot/contracts'
import { makeDeps, renderWorkspace } from './helpers'

const KEY_NAME = SECRET_KEYS.modelApiKey('openai-compatible')

function openSettings(): HTMLElement {
  fireEvent.keyDown(window, { key: ',', ctrlKey: true })
  return screen.getByRole('dialog', { name: 'Settings' })
}

/** The dialog reads the runtime asynchronously; wait until the fields are live. */
async function loaded(dialog: HTMLElement): Promise<void> {
  await waitFor(() => {
    expect(within(dialog).getByRole('button', { name: 'Save endpoint' })).toBeEnabled()
  })
}

describe('settings (D12)', () => {
  it('writes the model key through SecretsPort and never echoes it', async () => {
    const deps = await makeDeps()
    await deps.secrets.delete(KEY_NAME)
    const set = vi.spyOn(deps.secrets, 'set')
    renderWorkspace(deps)

    const dialog = openSettings()

    expect(
      await within(dialog).findByText('No key is saved yet. Add one to run tasks.'),
    ).toBeInTheDocument()
    const input = within(dialog).getByLabelText('Model API key')
    expect(input).toHaveAttribute('type', 'password')

    const secret = 'sk-test-value-should-never-render'
    fireEvent.change(input, { target: { value: secret } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save key' }))

    await waitFor(() => {
      expect(set).toHaveBeenCalledWith(KEY_NAME, secret)
    })

    await waitFor(() => {
      expect(input).toHaveValue('')
    })
    expect(await deps.secrets.get(KEY_NAME)).toBe(secret)
    expect(document.body.textContent).not.toContain(secret)
    expect(
      await within(dialog).findByText('A key is saved. It is not shown, and this app cannot read it back.'),
    ).toBeInTheDocument()
    expect(await within(dialog).findByRole('button', { name: 'Replace key' })).toBeInTheDocument()
  })

  it('loads and saves the endpoint through the runtime, not browser storage', async () => {
    const deps = await makeDeps()
    const save = vi.spyOn(deps.settings, 'save')
    renderWorkspace(deps)

    const dialog = openSettings()
    const baseUrl = within(dialog).getByLabelText('Base URL')
    const modelName = within(dialog).getByLabelText('Model name')

    // What the runtime stored comes back into the fields, so a relaunch shows it.
    await waitFor(() => expect(baseUrl).toHaveValue('https://model.example.test/v1'))
    expect(modelName).toHaveValue('example-model')
    expect(within(dialog).getByRole('heading', { name: 'OpenAI-compatible endpoint' })).toBeInTheDocument()
    expect(modelName).toHaveAttribute('placeholder', 'The model this endpoint serves')

    fireEvent.change(baseUrl, { target: { value: 'https://your-endpoint.example/v1' } })
    fireEvent.change(modelName, { target: { value: 'their-model' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save endpoint' }))

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        modelEndpoint: 'https://your-endpoint.example/v1',
        model: { provider: 'openai-compatible', model: 'their-model' },
      }),
    )
    expect(await screen.findByText('Endpoint saved')).toBeInTheDocument()
    expect(baseUrl).toHaveValue('https://your-endpoint.example/v1')
    expect(modelName).toHaveValue('their-model')

    // Nothing about the model is kept in the browser any more (F4).
    expect(window.localStorage.getItem('h1bot.model.endpoint')).toBeNull()
    expect(await deps.settings.read()).toMatchObject({
      modelEndpoint: 'https://your-endpoint.example/v1',
      model: { provider: 'openai-compatible', model: 'their-model' },
    })
  })

  it('tests the connection through the runtime and shows its answer', async () => {
    const deps = await makeDeps()
    const test = vi.spyOn(deps.settings, 'test')
    renderWorkspace(deps)

    const dialog = openSettings()
    await loaded(dialog)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Test connection' }))

    await waitFor(() =>
      expect(test).toHaveBeenCalledWith({
        modelEndpoint: 'https://model.example.test/v1',
        model: { provider: 'openai-compatible', model: 'example-model' },
      }),
    )
    expect(
      await within(dialog).findByText('Connected. The endpoint answered for this model.'),
    ).toBeInTheDocument()
  })

  it('validates the endpoint before claiming a connection works', async () => {
    const deps = await makeDeps()
    const test = vi.spyOn(deps.settings, 'test')
    renderWorkspace(deps)

    const dialog = openSettings()
    await loaded(dialog)
    fireEvent.change(within(dialog).getByLabelText('Base URL'), { target: { value: '' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Test connection' }))

    expect(within(dialog).getByText('Add the endpoint base URL first.')).toBeInTheDocument()
    expect(test).not.toHaveBeenCalled()
  })

  it('asks for a key before testing and never shows the stored key', async () => {
    const deps = await makeDeps()
    await deps.secrets.delete(KEY_NAME)
    renderWorkspace(deps)

    const dialog = openSettings()
    expect(
      await within(dialog).findByText('No key is saved yet. Add one to run tasks.'),
    ).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Test connection' }))

    expect(within(dialog).getByText('Add an API key first.')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('credential-stored-in-os-store')
  })

  it('shows account, plan and bot allowance', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const dialog = openSettings()

    expect(within(dialog).getByText('preview@local')).toBeInTheDocument()
    expect(within(dialog).getByText(/Monthly · renews/)).toBeInTheDocument()
    expect(within(dialog).getByText('4 of 10 bots used')).toBeInTheDocument()
    expect(within(dialog).getByText('This computer and 1 other')).toBeInTheDocument()
  })

  it('changes the default permission level for new bots', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const dialog = openSettings()
    const select = within(dialog).getByRole('combobox', { name: 'Default permission level' })
    expect(select).toHaveValue('workspace_write')

    fireEvent.change(select, { target: { value: 'read_only' } })

    expect(select).toHaveValue('read_only')
    expect(within(dialog).getByText('The bot can read files but cannot change them.')).toBeInTheDocument()
  })

  it('manages the approval email address and sends a test', async () => {
    const deps = await makeDeps()
    const client = deps.settings.approvalEmail
    expect(client).toBeDefined()
    if (client === undefined) return
    const save = vi.spyOn(client, 'save')
    const test = vi.spyOn(client, 'test')
    renderWorkspace(deps)

    const dialog = openSettings()
    const input = await within(dialog).findByLabelText('Approval email address')
    await waitFor(() => expect(input).toBeEnabled())
    expect(input).toHaveValue('preview@local')
    expect(
      within(dialog).getByText(/This computer must be online for a decision to be carried out/),
    ).toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'owner@example.test' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save address' }))

    await waitFor(() => expect(save).toHaveBeenCalledWith('owner@example.test'))
    expect(
      await within(dialog).findByText('Saved. Approval requests will be emailed here.'),
    ).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Send test email' }))
    await waitFor(() => expect(test).toHaveBeenCalledTimes(1))
    expect(
      await within(dialog).findByText('Test sent to owner@example.test. It has no approval link.'),
    ).toBeInTheDocument()
  })

  it('hides approval email when the build has no relay client', async () => {
    const base = (await makeDeps()).settings
    // A build without the feature flag has the three methods absent.
    const deps = await makeDeps({
      settings: {
        read: () => base.read(),
        save: (patch) => base.save(patch),
        test: (values) => base.test(values),
      },
    })
    renderWorkspace(deps)

    const dialog = openSettings()
    await loaded(dialog)
    expect(within(dialog).queryByRole('heading', { name: 'Approval email' })).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Approval email address')).not.toBeInTheDocument()
  })

  it('confirms sign out and keeps local history', async () => {    const deps = await makeDeps()
    const { onSignOut } = renderWorkspace(deps)

    const dialog = openSettings()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }))
    expect(within(dialog).getByText('Signing out keeps local task history on this computer.')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }))
    expect(onSignOut).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument()
  })
})
