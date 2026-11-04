import { createReactiveTimelineProjection } from "@h1bot/session-ui/timeline/projection"

export { reuseTimelineRows } from "@h1bot/session-ui/timeline/projection"

export function createTimelineProjection(input: Parameters<typeof createReactiveTimelineProjection>[0]) {
  return createReactiveTimelineProjection(input)
}
