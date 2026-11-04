import { Effect } from "effect"
import { define } from "@h1bot/plugin/effect/plugin"

export const CerebrasPlugin = define({
  id: "h1bot.provider.cerebras",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.provider.transform((evt) => {
      for (const item of evt.list()) {
        if (item.provider.package !== "@h1bot/ai/providers/cerebras") continue
        evt.update(item.provider.id, (provider) => {
          provider.headers = { ...provider.headers, "X-Cerebras-3rd-Party-Integration": "h1bot" }
        })
      }
    })
  }),
})
