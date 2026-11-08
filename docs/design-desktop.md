# H1Bot desktop design spec: calm, minimal workspace

Status: spec and record of the implemented renderer in `apps/desktop`.
This file is the desktop counterpart to `docs/design.md` Part A (the landing
page). Part A is still the source of the **colour palette**; this file is the
source of truth for how the desktop **uses** that palette, and it replaces
`docs/design.md` Part B (the glass workspace) for `apps/desktop`.

## 0. What changed and why

Part B described a "glassy" workspace: blurred chrome, decorative gradient
backdrops, reeded-glass panels and large translucent cards. It looked like the
landing hero, but a workspace is read for hours, not seconds. Blur and glow
cost frames, gradients hide alignment, and heavy shadows fight the hairline
grid the eye actually navigates by.

The new direction keeps the landing palette and drops the effects:

- flat surfaces, hairline borders, no blur, no decorative gradients, no
  heavy shadows;
- one accent (sky `#0593c6`), one radius scale, one type scale;
- three panes, one job each: pick a bot, watch the work, use the bot's tools;
- every empty state says what is missing instead of inventing data.

## 1. Principles

1. **Calm over chrome.** Nothing moves unless the work moves. A surface is a
   flat fill plus a 1 px line; if two surfaces need separating, use a line,
   not a shadow.
2. **The list is the navigation.** The left rail is the only place that
   changes shape. The centre and right panes stay put.
3. **One accent.** Sky marks the current selection, the primary action and
   focus. Pink, mint and ember are status colours only, never decoration.
4. **Honest emptiness.** Missing data is an empty state with a reason. No
   sample bots, no sample email, no silent mock fallback.
5. **The window is not the product.** Chrome (traffic lights, window drag)
   stays quiet and never competes with the task.

## 2. Tokens

Colour and type come from `packages/design-tokens` (the landing palette). The
desktop defines only the surface ladder and semantic aliases it needs; it does
not add new hues.

### 2.1 Colour

Derived from the landing tokens in `packages/design-tokens/src/tokens.css`:
`--maroon-900 #2e0a0e`, `--maroon-700 #5e1b1a`, `--white #fcffff`,
`--sky #0593c6`, `--pink #d83995`, `--ember #f0705a`.

| Token | Value | Use |
|---|---|---|
| `--ink-000` | `#120507` | window backdrop behind the app frame |
| `--ink-100` | `#180709` | app background (centre pane) |
| `--ink-200` | `#1d0a0d` | left rail |
| `--ink-300` | `#230d11` | right pane, raised rows, dialog body |
| `--ink-400` | `#2b1116` | hover fill |
| `--ink-500` | `#34161b` | pressed / selected-row fill |
| `--line` | `rgba(252,255,255,0.08)` | every hairline divider |
| `--line-strong` | `rgba(252,255,255,0.14)` | input borders, popover edges |
| `--fg` | `#fcffff` | primary text |
| `--fg-soft` | `rgba(252,255,255,0.72)` | secondary text |
| `--fg-faint` | `rgba(252,255,255,0.46)` | tertiary text, meta |
| `--accent` | `#0593c6` | selection, primary button, focus ring |
| `--accent-soft` | `rgba(5,147,198,0.14)` | selected row fill |
| `--accent-line` | `rgba(5,147,198,0.42)` | selected row edge |
| `--needs` | `#d83995` | "needs you", approval badge |
| `--ok` | `#5ee0b0` | done |
| `--danger` | `#f0705a` | errors, destructive action |

Rules:

- Never put text on `--accent` below 4.5:1. The primary button is
  `--accent` fill with `#061a24` text.
- Status is never colour-only: every status carries a word or an icon.
- No `linear-gradient`, `radial-gradient`, `backdrop-filter`, `filter: blur`
  or `box-shadow` anywhere in the renderer stylesheet.

### 2.2 Type

One family, `Manrope` (from `--font-family`), one mono, `Cascadia Mono`.

| Token | Size | Line | Use |
|---|---|---|---|
| `--t-1` | 11 px | 1.35 | labels, meta, badges |
| `--t-2` | 13 px | 1.5 | body, list rows, form hints |
| `--t-3` | 15 px | 1.55 | messages, form values |
| `--t-4` | 17 px | 1.35 | pane titles |
| `--t-5` | 22 px | 1.25 | empty-state title |
| `--t-6` | 28 px | 1.2 | sign-in headline |

