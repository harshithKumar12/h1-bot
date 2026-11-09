import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SECRET_KEYS } from '@h1bot/contracts'
import { makeDeps, renderWorkspace } from './helpers'

const KEY_NAME = SECRET_KEYS.modelApiKey('openai-compatible')

function openSettings(): HTMLElement {
  fireEvent.keyDown(window, { key: ',', ctrlKey: true })
  return screen.getByRole('dialog', { name: 'Settings' })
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

  it('saves an OpenAI-compatible endpoint without naming a vendor or a model', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const dialog = openSettings()

    expect(within(dialog).getByRole('heading', { name: 'OpenAI-compatible endpoint' })).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Model name')).toHaveAttribute(
      'placeholder',
      'The model this endpoint serves',
    )

    fireEvent.change(within(dialog).getByLabelText('Base URL'), {
      target: { value: 'https://your-endpoint.example/v1' },
    })
    fireEvent.change(within(dialog).getByLabelText('Model name'), {
      target: { value: 'example-model' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save endpoint' }))

    expect(await screen.findByText('Endpoint saved')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Base URL')).toHaveValue('https://your-endpoint.example/v1')
    expect(within(dialog).getByLabelText('Model name')).toHaveValue('example-model')
  })

  it('validates the endpoint before claiming a connection works', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    const dialog = openSettings()
    fireEvent.change(within(dialog).getByLabelText('Base URL'), { target: { value: '' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Test connection' }))

    expect(within(dialog).getByText('Add the endpoint base URL first.')).toBeInTheDocument()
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

  it('confirms sign out and keeps local history', async () => {
    const deps = await makeDeps()
    const { onSignOut } = renderWorkspace(deps)

    const dialog = openSettings()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }))
    expect(within(dialog).getByText('Signing out keeps local task history on this computer.')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }))
    expect(onSignOut).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument()
  })
})
