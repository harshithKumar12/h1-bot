import { expect, test } from "bun:test"
import { EnvironmentDriver } from "@h1bot/core/environment/driver"
import { EnvironmentFiles } from "@h1bot/core/environment/files"
import { Location as CoreLocation } from "@h1bot/core/location"
import { WorkspaceDriver } from "@h1bot/core/workspace/driver"
import { SessionInbox as CoreSessionInbox } from "@h1bot/core/session/inbox"
import { SessionMessage as CoreSessionMessage } from "@h1bot/core/session/message"
import { Agent } from "@h1bot/schema/agent"
import { Config } from "@h1bot/schema/config"
import { Event } from "@h1bot/schema/event"
import { Location } from "@h1bot/schema/location"
import { Model } from "@h1bot/schema/model"
import { Project } from "@h1bot/schema/project"
import { Provider } from "@h1bot/schema/provider"
import { WebSearch } from "@h1bot/schema/websearch"
import { Session } from "@h1bot/schema/session"
import { SessionInbox } from "@h1bot/schema/session-inbox"
import { SessionMessage } from "@h1bot/schema/session-message"
import { Workspace } from "@h1bot/schema/workspace"
import { Worktree } from "@h1bot/schema/worktree"
import { Api } from "@h1bot/server/api"
import { ClientApi, clientNamespace, groupNames, promiseOmitEndpoints } from "@h1bot/protocol/client"
import { compile, emitPromise } from "@h1bot/httpapi-codegen"

const SDK = await import("../src/index")
const SDKEffect = await import("../src/effect")
const CoreAgent = await import("@h1bot/core/agent")
const CoreModel = await import("@h1bot/core/model")
const CoreProject = await import("@h1bot/core/project")
const CoreSession = await import("@h1bot/core/session")
const CoreWorktree = await import("@h1bot/core/worktree")

test("re-exports canonical contracts directly from Schema", () => {
  expect(SDK.Agent).toBe(Agent)
  expect(SDK.Config).toBe(Config)
  expect(SDK.Event).toBe(Event)
  expect(SDK.Model).toBe(Model)
  expect(SDK.WebSearch).toBe(WebSearch)
  expect(SDK.Session).toBe(Session)
  expect(SDK.Worktree).toBe(Worktree)
  expect(SDK.Workspace).toBe(Workspace)
  expect(Object.keys(SDK).sort()).toEqual([
    "AbsolutePath",
    "Agent",
    "ClientError",
    "Command",
    "Config",
    "Credential",
    "Event",
    "FileSystem",
    "Integration",
    "Location",
    "Model",
    "H1BOT",
    "Permission",
    "PermissionSaved",
    "Project",
    "Prompt",
    "PromptInput",
    "Provider",
    "Pty",
    "Question",
    "Reference",
    "RelativePath",
    "Session",
    "SessionInbox",
    "SessionMessage",
    "Skill",
    "Tool",
    "WebSearch",
    "Workspace",
    "Worktree",
  ])
})

test("Core and Server reuse the authoritative Schema and Protocol values", () => {
  expect(CoreAgent.ID).toBe(Agent.ID)
  expect(CoreLocation.Ref).toBe(Location.Ref)
  expect(CoreModel.Ref).toBe(Model.Ref)
  expect(CoreSession.Info).toBe(Session.Info)
  expect(CoreProject.Current).toBe(Project.Current)
  expect(CoreWorktree.DirectoryUnavailableError).toBeDefined()
  expect(CoreWorktree.List).toBe(Worktree.List)
  expect(CoreWorktree.Info).toBe(Worktree.Info)
  expect(CoreSessionInbox.Item).toBe(SessionInbox.Item)
  expect(CoreSessionInbox.User).toBe(SessionInbox.User)
  expect(CoreSessionInbox.Synthetic).toBe(SessionInbox.Synthetic)
  expect(CoreSessionMessage.Info).toBe(SessionMessage.Info)
  expect(CoreSessionMessage.AssistantText).toBe(SessionMessage.AssistantText)
  expect(Api.groups["server.session"].identifier).toBe("server.session")
  expect(Api.groups["server.project"].identifier).toBe("server.project")
  expect(Object.keys(ClientApi.groups)).toEqual(Object.keys(Api.groups))
  expect(Session.ID.create()).toStartWith("ses_")
  expect(String(Project.ID.global)).toBe("global")
  expect(String(Provider.ID.anthropic)).toBe("anthropic")
  expect(Workspace.ID.create()).toStartWith("wrk_")
})

test("client and Server contracts generate identically", () => {
  const server = compile(Api, { groupNames, omitEndpoints: promiseOmitEndpoints, namespace: clientNamespace })
  const client = compile(ClientApi, { groupNames, omitEndpoints: promiseOmitEndpoints, namespace: clientNamespace })

  expect(emitPromise(client)).toEqual(emitPromise(server))
})

test("re-exports workspace and environment driver contracts from @h1bot/sdk/effect", () => {
  expect(SDKEffect.WorkspaceDriver).toBe(WorkspaceDriver)
  expect(SDKEffect.EnvironmentDriver).toBe(EnvironmentDriver)
  expect(SDKEffect.EnvironmentFiles).toBe(EnvironmentFiles)
})
