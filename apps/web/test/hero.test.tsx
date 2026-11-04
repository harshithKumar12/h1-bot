import { afterEach, describe, expect, test } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Hero } from '../src/components/Hero'

afterEach(cleanup)

describe('hero (W1)', () => {
  test('renders one h1 with the spec headline', () => {
    render(<Hero />)
    const headings = screen.getAllByRole('heading', { level: 1 })
    expect(headings).toHaveLength(1)
    const text = headings[0]?.textContent ?? ''
    expect(text).toContain('AI agents that')
    expect(text).toContain('keep working.')
  })

  test('offers the trial call to action and the section link', () => {
    render(<Hero />)
    const trial = screen.getByRole('link', { name: /start free trial/i })
    expect(trial.getAttribute('href')).toBe('#/signup')
    expect(screen.getByRole('link', { name: /see how it works/i }).getAttribute('href')).toBe(
      '#/how-it-works',
    )
  })

  test('the live tasks panel is labelled as an illustration', () => {
    render(<Hero />)
    expect(screen.getByText(/nothing runs on this page/i)).toBeTruthy()
    expect(screen.getByText('Example')).toBeTruthy()
  })

  test('approving the example card is local state only', () => {
    render(<Hero />)
    const approve = screen.getByRole('button', { name: 'Approve' })
    fireEvent.click(approve)
    expect(screen.getByRole('status').textContent).toContain('Approved')
    // The webside never executes anything: no task API exists on the client.
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  })

  test('the menu button opens the sheet and Escape closes it', () => {
    render(<Hero />)
    const openButton = screen.getByRole('button', { name: 'Open menu' })
    fireEvent.click(openButton)
    const dialog = screen.getByRole('dialog', { name: 'Menu' })
    expect(dialog).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
