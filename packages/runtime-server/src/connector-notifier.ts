import type { NotificationKind, NotificationMessage, NotificationPort } from '@h1bot/contracts'
import type { NudgeNotification, NudgeNotifier } from '../../connectors/src/index.js'

/**
 * A nudge is raised before any task exists, but `NotificationMessage` still
 * requires a `taskId`/`botId` and a closed kind list (see
 * `docs/CONTRACT-REQUESTS.md`, "Task-less nudge notifications"). Until that
 * contract round lands this adapter sends a `connector.nudge` kind with
 * namespaced placeholder ids: they only route the delivery ledger and are never
 * used to look up a task or a bot.
 */
export const NUDGE_NOTIFICATION_KIND = 'connector.nudge' as unknown as NotificationKind
export const NUDGE_NOTIFICATION_TASK_ID = 'connector-nudges'
export const NUDGE_NOTIFICATION_BOT_ID = 'system'

/**
 * The `NudgeNotifier` port over the existing `NotificationPort` (HX3): one
 * message per nudge, deduped by the nudge id, fanned out to whatever channels
 * the notifier has configured. Nothing reaches a channel => the nudge stays
 * held in the inbox and the loop retries on a later tick.
 */
export class NotificationPortNudgeNotifier implements NudgeNotifier {
  constructor(
    private readonly notifications: NotificationPort,
    private readonly now: () => number = Date.now,
  ) {}

  async deliver(notification: NudgeNotification): Promise<void> {
    const message: NotificationMessage = {
      id: notification.id,
      kind: NUDGE_NOTIFICATION_KIND,
      taskId: NUDGE_NOTIFICATION_TASK_ID,
      botId: NUDGE_NOTIFICATION_BOT_ID,
      title: notification.title,
      body: notification.body,
      actions: [],
      createdAt: this.now(),
      dedupeKey: notification.id,
    }
    const deliveries = await this.notifications.send(message)
    // No channel configured also lands here (an empty list passes `every`), so
    // the nudge stays held and a later tick can retry once a channel exists.
    if (deliveries.every((item) => !item.ok)) {
      throw new Error('notifier_unavailable')
    }
  }
}
