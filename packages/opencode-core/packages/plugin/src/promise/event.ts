import type { H1BOTEvent } from "@h1bot/client"
import type { SelectedEvent, SubscribeOptions } from "@h1bot/client/promise/api"

type EventType = Exclude<H1BOTEvent["type"], "server.connected">

export interface EventDomain {
  readonly subscribe: <Type extends EventType = EventType>(
    options?: SubscribeOptions<Type>,
  ) => AsyncIterable<SelectedEvent<H1BOTEvent, Type>>
}