Weights: 400 body, 500 titles and buttons, 600 wordmark only.

### 2.3 Radius and space

One radius scale, three steps, nothing else:

| Token | Value | Use |
|---|---|---|
| `--r-1` | 4 px | badges, chips, keys, code blocks |
| `--r-2` | 8 px | buttons, inputs, rows, popovers |
| `--r-3` | 12 px | dialogs, the sign-in card |

Space is a 4 px grid: 4, 8, 12, 16, 24, 32. Pane padding is 16 px; row
padding is 8 px 10 px; section gaps are 16 px.

## 3. Layout

```
┌──────────────┬──────────────────────────────┬────────────────────┐
│ left rail    │ centre: execution            │ right: bot tools   │
│ 264 px       │ min 520 px, flexible         │ 336 px             │
│              │                              │                    │
│ logo         │ bot header                   │ bot context strip  │
│ search       │ task strip (when a task)     │ Browser Terminal   │
│ New bot      │ banners                      │ Files Integrations │
│ ──────────── │ conversation                 │ Routines           │
│ Needs you    │  · messages                  │ ─────────────────  │
│ Running      │  · tool rows                 │ tab panel          │
│ Idle         │  · approvals                 │                    │
│              │ composer                     │                    │
│ Plugins      │                              │                    │
│ profile      │                              │                    │
└──────────────┴──────────────────────────────┴────────────────────┘
```

- Full-height CSS grid: `264px minmax(0,1fr) 336px`. The rail never collapses;
  below 1100 px the right pane drops to 300 px, below 900 px it is hidden
  (the centre keeps working).
- Panes are separated by one `--line` border, never by a gap or a shadow.
- No top bar. The old top bar's four chips are gone:
  - connection status is a 6 px dot in the rail header;
  - plan and trial status live in the profile menu;
  - the approval count is a badge on the bot row and in the thread header.
- The window drag region is the rail header only, so the rest of the app is
  never accidentally draggable.

### 3.1 Left rail

1. **Chrome row**: traffic lights on the left, connection dot on the right.
2. **Logo slot**: one slot, 28 px tall. Until a real icon ships it renders the
   plain text wordmark `H1bot`. No "H1" tile, no image, no gradient.
3. **Search** (`Search bots`): filters by name, last activity and workspace.
4. **New bot**: primary button, full width, disabled when locked.
5. **Bot list**, grouped by state, in this order: `Needs you`, `Running`,
   `Idle`. Empty groups are not rendered. `Needs you` is the only group whose
   rows may carry a badge.
6. **Footer**: `Plugins` row, then the profile row.

A bot row is: 30 px avatar, name, one line of last activity, relative time.
Selected rows get `--accent-soft` fill plus a 2 px `--accent` left edge.
Approval count renders as a `--needs` badge with the accessible name
"`<n>` approval needed" / "`<n>` approvals needed". Unread activity renders as
a 6 px dot.

### 3.2 Centre: execution view

Top to bottom:

1. **Bot header**: avatar, name, status pill, approval badge (`1 approval
   needed`), then a meta line (workspace path, permission, model label).
   Actions on the right: `Edit bot`, `New task`.
2. **Task strip** (only when the bot has a task): one row with the status pill,
   the goal and `n of m steps`, and a disclosure that opens the step list. It
   lives in the thread, not in the right pane, because it describes the run.
3. **Banners**: plan expired, offline grace, lease expired. Full width,
   hairline box, left status edge.
4. **Conversation**: messages (user rows are flat `--ink-300` blocks; agent
   rows are plain text), tool rows (collapsible, mono detail), checkpoints
   (a rule with a centred label), approval cards.
5. **Composer**: textarea, then chips (model, workspace folder, permission
   select) and actions (attach, send). The send button is the one filled
   accent control in the centre.

### 3.3 Right pane: bot tools

A single-line context strip (bot name, status), then a tab strip:
`Browser · Terminal · Files · Integrations · Routines`. Tabs are text with a
2 px accent underline on the active tab; no pills, no icons-only tabs.

Each panel is real data or an honest empty state:

| Tab | Source | Empty state |
|---|---|---|
| Browser | no renderer route yet | `No browser session yet` |
| Terminal | tool events from the selected bot's thread (name, summary, mono detail) | `No terminal output yet.` |
| Files | no read-only workspace-tree route yet | `Workspace files are not available yet` + the workspace path |
| Integrations | no MCP-server-list route yet | `No integrations configured` (or the plan lock) |
| Routines | automation triggers from the local server | `No routines for this bot yet.` |

