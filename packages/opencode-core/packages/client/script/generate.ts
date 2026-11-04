import { NodeFileSystem } from "@effect/platform-node"
import { compile, emitEffectImported, emitEffectShape, emitPromise, write } from "@h1bot/httpapi-codegen"
import {
  ClientApi,
  clientNamespace,
  effectOmitEndpoints,
  groupNames,
  promiseOmitEndpoints,
} from "@h1bot/protocol/client"
import { Agent } from "@h1bot/schema/agent"
import { Artifact } from "@h1bot/schema/artifact"
import { Command } from "@h1bot/schema/command"
import { Config } from "@h1bot/schema/config"
import { Credential } from "@h1bot/schema/credential"
import { Event } from "@h1bot/schema/event"
import { EventLog } from "@h1bot/schema/event-log"
import { FileDiff } from "@h1bot/schema/file-diff"
import { FileSystem } from "@h1bot/schema/filesystem"
import { Form } from "@h1bot/schema/form"
import { Generate } from "@h1bot/schema/generate"
import { Instruction } from "@h1bot/schema/instruction"
import { InstructionEntry } from "@h1bot/schema/instruction-entry"
import { Integration } from "@h1bot/schema/integration"
import { Location } from "@h1bot/schema/location"
import { Mcp } from "@h1bot/schema/mcp"
import { Model } from "@h1bot/schema/model"
import { Money } from "@h1bot/schema/money"
import { Permission } from "@h1bot/schema/permission"
import { PermissionSaved } from "@h1bot/schema/permission-saved"
import { Plugin } from "@h1bot/schema/plugin"
import { Project } from "@h1bot/schema/project"
import { Worktree } from "@h1bot/schema/worktree"
import { AgentAttachment, FileAttachment, Prompt, PromptMention } from "@h1bot/schema/prompt"
import { PromptInput } from "@h1bot/schema/prompt-input"
import { Provider } from "@h1bot/schema/provider"
import { Pty } from "@h1bot/schema/pty"
import { PtyTicket } from "@h1bot/schema/pty-ticket"
import { Question } from "@h1bot/schema/question"
import { Reference } from "@h1bot/schema/reference"
import { AbsolutePath, RelativePath } from "@h1bot/schema/schema"
import { Schedule } from "@h1bot/schema/schedule"
import { Session } from "@h1bot/schema/session"
import { SessionMessage } from "@h1bot/schema/session-message"
import { SessionInbox } from "@h1bot/schema/session-inbox"
import { Shell } from "@h1bot/schema/shell"
import { Skill } from "@h1bot/schema/skill"
import { Snapshot } from "@h1bot/schema/snapshot"
import { UsageLimits } from "@h1bot/schema/usage-limits"
import { Vcs } from "@h1bot/schema/vcs"
import { WebSearch } from "@h1bot/schema/websearch"
import { Workspace } from "@h1bot/schema/workspace"
import { Effect, Schema } from "effect"
import { fileURLToPath } from "url"

