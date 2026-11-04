import type { FileSystem } from "@h1bot/core/filesystem"
import { Bus } from "@h1bot/core/bus"
import { Image } from "@h1bot/core/image"
import { LocationServiceMap } from "@h1bot/core/location-service-map"
import type { LocationServices } from "@h1bot/core/location-services"
import { Plugin } from "@h1bot/core/plugin"
import { PluginHooks } from "@h1bot/core/plugin/hooks"
import { Skill } from "@h1bot/core/skill"
import type { Location } from "@h1bot/schema/location"
import { makeGlobalNode } from "@h1bot/util/effect/app-node"
import { LayerNode } from "@h1bot/util/effect/layer-node"
import { Effect, Layer, LayerMap } from "effect"

// Plain-prompt unit fixtures use virtual directories.
export const promptLocationNode = makeGlobalNode({
  service: LocationServiceMap.Service,
  layer: Layer.effect(
    LocationServiceMap.Service,
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      return yield* LayerMap.make(
        (_ref: Location.Ref) =>
          LayerNode.compile(LayerNode.group([PluginHooks.node, Image.node, Skill.node, Plugin.node]), {
            replacements: [
              Bus.node.replace(Layer.succeed(Bus.Service, bus)),
              Plugin.node.replace(Layer.mock(Plugin.Service, { awaitActivation: Effect.void })),
            ],
          }) as unknown as Layer.Layer<LocationServices, FileSystem.DirectoryNotFoundError>,
      )
    }),
  ),
  deps: [Bus.node],
})
