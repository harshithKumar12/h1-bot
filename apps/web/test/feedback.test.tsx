import { afterEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ApiError, createHttpApi, createMockApi } from '../src/api/client'
import { App } from '../src/App'
import { FeedbackPage } from '../src/pages/FeedbackPage'
import { WaitlistPage } from '../src/pages/WaitlistPage'
import { FEEDBACK_ENABLED } from '../src/config/feedback'
import { NAV_ITEMS, FOOTER_LINKS } from '../src/content/navigation'
import { parseRoute } from '../src/router'

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
  })
}

afterEach(() => {
  cleanup()
  window.location.hash = ''
})

describe('S11 feature flag', () => {
  test('is off unless VITE_FEEDBACK says otherwise', () => {
    expect(FEEDBACK_ENABLED).toBe(false)
  })

  test('adds no Feedback link to the nav or the footer while off', () => {
    expect(NAV_ITEMS.map((item) => item.key)).toEqual(['home', 'product', 'how-it-works', 'pricing'])
    expect(FOOTER_LINKS.some((link) => link.label === 'Feedback')).toBe(false)
  })

  test('the routes exist but the pages answer as not found while off', () => {
    expect(parseRoute('#/feedback').name).toBe('feedback')
    expect(parseRoute('#/waitlist').name).toBe('waitlist')

    for (const hash of ['#/feedback', '#/waitlist']) {
      window.location.hash = hash
      render(<App />)
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('That page is not here.')
      cleanup()
      window.location.hash = ''
    }
  })
})

describe('mock control plane: feedback and waitlist', () => {
  test('feedback validates the category, the message and the email', async () => {
    const api = createMockApi()
    await expect(
      api.submitFeedback({ category: 'complaint' as never, message: 'hi' }),
    ).rejects.toThrow('Choose what kind of feedback this is.')
    await expect(api.submitFeedback({ category: 'bug', message: '   ' })).rejects.toThrow(
      'Write a message.',
    )
    await expect(
      api.submitFeedback({ category: 'bug', message: 'x'.repeat(4001) }),
    ).rejects.toThrow('under 4000 characters')
    await expect(
      api.submitFeedback({ category: 'bug', message: 'hi', email: 'nope' }),
    ).rejects.toThrow('Enter a valid email address.')
    expect(await api.submitFeedback({ category: 'bug', message: 'hi' })).toEqual({
      status: 'received',
    })
  })

  test('a filled honeypot succeeds without joining', async () => {
    const api = createMockApi()
    expect(
      await api.joinWaitlist({ email: 'bot@example.com', website: 'spam.example' }),
    ).toEqual({ status: 'joined' })
    // Nothing was stored, so the same address (without the honeypot) is new.
    expect(await api.joinWaitlist({ email: 'bot@example.com' })).toEqual({ status: 'joined' })
  })

  test('one address joins once, and removal frees it again', async () => {
    const api = createMockApi()
    expect(await api.joinWaitlist({ email: 'A@Example.com' })).toEqual({ status: 'joined' })
    expect(await api.joinWaitlist({ email: '  a@example.com ' })).toEqual({
      status: 'already_joined',
    })

    expect(await api.removeFromWaitlist({ email: 'a@example.com' })).toEqual({ status: 'ok' })
    expect(await api.joinWaitlist({ email: 'a@example.com' })).toEqual({ status: 'joined' })
  })

  test('removal answers the same for an unknown address', async () => {
    const api = createMockApi()
    expect(await api.removeFromWaitlist({ email: 'nobody@example.com' })).toEqual({
      status: 'ok',
    })
  })

  test('the waitlist validates the email and caps the note', async () => {
    const api = createMockApi()
    await expect(api.joinWaitlist({ email: 'nope' })).rejects.toThrow(
      'Enter a valid email address.',
    )
    await expect(
      api.joinWaitlist({ email: 'a@example.com', note: 'x'.repeat(1001) }),
    ).rejects.toThrow('under 1000 characters')
  })
})