const promiseContract = compile(ClientApi, {
  groupNames,
  omitEndpoints: promiseOmitEndpoints,
  namespace: clientNamespace,
  aliases: true,
})
const effectContract = compile(ClientApi, {
  groupNames,
  omitEndpoints: effectOmitEndpoints,
  namespace: clientNamespace,
  aliases: true,
})
const effectTypeReferences = [
  ...namespaceTypes("Agent", "@h1bot/schema/agent", Agent),
  ...namespaceTypes("Artifact", "@h1bot/schema/artifact", Artifact),
  ...namespaceTypes("Command", "@h1bot/schema/command", Command),
  ...namespaceTypes("Config", "@h1bot/schema/config", Config),
  ...namespaceTypes("Credential", "@h1bot/schema/credential", Credential),
  ...namespaceTypes("Event", "@h1bot/schema/event", Event),
  ...namespaceTypes("EventLog", "@h1bot/schema/event-log", EventLog),
  ...namespaceTypes("FileDiff", "@h1bot/schema/file-diff", FileDiff),
  ...namespaceTypes("FileSystem", "@h1bot/schema/filesystem", FileSystem),
  ...namespaceTypes("Form", "@h1bot/schema/form", Form),
  ...namespaceTypes("Generate", "@h1bot/schema/generate", Generate),
  ...namespaceTypes("Instruction", "@h1bot/schema/instruction", Instruction),
  ...namespaceTypes("InstructionEntry", "@h1bot/schema/instruction-entry", InstructionEntry),
  ...namespaceTypes("Integration", "@h1bot/schema/integration", Integration),
  typeReference("Location.PublicRef", "@h1bot/schema/location", Location.PublicRef),
  typeReference("Location.PublicInfo", "@h1bot/schema/location", Location.PublicInfo),
  ...namespaceTypes("Mcp", "@h1bot/schema/mcp", Mcp),
  ...namespaceTypes("Model", "@h1bot/schema/model", Model),
  ...namespaceTypes("Money", "@h1bot/schema/money", Money),
  ...namespaceTypes("Permission", "@h1bot/schema/permission", Permission),
  ...namespaceTypes("PermissionSaved", "@h1bot/schema/permission-saved", PermissionSaved),
  ...namespaceTypes("Plugin", "@h1bot/schema/plugin", Plugin),
  ...namespaceTypes("Project", "@h1bot/schema/project", Project),
  ...namespaceTypes("Worktree", "@h1bot/schema/worktree", Worktree),
  ...namespaceTypes("PromptInput", "@h1bot/schema/prompt-input", PromptInput),
  ...namespaceTypes("Provider", "@h1bot/schema/provider", Provider),
  ...namespaceTypes("Pty", "@h1bot/schema/pty", Pty),
  ...namespaceTypes("PtyTicket", "@h1bot/schema/pty-ticket", PtyTicket),
  ...namespaceTypes("Question", "@h1bot/schema/question", Question),
  ...namespaceTypes("Reference", "@h1bot/schema/reference", Reference),
  ...namespaceTypes("Schedule", "@h1bot/schema/schedule", Schedule),
  ...namespaceTypes("Session", "@h1bot/schema/session", Session),
  ...namespaceTypes("SessionMessage", "@h1bot/schema/session-message", SessionMessage),
  ...namespaceTypes("SessionInbox", "@h1bot/schema/session-inbox", SessionInbox),
  ...namespaceTypes("Shell", "@h1bot/schema/shell", Shell),
  ...namespaceTypes("Skill", "@h1bot/schema/skill", Skill),
  ...namespaceTypes("Snapshot", "@h1bot/schema/snapshot", Snapshot),
  ...namespaceTypes("UsageLimits", "@h1bot/schema/usage-limits", UsageLimits),
  ...namespaceTypes("Vcs", "@h1bot/schema/vcs", Vcs),
  ...namespaceTypes("WebSearch", "@h1bot/schema/websearch", WebSearch),
  ...namespaceTypes("Workspace", "@h1bot/schema/workspace", Workspace),
  typeReference("Prompt", "@h1bot/schema/prompt", Prompt),
  typeReference("PromptMention", "@h1bot/schema/prompt", PromptMention),
  typeReference("FileAttachment", "@h1bot/schema/prompt", FileAttachment),
  typeReference("AgentAttachment", "@h1bot/schema/prompt", AgentAttachment),
  typeReference("AbsolutePath", "@h1bot/schema/schema", AbsolutePath),
  typeReference("RelativePath", "@h1bot/schema/schema", RelativePath),
]

await Effect.runPromise(
  Effect.all(
    [
      write(
        emitPromise(promiseContract, {
          mutableOutputs: true,
        }),
        fileURLToPath(new URL("../src/promise/generated", import.meta.url)),
      ),
      write(
        emitEffectImported(effectContract, {
          module: "../../contract",
          api: "ClientApi",
          shapeModule: "../api/api.js",
        }),
        fileURLToPath(new URL("../src/effect/generated", import.meta.url)),
      ),
      write(
        emitEffectShape(effectContract, {
          typeReferences: effectTypeReferences,
          outputTypes: {
            "event.subscribe": {
              name: "H1BOTEvent",
              import: 'import type { H1BOTEvent } from "@h1bot/protocol/groups/event"',
            },
          },
        }),
        fileURLToPath(new URL("../src/effect/api", import.meta.url)),
      ),
    ],
    { concurrency: 3, discard: true },
  ).pipe(Effect.provide(NodeFileSystem.layer)),
)

function namespaceTypes(namespace: string, module: string, values: object) {
  return Object.entries(values).flatMap(([name, schema]) =>
    Schema.isSchema(schema) ? [typeReference(`${namespace}.${name}`, module, schema)] : [],
  )
}

function typeReference(name: string, module: string, schema: Schema.Top) {
  return {
    schema,
    name,
    import: `import type { ${name.split(".")[0]} } from ${JSON.stringify(module)}`,
  }
}
