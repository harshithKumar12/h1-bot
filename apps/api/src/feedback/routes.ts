import { json, readJsonBody } from '../http/respond.js'
import type { Router } from '../http/router.js'
import { FeedbackService, type FeedbackServiceDeps } from './service.js'

export interface FeedbackRouteDeps extends FeedbackServiceDeps {
  /** Feature flag. When false, none of these routes exist. */
  readonly enabled: boolean
  readonly clientIp: (request: Request) => string | null
}

function csvResponse(rows: string, filename: string): Response {
  return new Response(rows, {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

/**
 * Mounts the public feedback/waitlist endpoints and the admin CSV export.
 * Registered only when `H1BOT_FEEDBACK_ENABLED` is true, so a deployment that
 * has not opted in returns 404 and nothing changes for existing clients.
 */
export function mountFeedbackRoutes(router: Router, deps: FeedbackRouteDeps): void {
  if (!deps.enabled) return

  const service = new FeedbackService(deps)

  router
    .add('POST', '/feedback', async ({ request }) => {
      const body = await readJsonBody(request)
      return json(201, await service.submitFeedback(body, deps.clientIp(request)))
    })
    .add('POST', '/waitlist', async ({ request }) => {
      const body = await readJsonBody(request)
      const result = await service.joinWaitlist(body, deps.clientIp(request))
      return json(result.status === 'joined' ? 201 : 200, result)
    })
    .add('POST', '/waitlist/remove', async ({ request }) => {
      const body = await readJsonBody(request)
      return json(200, await service.removeFromWaitlist(body, deps.clientIp(request)))
    })
    .add('GET', '/admin/feedback.csv', async ({ request }) => {
      const rows = await service.feedbackCsv(request.headers.get('authorization'), deps.clientIp(request))
      return csvResponse(rows, 'feedback.csv')
    })
    .add('GET', '/admin/waitlist.csv', async ({ request }) => {
      const rows = await service.waitlistCsv(request.headers.get('authorization'), deps.clientIp(request))
      return csvResponse(rows, 'waitlist.csv')
    })
}
