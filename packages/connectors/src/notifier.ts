import type { NudgeNotification, NudgeNotifier } from './types.js'

/** Used when the host has no notifier: the inbox is still written. */
export const NOOP_NUDGE_NOTIFIER: NudgeNotifier = Object.freeze({
  async deliver(_notification: NudgeNotification): Promise<void> {},
})

/** Test/demo notifier that keeps what it was asked to deliver. */
export class RecordingNudgeNotifier implements NudgeNotifier {
  readonly delivered: NudgeNotification[] = []

  async deliver(notification: NudgeNotification): Promise<void> {
    this.delivered.push(notification)
  }
}

/** A notifier that always fails, for the retry/held path. */
export class FailingNudgeNotifier implements NudgeNotifier {
  readonly attempts: NudgeNotification[] = []

  async deliver(notification: NudgeNotification): Promise<void> {
    this.attempts.push(notification)
    throw new Error('notifier_unavailable')
  }
}
