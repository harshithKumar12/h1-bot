/**
 * @h1bot/notifier — notification channels behind `NotificationPort` (HX3).
 * Owner: HX-C.
 */
export const PACKAGE = '@h1bot/notifier'
export const OWNER = 'HX-C'
export const ITEMS = 'HX3, HX4 (delivery)'

export type { NotificationChannelAdapter, ChannelOptions } from './channels.js'
export {
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  DesktopChannel,
  EmailChannel,
  InboxChannel,
  WEBHOOK_SIGNATURE_HEADER,
  WebhookChannel,
  renderEmailText,
  signWebhookBody,
} from './channels.js'
export type {
  DesktopChannelOptions,
  EmailChannelOptions,
  EmailMessage,
  EmailTransport,
  FetchLike,
  FetchLikeResponse,
  InboxChannelOptions,
  WebhookChannelOptions,
} from './channels.js'

export type { DeliveryRecord, DeliveryStore, NotificationServiceOptions } from './service.js'
export { InMemoryDeliveryStore, NotificationService } from './service.js'

export type { ApprovalNotificationContext, ApprovalNotificationKind } from './approval-notifier.js'
export { buildApprovalNotification, safeKeyArgs } from './approval-notifier.js'

export type { DueNotification, NotificationSchedulerOptions, ReminderPolicy } from './reminders.js'
export { NotificationScheduler, dueNotifications, intentKey } from './reminders.js'

export type {
  DecisionAction,
  DecisionPayload,
  DecisionVerification,
  SignedDecision,
} from './decision-endpoint.js'
export {
  DECISION_ACTIONS,
  buildDecisionUrl,
  decisionOutcome,
  decisionPayloadString,
  isDecisionAction,
  signDecision,
  verifyDecisionRequest,
} from './decision-endpoint.js'

export type { InboxEntry, InboxOutcome, InboxServiceOptions, InboxStore } from './inbox.js'
export { InMemoryInboxStore, InboxService, isActionable, putInboxMessage } from './inbox.js'

export { failureLabel, hmacSha256Hex, newId, safeEqualHex, singleLine } from './util.js'
