import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SECRET_KEYS } from '@h1bot/contracts'
import { makeDeps, renderWorkspace } from './helpers'

const KEY_NAME = SECRET_KEYS.modelApiKey('deepseek')

describe('settings (D12)', () => {
  it('writes the model key through SecretsPort and never echoes it', async () => {
    const deps = await makeDeps()
    await deps.secrets.delete(KEY_NAME)
    const set = vi.spyOn(deps.secrets, 'set')
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const dialog = screen.getByRole('dialog', { name: 'Settings' })

    expect(within(dialog).getByText('No key is saved yet. Add one to run tasks.')).toBeInTheDocument()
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
      await within(dialog).findByText(
        'A key is saved for this provider. It is not shown, and this app cannot read it back.',
      ),
    ).toBeInTheDocument()
    expect(await within(dialog).findByRole('button', { name: 'Replace key' })).toBeInTheDocument()
  })

  it('shows account, plan and bot allowance', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const dialog = screen.getByRole('dialog', { name: 'Settings' })

    expect(within(dialog).getByText('ada@studio.dev')).toBeInTheDocument()
    expect(within(dialog).getByText(/Monthly · renews/)).toBeInTheDocument()
    expect(within(dialog).getByText('4 of 10 bots used')).toBeInTheDocument()
    expect(within(dialog).getByText('This computer and 1 other')).toBeInTheDocument()
  })

  it('changes the default permission level for new bots', async () => {
    const deps = await makeDeps()
    renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    const select = within(dialog).getByRole('combobox', { name: 'Default permission level' })
    expect(select).toHaveValue('workspace_write')

    fireEvent.change(select, { target: { value: 'read_only' } })

    expect(select).toHaveValue('read_only')
    expect(within(dialog).getByText('The bot can read files but cannot change them.')).toBeInTheDocument()
  })

  it('confirms sign out and keeps local history', async () => {
    const deps = await makeDeps()
    const { onSignOut } = renderWorkspace(deps)

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const dialog = screen.getByRole('dialog', { name: 'Settings' })

    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }))
    expect(within(dialog).getByText('Signing out keeps local task history on this computer.')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out' }))
    expect(onSignOut).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument()
  })
})
