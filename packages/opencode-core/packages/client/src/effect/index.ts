// TODO: Keep additional network capabilities inside Schema and Protocol as the client grows; /effect must never import
// Core or Server. Preserve these datatype exports so internal model reorganizations do not require caller migrations.
import type { Effect } from "effect"
import type { H1BOT } from "./client.js"

export * from "./generated/index"
export { H1BOT } from "./client.js"
export type {
  AgentApi,
  AppApi,
  CommandApi,
  ConfigApi,
  EventApi,
  IntegrationApi,
  ModelApi,
  PluginApi,
  ProviderApi,
  ReferenceApi,
  RpcApi,
  RpcClient,
  WebSearchApi,
  SessionApi,
  SkillApi,
} from "./api.js"
export { Agent } from "@h1bot/schema/agent"
export { Command } from "@h1bot/schema/command"
export { Config } from "@h1bot/schema/config"
export { Credential } from "@h1bot/schema/credential"
export { Event } from "@h1bot/schema/event"
export { EventLog } from "@h1bot/schema/event-log"
export { FileSystem } from "@h1bot/schema/filesystem"
export { Form } from "@h1bot/schema/form"
export { Integration } from "@h1bot/schema/integration"
export { Location } from "@h1bot/schema/location"
export { Model } from "@h1bot/schema/model"
export { Permission } from "@h1bot/schema/permission"
export { PermissionSaved } from "@h1bot/schema/permission-saved"
export { Project } from "@h1bot/schema/project"
export { Worktree } from "@h1bot/schema/worktree"
export { Vcs } from "@h1bot/schema/vcs"
export { Provider } from "@h1bot/schema/provider"
export { Pty } from "@h1bot/schema/pty"
export { Question } from "@h1bot/schema/question"
export { Reference } from "@h1bot/schema/reference"
export { WebSearch } from "@h1bot/schema/websearch"
export { AbsolutePath, RelativePath } from "@h1bot/schema/schema"
export { Session } from "@h1bot/schema/session"
export { SessionInbox } from "@h1bot/schema/session-inbox"
export { SessionMessage } from "@h1bot/schema/session-message"
export { Skill } from "@h1bot/schema/skill"
export { Prompt } from "@h1bot/schema/prompt"
export { PromptInput } from "@h1bot/schema/prompt-input"
export type { H1BOTEvent } from "@h1bot/protocol/groups/event"
export type H1BOTClient = Effect.Success<ReturnType<typeof H1BOT.make>>