describe('http client: public forms', () => {
  test('posts the feedback body to /feedback without a bearer token', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = []
    const api = createHttpApi({
      baseUrl: 'https://api.example.com/',
      getToken: () => 'should-not-be-sent',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init })
        return new Response(JSON.stringify({ status: 'received' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        })
      }) as typeof fetch,
    })

    const result = await api.submitFeedback({ category: 'idea', message: 'Dark mode' })
    expect(result).toEqual({ status: 'received' })

    expect(calls[0]?.url).toBe('https://api.example.com/feedback')
    expect(calls[0]?.init?.method).toBe('POST')
    const headers = (calls[0]?.init?.headers ?? {}) as Record<string, string>
    expect(headers.Authorization).toBeUndefined()
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      category: 'idea',
      message: 'Dark mode',
    })
  })

  test('a rate-limit response becomes an ApiError the form can show', async () => {
    const api = createHttpApi({
      baseUrl: 'https://api.example.com',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ code: 'rate_limited', message: 'Too many attempts. Try again shortly.' }),
          { status: 429, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch,
    })

    const failure = await api.joinWaitlist({ email: 'a@example.com' }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ApiError)
    expect((failure as ApiError).code).toBe('rate_limited')
    expect((failure as ApiError).status).toBe(429)
  })

  test('removal posts to /waitlist/remove', async () => {
    let requested = ''
    const api = createHttpApi({
      baseUrl: 'https://api.example.com',
      fetchImpl: (async (url: string | URL | Request) => {
        requested = String(url)
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 })
      }) as typeof fetch,
    })
    expect(await api.removeFromWaitlist({ email: 'a@example.com' })).toEqual({ status: 'ok' })
    expect(requested).toBe('https://api.example.com/waitlist/remove')
  })
})

describe('feedback page (W9)', () => {
  test('renders the form with the honeypot present but off-screen', () => {
    render(<FeedbackPage />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Feedback.')
    expect(screen.getByLabelText('What is this about?')).toBeTruthy()
    expect(screen.getByLabelText('Message')).toBeTruthy()
    expect(screen.getByLabelText('Email (optional)')).toBeTruthy()
    expect(document.querySelector('#feedback-website')).toBeTruthy()
  })

  test('validates an empty message before calling the API', () => {
    render(<FeedbackPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }))
    expect(screen.getByText('Write a message.')).toBeTruthy()
  })

  test('sends a valid message and confirms it', async () => {
    render(<FeedbackPage />)
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'The installer link was hard to find.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }))
    await settle()

    expect(screen.getByRole('status').textContent).toContain('your feedback is with us')
  })
})

describe('waitlist page (W9)', () => {
  test('joins the list and says so without promising a date', async () => {
    render(<WaitlistPage />)
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'waitlist-page@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Join the waitlist' }))
    await settle()

    expect(screen.getByRole('status').textContent).toContain('You are on the list')
    // No promised date: the copy cannot know when the build ships.
    expect(screen.getByRole('status').textContent).not.toMatch(/\d{4}/)
  })

  test('rejects an invalid address', async () => {
    render(<WaitlistPage />)
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: 'Join the waitlist' }))
    await settle()
    expect(screen.getByText('Enter a valid email address.')).toBeTruthy()
  })

  test('removing an address never reveals whether it was on the list', async () => {
    render(<WaitlistPage />)
    fireEvent.change(screen.getByLabelText('Email to remove'), {
      target: { value: 'never-joined@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Remove my email' }))
    await settle()

    expect(screen.getByRole('status').textContent).toBe(
      'If that address was on the list, it has been removed.',
    )
  })

  test('the removal form validates the address first', async () => {
    render(<WaitlistPage />)
    fireEvent.change(screen.getByLabelText('Email to remove'), { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: 'Remove my email' }))
    await settle()
    expect(screen.getByText('Enter a valid email address.')).toBeTruthy()
  })
})
