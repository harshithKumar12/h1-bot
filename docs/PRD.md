# H1BOT PRD (v0.0.0)

## Product
H1BOT is a bring-your-own-key desktop app for long-running AI agents. Bots keep working after the first chat, keep task state across sessions, recover from interruptions, ask before consequential actions, and can revert mistakes. Bots run locally; online running goes through affiliated VM providers.

## Not
Not just another chatbot, and not a coding wrapper.

## Users
Individuals and small businesses who want always-on agents without handing keys and logins to a vendor cloud.

## Plans
| Plan | Price | Bots | Notes |
|---|---|---|---|
| Trial | 10 days | TBD | Starts at sign-up |
| Free | 0 | 2 | Open question: whether this is the post-trial fallback |
| Monthly | 299 / month | 10 | Integrations, automation |
| Yearly | 2599 / year | 50 | Enterprise, automation manager |
Expiry blocks new bots and tasks but keeps history.

## User journey
Website -> account and trial -> download .dmg/.exe -> post-download page -> open app (Mac-style animation) -> authorize from account -> add model key -> create bot -> give task -> todo-driven run -> approvals -> resume after interruption -> revert if needed.

## MVP scope
Website, accounts, device pairing, entitlements, billing webhook; desktop three-pane UI (bot list, thread, side panel with live view and routines); one provider path (DeepSeek V4.1 Flash); durable runner; permission and approval engine; event history and diagnostics; local API hardening; installers.

## After MVP
Integrations, automation manager, MCP tools, task templates, external triggers, memory and learned workflows, cloud VM option, more providers.

## Success criteria
- A task survives app restart and resumes from its last checkpoint.
- No consequential action runs without approval where approval is required.
- A bad workspace change can be reverted from a checkpoint.
- No API key appears in logs, events or UI.
- Expired plan blocks new bots and tasks and keeps history readable.

## Requirements
The full list lives in `CHECKLIST.md`; every item there has an owning session.
