# H1bot sessions layout: RUNBOOK section (DESIGN \(2\))

**Scope.** The sessions layout is the left sessions panel in `docs/design-desktop.md` §5 —
`BotList`, the pane labelled "Bots" (`data-region="bots"`). This document adds one
section to it and nothing else. It is the design source for the flagged element in
`apps/desktop/src/renderer/components/workspace/BotList.tsx`.

The repo had no `DESIGN(2).md` when this section was commissioned; this file is the
sessions-layout addendum named in the brief, not a replacement for
`docs/design-desktop.md`. If the two disagree about anything outside the RUNBOOK
section, `docs/design-desktop.md` wins.

---

## 1. What the section is

A collapsible block under the bot list, above "Plugins" and the profile. It answers one
question: *what reusable work can this bot start from, and where does it continue?*

```
+----------------------------+
| icon H1bot            [+]  |
| [ Search bots          ]   |
| Bot A                2m .  |
| Bot B                1h    |
| Bot C                Tue   |
|----------------------------|
| = Runbooks            4  v |  <- toggle; v opens, ^ closes
|  Ship a release    4 phases|
|  Triage a failing  4 phases|
|  Audit dependencies 4 phases|
|  Draft release notes 4 phases
|  GOAL PROMPT               |
|  Take the release candidate|
|  ...                       |
|  ROLE AGENTS               |
|  (Planner) (Builder) (Verifier)
|  PHASE PROGRESS   Phase 1 of 4
|  [====][    ][    ][    ]  |
|  * Plan                    |
|  o Build                   |
|  o Verify                  |
|  o Ship                    |
|  Open the bot's thread ->  |
+----------------------------+
```

The block scrolls with the bot list (`rail__scroll`), never pins, and never takes the
place of a bot row. It is one instance, in one place.

## 2. Behaviour

1. **Collapsed or expanded.** The header is a real button with `aria-expanded` and
   `aria-controls`; the body is `hidden` when collapsed. It starts expanded so the four
   names are visible on a fresh window; collapsing is remembered only for the current
   render, not across launches.
2. **Exactly four runbooks.** The list is the catalog's default `list()` result, capped
   at four. Each row shows the title and its phase count. A row is a `button` with
   `aria-pressed`; exactly one row is pressed at a time.
3. **Goal prompt.** Under the list, the selected runbook's goal, verbatim, under the
   label "Goal prompt". It is read-only in this section: starting a task stays a
   composer action, so there is no second way to launch work.
4. **Role-agent chips.** The selected runbook's role tags as small glass chips. Roles are
   generic jobs (Planner, Builder, Verifier). A model or vendor name never appears here
   or anywhere else in the UI.
5. **Phase progress.** A `role="progressbar"` named "Phase progress" with
   `aria-valuetext="Phase 1 of N"`, one segment per phase, plus the ordered phase list
   whose current phase carries `aria-current="step"`. This section previews the
   runbook's shape; real task progress still belongs to the task strip in the thread.
6. **Link into the bot's thread.** "Open the bot's thread" moves focus to the thread
   region (`data-region="thread"`) and scrolls it into view. It does not send a message
   and does not change the composer, so the link cannot start work by accident.
7. **No sample bot, no fake progress.** The runbooks are catalog content, not bot
   history; no row claims a run happened.

## 3. Data and flags

| Concern | Value |
|---|---|
| Flag | `runbook-catalog` — off by default; mirrored in `apps/desktop/src/renderer/dev/feature-flags.ts` until the contracts branch lands |
| Migration | desktop `0010_runbook_catalog` (reserved in `docs/MIGRATIONS.md`, owner S4) |
| Contract | `RunbookCatalogPort` (`list`, `get`, `save`, `retire`) on the contracts branch |
| Until R1 | `apps/desktop/src/renderer/data/runbook-catalog.mock.ts` — four fixed runbooks shaped like the port's fields |
| Mount | one element, `<RunbookSection />`, inside the sessions panel; the component checks the flag and renders `null` when off |

When R1 merges, replace the mock's list with `RunbookCatalogPort.list()`: `title` maps
to the row title, `description` to the goal prompt, `steps` to phases and `tags` to role
chips. No layout change is needed.

## 4. Content bank (use these exact strings)

- Toggle: **Runbooks**
- Labels: **Goal prompt**, **Role agents**, **Phase progress**
- Progress: **Phase 1 of 4**
- Link: **Open the bot's thread**

The four runbooks:

| Runbook | Goal prompt | Roles | Phases |
|---|---|---|---|
| Ship a release | Take the release candidate from a green build to an installed build, or stop at the first failing gate. | Planner, Builder, Verifier | Plan, Build, Verify, Ship |
| Triage a failing test | Reproduce the failure, find the smallest cause, fix it and prove the suite is green again. | Triager, Fixer, Verifier | Reproduce, Isolate, Fix, Verify |
| Audit dependencies | List what changed, check each update against the workspace rules and record the decision. | Auditor, Reviewer | Inventory, Check, Decide, Record |
| Draft release notes | Collect what changed, write the notes in the product voice and hold them for review. | Writer, Reviewer | Collect, Draft, Review, Publish |

Sentence case, no exclamation marks, no emoji, no model brand names.

## 5. Rules for the implementer

- One component per file, named export, exported `Props` type
  (`components/runbooks/RunbookSection.tsx`).
- Add one element to the sessions layout. Do not move, restyle or reorder the bot rows,
  the search field, Plugins or the profile.
- With the flag off the rendered DOM must be byte-identical to today's sessions panel.
- Glass, chips, focus rings and contrast follow `docs/design-desktop.md` §3 and §8. The
  section adds no new colour.
- Respect reduced motion: the chevron rotates 180° in 120 ms and that is the only motion.

## 6. Acceptance

1. Flag off: no `[data-runbook-section]` in the document; existing sessions tests pass
   unchanged.
2. Flag on: exactly one block, inside the "Bots" pane, listing exactly four runbooks.
3. Selecting a runbook switches the goal prompt, the role chips and the phase list.
4. The progressbar reports "Phase 1 of 4" and the first phase is `aria-current="step"`.
5. "Open the bot's thread" focuses the conversation region.
6. Collapsing hides the body from the accessibility tree; expanding restores it.
7. No model or vendor name appears in the section's text.
8. Screenshots: `docs/qa/screens/runbooks/` — expanded, collapsed, and a second runbook
   selected, captured at 1280 × 800.