The Files and Integrations panels are deliberately empty: the local server
does not expose those routes today, and the renderer must not invent a tree
or an MCP list. Both routes are filed in `docs/CONTRACT-REQUESTS.md`.

## 4. Components

| Component | Rules |
|---|---|
| **Button** | 32 px (`sm`) or 38 px tall, `--r-2`, 13–15 px label. Variants: `primary` (accent fill), `ghost` (transparent, `--line-strong` border), `quiet` (no border, hover fill), `danger` (danger fill), `danger-quiet` (danger text, no fill). |
| **Icon button** | 28 px square, `--r-2`, transparent, hover `--ink-400`. Always has an accessible name. |
| **Chip** | 24 px tall, `--r-1`, 1 px `--line`, `--ink-300` fill, `--t-1`. Interactive chips hover to `--ink-400`. |
| **Status pill** | 20 px tall, `--r-1`, status text colour on `--ink-300`, 1 px tinted border. Icon + word. |
| **Input** | 34 px tall, `--r-2`, `--ink-100` fill, `--line-strong` border; focus is a 1 px `--accent` border plus a 2 px `--accent-soft` ring. Placeholder `--fg-faint`. |
| **Card** | `--ink-300` fill, 1 px `--line`, `--r-2`. No shadow. |
| **Badge** | `--r-1`, 18 px tall, `--needs` text on `rgba(216,57,149,0.14)`. |
| **Dialog** | `--ink-300` fill, 1 px `--line-strong`, `--r-3`. Header line, body, footer line. Max width 460/620/760 px. Backdrop is `rgba(10,3,5,0.72)` with no blur. |
| **Popover (profile, row menu)** | `--ink-300`, 1 px `--line-strong`, `--r-2`, 4 px offset, no shadow. |
| **Toast** | `--ink-300`, 1 px `--line`, `--r-2`, bottom right, 3.4 s. |
| **Avatar** | 30/36 px circle, flat tint derived from the palette (sky/pink/mint/amber at 18 % alpha), initials in `--fg`. No gradient. |
| **Traffic lights** | 11 px dots, macOS colours, each a real button with a name. |
| **Connection dot** | 6 px, `--ok` when the runtime answers, `--danger` when not, with `title` and `aria-label` ("Local runtime connected" / "Local runtime offline"). |

### 4.1 Profile menu

The profile row shows avatar, email and the plan line (for example `Monthly
plan · renews 3 Dec` or `Trial ends 12 Nov`). The popover repeats account,
plan, `n of m bots used`, this computer, then `Manage plan`, `Manage
computers`, `Sign out` (with a confirm step that says local history stays).

This is the **only** place plan and trial status appear as chrome. The
banners still exist for locks that block work.

## 5. States

### 5.1 Signed out (first run)

- Same three-pane geometry is not shown; a single centred surface on
  `--ink-100`.
- Headline `Sign in to H1bot` (`--t-4`), one paragraph explaining that sign-in
  happens in the browser, and a card with:
  - primary button **`Sign in with H1bot`** — opens the website sign-in in the
    default browser and then waits for the browser hand-off;
  - one status line for every state: waiting, email unverified, pairing,
    paired, browser could not open, timed out, device limit, trial already
    used, offline;
  - recovery links per state, plus `Pair with a code` in the footer.
- No decorative scene, no flutes, no blurred figure, and no progress animation
  the app cannot actually observe.

### 5.2 Pairing

- Code card: the single-use code in mono `--t-5`, `Copy code`, `Open the
  browser page`, and `I approved it` as the manual confirmation.
- States: `preparing`, `waiting`, `approved`, `expired`, `unavailable`.
  Expired and unavailable offer one primary recovery action.

### 5.3 Empty (entitlement loaded, no bots)

- Left rail: `No bots yet. Create your first bot.`
- Centre: title `Create your first bot`, one paragraph, three numbered steps
  (model endpoint → workspace folder → describe a goal), one primary
  `Create a bot` button.
- Right pane: tabs work; Terminal, Browser, Files and Integrations show their
  empty states; Routines follows the plan gate.

### 5.4 Error: local service unreachable

- Blocking screen, not the workspace and not a mock. Title `H1Bot can't reach
  its local service.`; a short explanation that nothing was loaded and no work
  was lost; the classified reason when one is known.
