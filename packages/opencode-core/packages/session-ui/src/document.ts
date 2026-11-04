import type { FileDiffInfo, SessionMessageInfo, SessionStatus } from "@h1bot/client/promise"

export type SessionDocument = {
  sessionID: string
  messages: SessionMessageInfo[]
  status: SessionStatus
  diffs: FileDiffInfo[]
}
