import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@h1bot/core/database/database"
import { AppNodeBuilder } from "@h1bot/core/effect/app-node-builder"
import { LayerNode } from "@h1bot/util/effect/layer-node"
import { Bus } from "@h1bot/core/bus"
import { Location } from "@h1bot/core/location"
import { Project } from "@h1bot/core/project"
import { AbsolutePath } from "@h1bot/core/schema"
import { Session } from "@h1bot/core/session"
import { SessionProjector } from "@h1bot/core/session/projector"
import { SessionExecution } from "@h1bot/core/session/execution"
import { SessionStore } from "@h1bot/core/session/store"
import { testEffect } from "./lib/effect"
import { globalProjectNode } from "./lib/project"

const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })
const awaited: Session.ID[] = []
const execution = Layer.mock(SessionExecution.Service, {
  awaitIdle: (sessionID) => Effect.sync(() => awaited.push(sessionID)),
})
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, SessionProjector.node, SessionStore.node, Session.node]),
    [Project.node.replace(globalProjectNode), SessionExecution.node.replace(execution)],
  ),
)

describe("Session.wait", () => {
  it.effect("delegates to SessionExecution.awaitIdle", () =>
    Effect.gen(function* () {
      awaited.length = 0
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ location })

      yield* sessions.wait(session.id)

      expect(awaited).toEqual([session.id])
    }),
  )
})
