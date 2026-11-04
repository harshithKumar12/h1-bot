import { Agent } from "@h1bot/core/agent"
import { Artifact } from "@h1bot/core/artifact"
import { AISDK } from "@h1bot/core/aisdk"
import { Command } from "@h1bot/core/command"
import { Config } from "@h1bot/core/config"
import { Credential } from "@h1bot/core/credential"
import { Database } from "@h1bot/core/database/database"
import { Environment } from "@h1bot/core/environment/index"
import { FileAccess } from "@h1bot/core/file-access"
import { LayerNodePlatform } from "@h1bot/util/effect/app-node-platform"
import { AppProcess } from "@h1bot/util/process"
import { LayerNode } from "@h1bot/util/effect/layer-node"
import { Bus } from "@h1bot/core/bus"
import { FileSystem } from "@h1bot/core/filesystem"
import { FSUtil } from "@h1bot/util/fs-util"
import { Global } from "@h1bot/util/global"
import { Form } from "@h1bot/core/form"
import { Generate } from "@h1bot/core/generate"
import { InstructionDiscovery } from "@h1bot/core/instruction-discovery"
import { Integration } from "@h1bot/core/integration"
import { Job } from "@h1bot/core/job"
import { KV } from "@h1bot/core/kv"
import { Location } from "@h1bot/core/location"
import { Mcp } from "@h1bot/core/mcp/index"
import { Model } from "@h1bot/core/model"
import { Npm } from "@h1bot/util/npm"
import { Plugin } from "@h1bot/core/plugin"
import { PluginHooks } from "@h1bot/core/plugin/hooks"
import { Provider } from "@h1bot/core/provider"
import { Session } from "@h1bot/core/session"
import { SharedCache } from "@h1bot/core/shared-cache"
import { InstructionEntry } from "@h1bot/core/session/instruction-entry"
import { PersistentPty } from "@h1bot/core/persistent-pty"
import { LocationServiceMap } from "@h1bot/core/location-service-map"
import { AppNodeBuilder } from "@h1bot/core/effect/app-node-builder"
import { Permission } from "@h1bot/core/permission"
import { Reference } from "@h1bot/core/reference"
import { Rpc } from "@h1bot/core/rpc"
import { Skill } from "@h1bot/core/skill"
import { SkillDiscovery } from "@h1bot/core/skill/discovery"
import { Watcher } from "@h1bot/core/filesystem/watcher"
import { Tool } from "@h1bot/core/tool"
import { Vcs } from "@h1bot/core/vcs"
import { WebSearch } from "@h1bot/core/websearch"
import { Worktree } from "@h1bot/core/worktree"
import { WorktreeStrategies } from "@h1bot/core/worktree/strategies"
import { Effect, Layer } from "effect"
import { tempLocationLayer } from "../fixture/location"
import { emptyMcpLayer } from "../fixture/mcp"
import { offlineModels } from "../fixture/models"

const npmLayer = Layer.succeed(
  Npm.Service,
  Npm.Service.of({
    add: (name) => Effect.succeed({ directory: "", name }),
    resolve: (name) => Effect.succeed({ directory: "", name }),
    check: () => Effect.succeed(false),
    update: (name) => Effect.succeed({ directory: "", name }),
    which: () => Effect.undefined,
  }),
)

const generateLayer = Layer.succeed(
  Generate.Service,
  Generate.Service.of({
    text: () => Effect.succeed(""),
    image: () => Effect.die("unused"),
    decisions: () => Effect.die("unused"),
  }),
)

const configLayer = Config.testLayer()

const permissionLayer = Layer.succeed(
  Permission.Service,
  Permission.Service.of({
    close: Effect.void,
    ask: (input) => Effect.succeed({ id: input.id ?? Permission.ID.create(), effect: "ask" }),
    assert: () => Effect.void,
    assertNotDenied: () => Effect.void,
    allows: () => Effect.succeed(false),
    reply: () => Effect.void,
    get: () => Effect.succeed(undefined),
    forSession: () => Effect.succeed([]),
    list: () => Effect.succeed([]),
  }),
)

export const makePluginTestLayer = (permission = permissionLayer, generate = generateLayer) =>
  AppNodeBuilder.build(
    LayerNode.group([
      AppProcess.node,
      FileSystem.node,
      FSUtil.node,
      Location.node,
      Npm.node,
      Credential.node,
      Config.node,
      Database.node,
      Environment.node,
      FileAccess.node,
      Global.node,
      Bus.node,
      Form.node,
      Generate.node,
      LayerNodePlatform.httpClient,
      Plugin.node,
      Agent.node,
      Artifact.node,
      AISDK.node,
      Provider.node,
      Model.node,
      Command.node,
      InstructionDiscovery.node,
      Integration.node,
      Job.node,
      KV.node,
      Mcp.node,
      Session.node,
      SharedCache.node,
      InstructionEntry.node,
      PersistentPty.node,
      LocationServiceMap.node,
      Permission.node,
      PluginHooks.node,
      Reference.node,
      Rpc.node,
      Skill.node,
      SkillDiscovery.node,
      Tool.node,
      Vcs.node,
      Watcher.node,
      WebSearch.node,
      Worktree.node,
      WorktreeStrategies.node,
    ]),
    [
      Location.node.replace(tempLocationLayer),
      Npm.node.replace(npmLayer),
      Config.node.replace(configLayer),
      Mcp.node.replace(emptyMcpLayer),
      Generate.node.replace(generate),
      Permission.node.replace(permission),
      offlineModels,
    ],
  ).pipe(Layer.provideMerge(configLayer))

export const PluginTestLayer = makePluginTestLayer()