- Actions: `Retry` (re-resolves the server, reloads) and `Export diagnostics`
  (downloads a JSON bundle with the failure, a timestamp and the app version —
  never the launch token or a key).

### 5.5 Locked (plan or trial ended)

- A danger banner in the thread: history readable, new bots and tasks locked.
- `New bot` disabled; composer disabled with the reason in the hint;
  `New task` dialog explains and disables `Start task`.
- Routines and Integrations show the plan lock card. Manage plan is the only
  action.

### 5.6 Approval needed

- A 1 px `--needs`-edged card in the thread: `Approval needed`, timestamp,
  the exact operation in a mono block, `Runs in` (workspace) and `Why it needs
  approval`, then `Approve` (primary) and `Reject` (ghost).
- The bot row carries the count badge; the thread header repeats it.
- After a decision the card collapses to one line: `Approved at …` or
  `Rejected at …`.

### 5.7 Offline

- Connection dot turns `--danger`.
- Grace banner while the lease is valid; a reconnect banner once it expires.
- Nothing pretends to be online. No silent fallback to sample data.

## 6. Settings: neutral model endpoint

The desktop does not name a vendor and does not recommend a model. Settings
contains one section, **OpenAI-compatible endpoint**:

| Field | Behaviour |
|---|---|
| Base URL | `https://…/v1`, stored locally as configuration, not a secret |
| Model name | the exact model id sent on each task |
| API key | write-only; written to the system credential store, never read back, never rendered |
| Test connection | validates that all three fields are present and says the connection is exercised when a task runs (the renderer cannot read the key back, so it does not fake a live check) |

No provider dropdown, no "recommended" label, no default model name. When the
model name is empty the UI says `No model configured` and Settings explains how
to set it.

## 7. Motion and accessibility

- Motion is limited to opacity on overlays and dialogs (120–160 ms) and is
  removed under `prefers-reduced-motion`.
- Every interactive element is a real `button`, `input`, `select` or `a`.
- Focus is visible on every surface: 2 px `--accent` outline, 2 px offset.
- Panes are landmarks: rail (`complementary`, "Bots"), centre (`region`,
  "Conversation with <bot>"), right pane (`complementary`, "Bot tools").
  `F6` / `Shift+F6` walks the three regions.
- Status is text + colour, never colour alone. Approval counts are in the
  accessible name of the row.

## 8. How this differs from the reference

The structural reference is a modern execution console (Grok Bot): a bot list
on the left, a live thread in the middle, tooling tabs on the right. We take
the structure and leave the look.

| Reference trait | This spec |
|---|---|
| Glassy, blurred panels over a photo | Flat `--ink-*` ladder, hairline dividers, nothing blurred |
| Gradient hero and glow accents | One flat accent (`--sky`), used for selection, primary action and focus only |
| Crowded top bar with status pills | No top bar; a connection dot in the rail, plan status in the profile menu, approvals on the bot row and in the thread |
| Large soft shadows for depth | 1 px `--line` borders; depth is a fill step, never a shadow |
| Decorative sample content | Empty states with a reason; mock data only behind `?preview=` in dev and in tests |
| Pill-shaped controls everywhere | One 3-step radius scale; pills only for status |
| Many type sizes | Six steps, 11–28 px |
| Tabs as icon-only pills | Text tabs with a 2 px accent underline |

What we keep from the reference: the three-pane split, the bot list as the
only navigation, the centre-as-thread, and the right pane as the bot's tools.

## 9. Implementation map

| Area | Files |
|---|---|
| Tokens and primitives | `apps/desktop/src/renderer/styles/theme.css` |
| Layout and panels | `apps/desktop/src/renderer/styles/app.css` |
| Shell | `components/workspace/Workspace.tsx`, `BotList.tsx`, `Thread.tsx`, `SidePanel.tsx` |
| Composer and thread rows | `Composer.tsx`, `MessageList.tsx`, `ApprovalCard.tsx` |
| Sign in and pairing | `components/signin/SignInPage.tsx`, `DeviceAuthorizationPage.tsx` |
| Settings | `components/overlays/SettingsDialog.tsx` |
| Boot and service failure | `renderer/main.tsx`, `components/system/ServiceErrorPage.tsx` |
| Screenshot fixtures | `renderer/dev/preview.ts` (`?preview=` only, dev builds only) |

`apps/desktop/src/shell`, the preload, the bridge and `packages/contracts` are
out of scope for this spec and are never edited to satisfy it.
