# H1Bot Design Spec: web landing page (Part A) and Windows app (Part B)

Status: spec for a coding agent. Build exactly what this file describes.
This file has two parts. **Part A** (sections 0 to 10) is the public web landing page. **Part B** (sections B1 to B13, at the end) is the Windows desktop app: a sign-in page in the same glass style, then the workspace shell the user lands in after verification. Both parts are built in **React with TypeScript** (section 0b); the CSS snippets in this file are the style source and get ported into the React components' stylesheets. Both parts share one theme: the colour tokens, type, and glass system in Part A sections 2 to 5 are the single source of truth, so do not redefine them in Part B.
Reference look: two images supplied by the owner (a three-swatch palette on a dark maroon backdrop, and a glassy hero page with a blurred blue-to-pink photo behind vertical reeded glass, frosted glass cards and a large, thin headline). Where this file and your own taste disagree, this file wins.

---

## 0. What you must output

1. A landing page that looks like the reference: a full-screen hero with a blurred sky-blue/hot-pink gradient scene, vertical fluted-glass stripes over it, a floating glass nav pill, frosted glass panels, huge light-weight white headline bottom-left, pill CTAs bottom-right, and a five-column feature strip along the bottom edge.
2. Below the hero, three short sections on a deep maroon background that carry the same glass language.
3. Stack: React with TypeScript, structured as in section 0b. Do not build the UI as static HTML, CSS and JS files.
4. Do not hardcode prices. Read plan names, prices, periods and limits from `docs/PRICING_INPUTS.md` at build time and mention the source in a code comment.
5. After building, open the page in a headless browser if one is available and compare screenshots at 1440, 768 and 390 px widths against section 9. If you cannot screenshot, say so plainly.

---

## 0b. Implementation stack: React (applies to Part A and Part B)

The whole UI is React with TypeScript. Plain HTML/CSS pages are not acceptable.

**Current repository alignment (owner correction, 2026-11-03).** Implement Part A in `packages/web`, shared theme/components in `packages/ui`, and Part B in the existing `app/web`. Preserve the Bun workspace, existing Vite desktop build, `app/src` API/runtime, migrations, and executable packaging. This checkout has no Turbo, `packages/protocol`, oxlint, or ast-grep configuration; use its actual scripts and the existing typed `app/web/src/api.ts` client with server-owned `ScreenState`. Keep snapshot polling; there is no task event-stream API. The current shell is the launcher plus system browser, so native window controls and a Tauri migration are outside this frontend change.

**Implemented capability boundary.** Sessions display persisted jobs. Supported navigation is Execution, Approvals for the returned recent jobs, History for those jobs, and read-only configuration Settings. Preserve the existing create/approve/resume actions and make uncertain-step approval explicit. Accounts, reusable bots, licensing/trials, credential writes, reject/cancel/delete/rename/reply APIs, and provider health are absent: omit their functional controls instead of simulating them. The sidebar profile identifies this local runtime. Keep the visual rules below; account/service-dependent copy and states apply only when those services exist. Pricing is omitted while authoritative pricing is absent; a Windows download link requires a real configured release URL and must distribute the executable with both asset folders.

**No prototype pages.** Build the actual React experiences. Component state fixtures belong in tests; do not add `/dev/states`, sample session routes, or a prototype gallery to either app. Marketing illustrations must be visibly labelled as examples and describe supported behavior. This supersedes the state-gallery instructions elsewhere in this document.

**Approved offline implementation (owner choice, 2026-11-03).** Package registry access is unavailable. Use the installed React/Vite packages, native accessible dialogs/disclosures and shared outline SVG icons. Keep coordinated polling hooks and progressive long-log rendering instead of adding unavailable Radix, TanStack or Lucide packages. Use the specified Manrope-first system fallback until a local Manrope font is supplied. This overrides the dependency prescriptions below, while preserving their accessibility goals and every visual token. Do not leave missing imports or runtime dependencies in either build.

**Stack**
- React and `react-dom`, TypeScript in strict mode, Vite as the bundler, Bun as the package manager and script runner (this is a Bun and Turbo monorepo). Use the React version the repo already has; if none, the current stable release.
- Styling: plain CSS with CSS variables plus CSS Modules (or one global `tokens.css`/`glass.css` and per-component `.module.css`). No Tailwind, no CSS-in-JS runtime, no component kit that fights the glass look (no MUI, Chakra, Ant). The tokens and glass CSS in Part A sections 3 and 4 are copied verbatim into `tokens.css` and `glass.css`.
- Accessible primitives: Radix UI headless primitives (Dialog, Popover, Tabs, DropdownMenu, Tooltip, ScrollArea) styled with our own CSS. Icons: `lucide-react`. Virtual lists: `@tanstack/react-virtual`. Server state: `@tanstack/react-query`. Animations: CSS transitions and keyframes only.
- Each dependency above needs one line of justification in `docs/DECISIONS.md`. Add nothing else without a reason.
- Data: reuse the typed client or OpenAPI types generated in `packages/protocol`; do not hand-write duplicate request types. Live events come from the task API's event stream into a small store (React context plus `useSyncExternalStore`, or React Query cache updates).
- Repo rules: the repo has strict oxlint and ast-grep rules (for example no object parameters, no star imports, no import aliases). Run the repo's lint and format scripts and conform. Do not disable a rule. If a rule truly conflicts with React props conventions, stop and tell the owner instead of working around it.

**Where things live** (confirm against the workspace config in `package.json` and `turbo.json`, adjust names to match, then record it in `docs/DECISIONS.md`)

```text
packages/ui        shared theme + components used by both apps
  src/tokens.css, glass.css, fonts.css
  src/components/  GlassSurface, Button, Pill, NavPill, StatusChip, StateIcon,
                   Banner, Dialog, Popover, Tooltip, Toast, Logo, Scene, Flutes
packages/web       Part A: landing page (static build, no server needed)
packages/desktop   Part B: Windows app UI (and the window shell per the Phase 8 ADR)
```

**Components to build**

| Where | Components |
| --- | --- |
| Part A web | `Hero`, `NavPill`, `MenuSheet`, `LiveTasksPanel`, `TaskCardExample`, `FeatureStrip`, `HowItWorks`, `RecoverBand`, `PlanPanel` (reads the plan data module generated from `docs/PRICING_INPUTS.md`), `Footer` |
| Part B sign-in | `SignInPage`, `SignInPanel`, `StepList`, `SignInStatusLine` |
| Part B shell | `AppShell`, `LogoBox`, `NavBar`, `StatusChips`, `SessionsPanel`, `SessionGroup`, `SessionRow`, `ProfileButton`, `ProfilePopover`, `ExecutionPanel`, `ExecutionHeader`, `EventStream`, `Composer`, `DetailsDrawer`, `CommandPalette`, `NewBotDialog` |
| Part B events | `UserMessage`, `AgentMessage`, `ToolCallRow`, `DiffView`, `ApprovalCard`, `CheckpointRule`, `StatusBanner`, `SummaryCard`, `FailureCard` |
| Part B views | `ApprovalsView`, `HistoryView`, `BotsView`, `SettingsView` |

**Structure rules**
- One component per file, named exports, props typed with an exported `Props` type. Presentational components take data through props; data fetching lives in hooks (`useSessions`, `useSessionEvents`, `useLease`, `useRuntimeHealth`).
- Desktop auth gate is an explicit state machine: `signedOut`, `waitingForBrowser`, `verifyingEmail`, `pairing`, `ready`, plus error states from B3. The workspace renders only in `ready`. Views inside the workspace switch with a tiny router (hash routes), not a heavy router library.
- Every state in this file (each row of the B3 and B6 tables, each banner in B8) must be reachable as a rendered component with props, not only through live data.
- Add a dev-only route `/dev/states` that renders every state side by side for screenshots. It is excluded from production builds. Any sample data lives only behind this route.
- Fonts: self-host Manrope as WOFF2 in the package with `font-display: swap` (the desktop app must work offline). The web page may use the same files.

**Tests and verification**
- Vitest and Testing Library: render each state component, check accessible names, keyboard behaviour (Esc, Tab order, Ctrl+K), and that the approval buttons call the approval callback.
- Playwright against the Vite dev server for screenshots at the widths and states in the acceptance checklists. If a headless browser is unavailable, say so plainly instead of claiming a visual check.
- `bun run typecheck`, lint and tests must pass for the new packages; report any pre-existing failures separately.

---

## 1. The subject (so the design is about H1Bot, not a template)

H1Bot runs persistent AI agents on the user's own computer with their own model key. Tasks survive restarts, pause for approval before risky steps, and keep a readable history. There is a 7-day free trial with up to 10 bots, then a paid plan.

Audience: developers and technical solo founders who want agents that keep working without renting a cloud machine.
The page's one job: get a visitor to start the free trial.

The hero's characteristic moment is the glass "live tasks" panel: it shows an agent that was interrupted and recovered, and one waiting for approval. That is the product's real promise, so the panel carries the story and the blurred scene carries the mood.

---

## 2. Design plan (tokens, layout, principles)

**Color** (values with a source note are measured from the reference; "derived" values are mixes made for this page):

| Token | Value | Source |
| --- | --- | --- |
| `--sky` | `#0593C6` | reference swatch "Sky Blue" |
| `--white` | `#FCFFFF` | reference swatch "White" |
| `--pink` | `#D83995` | reference swatch "Hot Pink" |
| `--maroon-700` | `#5E1B1A` | sampled by eye from the swatch backdrop; adjust if a screenshot shows it is off |
| `--maroon-900` | `#2E0A0E` | derived: maroon darkened for page depth |
| `--deep-blue` | `#0A4E8A` | derived: sky blue darkened, for the blurred figure and shadows |
| `--ember` | `#F0705A` | derived: pink-to-orange bridge used only inside gradients, as in the reference |

Never use `--ember` for text, buttons or borders.

**Type:** one family, Manrope (weights 300, 400, 500, 600), chosen as the closest free match to the reference's geometric grotesque. Fallback: `ui-sans-serif, system-ui, "Segoe UI", sans-serif`. The headline is weight 300, which is the thing that makes the page look like the reference.

**Layout concept:** the hero is one full-viewport stage with content pinned to its edges (nav top-centre, panel top-right, headline bottom-left, CTAs bottom-right, feature strip along the bottom). Left-aligned text everywhere. Below the hero, a single centred column no wider than 1120 px.

```text
+------------------------------------------------------------------+
| [H1 H1Bot]        ( Home  Product  How it works  Pricing )  (o)[=]|
|                                          +----------------------+ |
|                                          | This computer        | |
|   (blurred blue/pink scene,              | [task card: recovered]| |
|    vertical glass stripes)               | [task card: approval ]| |
|                                          +----------------------+ |
| AI agents that                                                    |
| keep working.                                 (Start free trial)  |
| small paragraph, 3 lines                       See how it works   |
| ---------------------------------------------------------------- |
| col1        col2        col3        col4        col5              |
+------------------------------------------------------------------+
```

**Principles**
- Spend boldness in one place: the fluted glass over the blurred gradient. Everything else is quiet, thin and spacious.
- Glass is a system with three layers (section 4), used consistently. It is not a decoration sprinkled on cards.
- One orchestrated entrance on page load, motion that answers user actions, and nothing else.

**Review against the brief (done once, recorded here):** the first draft used a stack of identical rounded cards for the sections below the hero. That reads as a generic SaaS kit, so sections now differ in shape: a horizontal stepped flow, one wide glass band with a split layout, and a single pricing glass panel.

---

## 3. Color and contrast rules

```css
:root {
  --sky: #0593C6;
  --white: #FCFFFF;
  --pink: #D83995;
  --maroon-700: #5E1B1A;
  --maroon-900: #2E0A0E;
  --deep-blue: #0A4E8A;
  --ember: #F0705A;

  --text: var(--white);
  --text-soft: rgba(252, 255, 255, 0.80);
  --text-faint: rgba(252, 255, 255, 0.62);   /* large text or icons only */

  --glass-tint: rgba(255, 255, 255, 0.14);
  --glass-tint-strong: rgba(255, 255, 255, 0.22);
  --glass-edge: rgba(255, 255, 255, 0.30);
  --glass-shadow: 0 24px 60px rgba(46, 10, 14, 0.30);
}
```

Measured contrast to respect:
- White on `--sky` is about 3.5:1. It passes for large text only (24 px and up, or 19 px bold). Never put body-size text straight on a sky-blue area. Put a scrim under it (section 4, layer C).
- `--pink` on white is about 4.2:1. Use pink for large text, icons and fills only, never for small text on white.
- White on `--maroon-700` and `--maroon-900` passes comfortably.
- All text smaller than 24 px must reach 4.5:1 against what is actually behind it. Check it in the screenshots, because the glass picks up whatever colour lies underneath.

Gradient recipe for the hero scene (derived colours, tweak by eye against the reference):

```css
.scene {
  background:
    radial-gradient(38% 50% at 24% 32%, var(--sky) 0%, transparent 70%),
    radial-gradient(34% 46% at 74% 22%, #1bb3e4 0%, transparent 70%),
    radial-gradient(36% 48% at 46% 80%, var(--pink) 0%, transparent 72%),
    radial-gradient(26% 34% at 36% 62%, var(--ember) 0%, transparent 70%),
    linear-gradient(160deg, #0593C6 0%, #0B6A9A 48%, #351236 100%);
  filter: blur(36px) saturate(1.15);
  transform: scale(1.15);           /* hides blur edges */
}
```

Add a soft dark figure in the centre-right of the scene (a vertical rounded shape, `--deep-blue`, `filter: blur(44px)`, opacity .65) as in the reference. If the owner later supplies a photo, use it instead as `.scene` with `background-size: cover` and the same blur and the same overlays.

---

## 4. The glass system (the part that must match the reference)

**Layer A, fluted glass over the whole hero.** Vertical reeded stripes across the entire scene. Two stacked overlays:

```css
.flutes-blur {                      /* alternate bands are blurred, like reeded glass */
  position: absolute; inset: 0; z-index: 2; pointer-events: none;
  backdrop-filter: blur(7px) saturate(1.2);
  -webkit-backdrop-filter: blur(7px) saturate(1.2);
  -webkit-mask-image: repeating-linear-gradient(90deg, #000 0 5px, transparent 5px 10px);
          mask-image: repeating-linear-gradient(90deg, #000 0 5px, transparent 5px 10px);
}
.flutes-light {                     /* each flute catches light on one side */
  position: absolute; inset: 0; z-index: 3; pointer-events: none;
  background: repeating-linear-gradient(90deg,
    rgba(255,255,255,0.18) 0px,
    rgba(255,255,255,0.04) 5px,
    rgba(0,0,0,0.10) 10px);
  mix-blend-mode: soft-light;
}
@media (max-width: 640px) {         /* narrower flutes on phones */
  .flutes-blur { -webkit-mask-image: repeating-linear-gradient(90deg,#000 0 3px,transparent 3px 6px);
                         mask-image: repeating-linear-gradient(90deg,#000 0 3px,transparent 3px 6px); }
  .flutes-light { background-size: 6px 100%; }
}
```

The stripes sit above the scene and below all content. Do not apply them to text.

**Layer B, frosted glass surfaces** (nav pill, hero panel, task cards, buttons, below-hero panels):

```css
.glass {
  background: linear-gradient(180deg, var(--glass-tint-strong), var(--glass-tint));
  border: 1px solid var(--glass-edge);
  backdrop-filter: blur(22px) saturate(1.5);
  -webkit-backdrop-filter: blur(22px) saturate(1.5);
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.38), var(--glass-shadow);
}
```

Radii follow hierarchy, not one value everywhere: nav pill and buttons `999px`, hero panel `28px`, task cards inside it `18px`, below-hero panels `32px`.

**Layer C, scrim for legibility.** Any glass surface that holds text under 24 px gets a darkening underlay so the text reaches 4.5:1:

```css
.glass--text { background-color: rgba(6, 40, 74, 0.28); }  /* in addition to .glass */
```

**Fallback.** Wrap Layer A and B blur in `@supports (backdrop-filter: blur(1px))`. Without support, use solid `rgba(20, 30, 70, 0.55)` surfaces and drop the flutes. The page must still read well.

---

## 5. Typography

| Role | Size | Weight | Tracking | Line height |
| --- | --- | --- | --- | --- |
| Hero headline | `clamp(3rem, 8.2vw, 7rem)` | 300 | -0.025em | 1.02 |
| Section heading | `clamp(2rem, 4.2vw, 3.5rem)` | 300 | -0.02em | 1.08 |
| Panel title | 1.125rem | 500 | 0 | 1.3 |
| Body | 1.0625rem | 400 | 0 | 1.6 |
| Small / meta | 0.875rem | 400 | 0.01em | 1.45 |
| Button | 0.9375rem | 500 | 0 | 1 |

Rules: sentence case everywhere, no all-caps labels, no tracked-out eyebrows above headings, no monospace labels. Line length under 65 characters. The headline is set in a single weight and colour; do not accent one word. Use `font-variant-numeric: tabular-nums` for times and counts.

---

## 6. Hero specification

Container: `min-height: 100svh; position: relative; overflow: hidden; padding: clamp(16px, 2.4vw, 32px);`. Stacking order: `.scene` (z 0), `.flutes-blur` (2), `.flutes-light` (3), content (10).

**Logo, top-left.** The H1Bot symbol and wordmark from `packages/core/src/branding/` (use `h1bot-symbol.svg` and the light wordmark). Inline the SVG, sized about 28 px tall, white.

**Nav pill, top-centre.** `.glass`, radius 999px, padding 6px. Items: Home, Product, How it works, Pricing (text 0.9375rem). The active item has a small hot-pink dot before it and a stronger tint behind it. Hover or focus raises the tint. Collapses into the menu button below 900 px.

**Top-right controls.** A round white button (44 px) with a person icon that links to sign in, and a round `.glass` menu button (44 px, two-line icon) that opens a full-screen glass sheet with the same links.

**Live tasks panel, top-right below the controls.** `.glass .glass--text`, width `min(360px, 28vw)`, radius 28px, padding 16px. A short handle bar at the top (as in the reference). Header row: a small computer icon and "This computer", with "Running" at the right. Two task cards (`.glass`, radius 18px) separated by 12px:

- Card 1: title "Nightly test run", state "Recovered after restart", two small rows: Started 02:00 and Resumed 02:14.
- Card 2: title "Update dependencies", state "Waiting for your approval", row: Wants to run `npm install`, and a white pill button "Approve" with a ghost "Reject".

State is shown by a small icon and text, not by colour alone. This panel is a static illustration: label it with a visually hidden "Example" for screen readers and do not show any invented metrics.

**Headline block, bottom-left.** Headline: "AI agents that / keep working." (two lines). Under it, one paragraph, max 44ch, `--text-soft`:

> H1Bot runs your agents on your own computer, with your own model key. Tasks survive restarts, ask before risky steps, and pick up where they left off.

**CTAs, bottom-right.** A white pill "Start free trial" (white fill, dark-blue text `#06284A`, 52 px tall, with a small inline-SVG arrow-up-right icon) and a text link "See how it works" with the same icon. The pill is the single brightest object on the page.

**Feature strip, bottom edge.** A 1px hairline across the full width, with the first 18% of it in `--pink` (the reference's accent segment). Five equal columns, each with a 20px icon in a small glass square, a one-line title, and a short descriptor:

1. Runs on your computer: your files stay with you.
2. Your own model key: you pay your provider directly.
3. Survives restarts: tasks resume from a saved state.
4. Asks before risky steps: you approve what matters.
5. Clear history: every step is logged.

Column 1 is full brightness; the others sit at `--text-soft` and brighten on hover or focus. On screens under 900 px the strip becomes a horizontally scrollable row (scroll-snap), under 560 px a two-column grid.

---

## 7. Below the hero (maroon section)

Page background from here down: `linear-gradient(180deg, #5E1B1A 0%, #2E0A0E 100%)`, with two large blurred blobs (one `--sky` at 18% opacity, one `--pink` at 22%) placed behind the glass panels so the glass has something to refract. No flutes below the hero.

1. **How it works** (a real sequence, so numbers are allowed). A horizontal flow of four steps joined by a thin line: Describe a goal, Agent works on your computer, Risky steps wait for you, Restart and it resumes. Steps are left-aligned text on `.glass .glass--text` pills of different widths. No icons in circles.
2. **Built to recover** (one wide glass band, split layout). Left: a heading and two short paragraphs about saved state and recovery. Right: a small timeline inside the glass: Started, Computer restarted, Resumed from last checkpoint, Completed. Be honest: add one sentence that the computer must be on for work to continue.
3. **Free trial and plans** (one centred glass panel, radius 32px). Left: "7 days free, up to 10 bots." Right: the paid plan name, prices and limits read from `docs/PRICING_INPUTS.md`, with a white pill "Start free trial". Under it, a one-line note that you use your own model API key.
4. **Footer.** Logo, links (Product, How it works, Pricing, Docs, Sign in), a line "Built on the open-source OpenCode project" linking to the upstream attribution, and a copyright line.

Copy rules: plain verbs, active voice, the same name for the same action everywhere ("Start free trial" always), no hype words, no claims you cannot back.

---

## 8. Motion

- One orchestrated load sequence in the hero only: scene fades in (600 ms), flutes appear (400 ms), nav pill, panel, headline and CTAs follow with 80 ms stagger, 500 ms each, `cubic-bezier(.2,.7,.2,1)`.
- The scene drifts very slowly: each gradient layer translates 2 to 3% over 28 to 40 s, alternate, ease-in-out.
- Motion that answers actions: button press (scale .98), menu sheet open, task card "Approve" turns into "Approved" with a short checkmark draw.
- No scroll-triggered fade-up on sections, no hover lift on every card.
- `@media (prefers-reduced-motion: reduce)`: remove the drift and the load sequence, keep state changes instant.

---

## 9. Responsive and acceptance checks

| Width | Must be true |
| --- | --- |
| 1440 | Matches the reference composition: panel top-right, headline bottom-left, CTAs bottom-right, five-column strip |
| 1024 | Panel shrinks to 300px, headline stays 2 lines |
| 768 | Nav collapses into the menu button; panel moves below the logo row, full width max 420px; strip scrolls |
| 390 | Single column; headline 3rem; CTAs stacked and full width; panel below the headline; flutes narrower; no horizontal page scroll |

The page is done only when all of these hold:
- [ ] Flutes are clearly visible over the scene and never cover or blur text.
- [ ] All text under 24px reaches 4.5:1 on the screenshot.
- [ ] Visible keyboard focus on every interactive element (2px white outline with 2px offset on glass, dark-blue outline on the white button).
- [ ] Works with `backdrop-filter` disabled.
- [ ] Reduced motion respected.
- [ ] Hero fits one screen at 1440x900 with no scrolling needed to see the CTAs.
- [ ] No prices typed by hand; the plan section matches `docs/PRICING_INPUTS.md`.
- [ ] Initial JavaScript under 150 KB gzipped and CSS under 30 KB gzipped for the landing page (without fonts); fonts self-hosted with `font-display: swap`.
- [ ] Semantic HTML: one `h1`, landmarks (`header`, `nav`, `main`, `footer`), buttons are `button`, links are `a`.

---

## 10. Do not

- Do not use cream, terracotta, acid-green or near-black backgrounds, or a broadsheet look.
- Do not add all-caps eyebrow labels, "01 / 02 / 03" markers on non-sequences, middle-dot meta strings, or text arrows like "->" in button labels (use the inline SVG icon).
- Do not accent a single word in the headline.
- Do not put identical rounded cards in a grid, use one radius for everything, or add generic grey shadows.
- Do not invent customers, testimonials, metrics or logos.
- Do not copy the reference page's brand name, copy, or imagery. Match its look, not its content.
- Do not claim the product is "production ready", "unlimited" or "always on".


---
---

# Part B: Windows app (desktop)

The same theme as the web page, applied to the H1Bot desktop window. The user sees two things in order: a glass **sign-in page**, then, once sign-in and email verification succeed and this computer is paired, the **workspace shell** laid out as in the owner's sketch.

## B1. Stack check before you build

The repo had no finished UI package when this was written, and the UI surface was an open decision (see `docs/DECISIONS.md`, Phase 8). Read that ADR first.
- The UI is React in every case (section 0b). The ADR only decides the window shell around it: Electron, Tauri, or a local web page in an app window. Use the shell the ADR names. If it names none, propose Tauri 2 (lighter on memory on an 8 GB laptop), log an ADR, and continue.
- If it chose a terminal UI, do not silently switch. Stop and tell the owner that Part B needs a graphical shell, and offer the smallest option.
- Reuse the existing local task API (`packages/protocol` task group) for data. Do not invent endpoints. Where an endpoint is missing, mock it behind one clearly named adapter file and list the gaps in your final report.

## B2. Hard rules for the desktop UI

1. **No money in the desktop app.** Never show prices or take payment. Show only the plan name, period end date, bot allowance (for example "4 of 10 bots used" from the lease) and a "Manage plan" link that opens the system browser.
2. **Keys stay out of the UI.** The model API key field is masked, is written to the Windows Credential Manager through the existing credential service, and is never echoed, logged or sent to the account server.
3. **Approvals are real.** Approve and Reject call the runtime's approval API; the buttons are not cosmetic. Show the exact operation, not a summary.
4. **Honest status.** Show when this computer was asleep or offline, when the licence lease is in its offline grace period, and when it has expired. Never imply work continued if it did not.
5. **Performance on an 8 GB laptop.** Use `backdrop-filter` on at most four large surfaces at once (nav bar, sessions panel, execution panel, one open popover). No animated blur. No flutes inside the workspace, only on the sign-in page. Virtualise long event lists.

## B3. The sign-in page (the landing page of the desktop app)

Same glass landing look as Part A, fitted to the window. Reuse `.scene`, `.flutes-blur`, `.flutes-light` and `.glass` from Part A sections 3 and 4.

```text
+------------------------------------------------------------+
| [H1 H1Bot]                                  (window buttons)|
|                                                            |
|   (blurred scene + vertical glass stripes full-window)     |
|                                                            |
|  Sign in to keep                  +---------------------+  |
|  your agents working.             | Sign in to H1Bot    |  |
|                                   | [Continue in browser]|  |
|  short paragraph                  |  steps list (3)     |  |
|                                   |  status line        |  |
|                                   +---------------------+  |
|  A 7-day free trial, up to 10 bots. Your key stays here.   |
+------------------------------------------------------------+
```

- Headline (left, weight 300, same scale rules as Part A, capped at `clamp(2.5rem, 6vw, 5rem)`): "Sign in to keep / your agents working."
- Paragraph: "Sign in opens your browser. When you come back, this computer is paired and your agents are ready."
- **Glass panel (right, 380 px, `.glass .glass--text`, radius 28px).** Title "Sign in to H1Bot". A white pill button "Continue in browser" (with the small arrow-up-right SVG). Under it a vertical list of the three steps, which is a true sequence so numbers are allowed:
  1. Sign in or create an account in your browser.
  2. Verify your email.
  3. This computer is paired with your account.

  Each step shows pending, active (sky-blue ring) or done (white check). Below the steps, one status line that always says what is happening or what to do.
- Under the headline, one line: "7-day free trial, up to 10 bots. Your model key stays on this computer."

**States of the panel** (the status line text must be exactly useful):

| State | Panel shows |
| --- | --- |
| Idle | Button enabled, steps pending |
| Waiting for browser | Button becomes "Waiting for browser" (disabled) with a small spinner; link "Open the page again"; link "Copy sign-in link"; "Cancel" |
| Email not verified | Step 2 active: "Check your inbox and select the link we sent. This page updates by itself." and "Resend email" |
| Pairing | Step 3 active: "Pairing this computer..." |
| Success | All steps done, panel reads "You're in", then the transition in B4 |
| Browser did not open | "We couldn't open your browser. Copy the link and paste it into one." |
| Sign-in timed out | "That took too long. Start again." and the button returns |
| Device limit reached | "This account already has the maximum number of computers. Remove one, then try again." and a link "Manage computers" that opens the browser |
| Trial unavailable | "A trial was already used on this account. Choose a plan to continue." and "Manage plan" |
| Offline | "You're offline. Connect to the internet to sign in for the first time." (once signed in, offline use follows the lease rules in B8) |

Return visits: if a valid lease and refresh session exist, skip this page and open the workspace directly.

## B4. The transition after verification (the single orchestrated moment)

On success: the panel reads "You're in" for 500 ms, then the flutes and the scene fade out over 400 ms while the window frame, nav bar, sessions panel and execution panel slide and fade into place with a 70 ms stagger (logo, nav bar, sessions panel, execution panel; 450 ms each, `cubic-bezier(.2,.7,.2,1)`). With reduced motion: cut straight to the workspace. This is the only large entrance animation in the app.

## B5. Workspace shell (the sketch)

Match the owner's sketch exactly: logo top-left, nav bar across the top, a tall sessions panel on the left with the profile pinned at its bottom, and one large execution panel.

```text
+--------------------------------------------------------------------+
| +--------+  +--------------------------------------------------+   |
| | logo   |  | nav bar                                          |   |
| +--------+  +--------------------------------------------------+   |
| +--------+  +--------------------------------------------------+   |
| |sessions|  |                                                  |   |
| |        |  |                                                  |   |
| |        |  |                all execution                     |   |
| |        |  |                                                  |   |
| |        |  |                                                  |   |
| |[profile]|  |                                                  |   |
| +--------+  +--------------------------------------------------+   |
+--------------------------------------------------------------------+
```

| Element | Spec |
| --- | --- |
| Window frame | Rounded outer frame, radius 28px inside the OS window, 12px gap between all panels, 12px padding around |
| Logo box | Top-left, same width as the sessions panel (288px), 56px tall, `.glass`, radius 18px; H1Bot symbol and wordmark, links to the Execution view |
| Nav bar | Top row, fills the remaining width, 56px tall, `.glass`, radius 999px; it is the window drag region, and window controls sit at its right end (use the system caption buttons where the framework allows) |
| Sessions panel | Left, 288px wide (72px collapsed under 1100px window width), full height below the logo, `.glass`, radius 24px; scrolls; profile pinned at the bottom |
| Execution panel | Fills the rest, `.glass` with a denser tint for reading (B6), radius 24px, own scroll |
| Background | `--maroon-900` base with the two blurred blobs from Part A section 7 at low opacity; static, no drift |

Window sizes: default 1280 x 800, minimum 1000 x 640. Test at 100%, 125% and 150% display scaling.

### Nav bar contents

- Left to right: **Execution** (default), **Approvals** (with a count badge when above zero), **History**, **Bots**, **Settings**. The active tab has a pink dot and a stronger tint.
- Right side, before the window buttons, three small status chips (icon plus text):
  - "This PC: running" (or "paused", "offline"), from the runtime health.
  - Model status: provider name and "connected", or "No key yet" (links to Settings).
  - Trial or plan: "5 days left" during the trial, or the plan name and period end when paid.

### Sessions panel contents

- Top: a white pill "New bot" (Ctrl+N), then a search field ("Search sessions").
- List, grouped by what needs the user first: **Needs you** (waiting for approval, needs attention), **Running**, **Recent**. Group titles are sentence case, regular weight, `--text-faint`, not tracked-out caps.
- Each session row (not a card, a plain row with a hover tint): state icon plus title (one line, ellipsised), bot name and a relative time as small text. The selected row has a stronger tint and a 3px pink bar on its left edge. State is icon plus text on hover and in the accessible name, never colour alone.
- Right-click or "..." menu: Rename, Cancel, Retry (when failed), Delete from history.
- Bottom, pinned: the **profile** button (`.glass`, radius 18px): avatar circle with initials, the account email, and a small plan line ("Free trial" or the plan name). It opens a popover (`.glass .glass--text`) with: bots used ("4 of 10 bots used"), computers ("This computer and 1 other"), "Manage plan" and "Manage computers" (both open the browser), "Sign out". Signing out never deletes local history; say so in the confirm text.

### Window chrome

Respect Windows: Ctrl+K opens a command palette (a glass dialog listing sessions and actions), Ctrl+N new bot, Ctrl+, opens Settings, F6 cycles the panels, Esc closes dialogs and popovers.

## B6. Execution panel ("all execution")

The execution panel needs to be good for reading dense, long output, so it is calmer than the hero glass: base `rgba(6, 22, 48, 0.62)` over `.glass`, 16px type, 20px padding. All text must reach 4.5:1 here.

**Header (sticky).** Task title (weight 500, 1.25rem), a state pill (icon, text), the bot name, "Attempt 2 of 3", "Started 02:00". Actions on the right: **Cancel** (while running or waiting) and **Retry** (when failed or interrupted), as ghost glass buttons; a "Details" button opens a slide-over drawer (B7) so the three-panel sketch stays intact.

**Event stream (scrolling, virtualised).** One column, max 860px, left-aligned.

| Event | Treatment |
| --- | --- |
| Your goal or reply | A glass bubble aligned left with a small "You" label |
| Agent message | Plain text, no bubble, `--text` |
| Tool call (read file, search, edit, shell) | A collapsed glass row: icon, one-line summary ("Read `package.json`"), duration; expands to show input and output. Edits show a diff; shell shows the command and its output. Code and command output use Cascadia Mono, falling back to Consolas |
| Approval needed | A glass card with a 3px `--pink` left edge. Shows the exact operation in a code block, where it would run (workspace folder), and why it needs approval. Buttons: "Approve" (white pill), "Reject" (ghost). After a decision the card collapses to "Approved at 10:07" or "Rejected at 10:07" |
| Saved progress (checkpoint) | A thin hairline across the column with a small label "Progress saved" |
| Interrupted | A full-width glass banner: "This computer restarted at 02:14. H1Bot is checking what was finished." |
| Recovered | Same banner after recovery: "Recovered after restart. Continuing from the last saved step." |
| Needs attention | A banner with a pink edge: "This run stopped after a step that may already have changed your files. Review it before continuing." Buttons "Retry" and "Cancel task" |
| Retry scheduled | One line: "Provider was busy. Trying again in 30 seconds (attempt 2 of 3)." |
| Completed | A summary glass card: result text and a link to the changed files |
| Failed | A card with the plain reason and the fix ("Your model key was rejected. Open Settings to update it.") and the buttons that fit |
| Cancelled | One line: "Cancelled by you at 10:12." |

Auto-scroll follows new events while the user is at the bottom; if they scroll up, stop following and show a "Jump to latest" pill.

**Composer (pinned to the bottom of the panel).** A `.glass .glass--text` input, 56px high, growing to 200px: placeholder "Give this bot a goal or reply". Below or inside it, three small chips that open pickers: model (provider and model name), workspace folder, and permission level (Read only, Workspace write, Restricted shell). Send is a round white button (Ctrl+Enter). While a run is active and waiting for a reply the input stays enabled; if a run cannot take input, disable it and say why in one line.

**Empty state (no sessions yet).** Centered in the execution panel, no illustration: heading "Create your first bot" and three checklist rows that tick as they are completed: "Add your model key", "Choose a workspace folder", "Describe a goal". Each row has its own button. The checklist is a true sequence, numbers allowed. The "New bot" pill in the sessions panel does the same.

## B7. Other views and components

| Component | Where | Notes |
| --- | --- | --- |
| Details drawer | Slide-over from the right of the execution panel | Task facts: state, attempts, last checkpoint, errors, files touched, run log export. Closes with Esc |
| Approvals view | Nav tab | Every pending approval across sessions, newest first, same card as in the stream; empty text: "Nothing is waiting for you." |
| History view | Nav tab | Searchable table of finished sessions: title, bot, result, finished time; opens the session in the execution panel |
| Bots view | Nav tab | A list of bots with name, workspace, permission level, last run, and the bot allowance ("4 of 10 bots used"). "New bot" opens the creation dialog |
| New bot dialog | Glass dialog, 520px | Fields: name, goal, workspace folder, permission level, model. Primary button "Create bot". If the bot limit is reached, the dialog explains it and offers "Manage plan" (opens the browser) |
| Settings view | Nav tab | Model key (provider select, masked key, "Test connection", note that it is stored in Windows Credential Manager), workspace defaults, permission defaults, approval rules, data location, "Sign out" |
| Toasts | Bottom-right, glass | Short, past tense and the same verb as the action ("Approved", "Cancelled"); errors say what to do |
| Banners | Top of the execution panel | Offline grace, lease expired, trial ended (B8) |

## B8. Licence and connectivity states in the UI

Driven by the signed lease (see `docs/AUTH_LICENSING.md`). Show each as a banner at the top of the execution panel and as the nav chip.

| State | UI |
| --- | --- |
| Trial active | Chip "5 days left"; sidebar and Bots view show bots used |
| Bot limit reached | "New bot" stays enabled but the dialog explains the limit; existing bots keep running |
| Trial ended or plan lapsed | Banner "Your trial ended. You can read your history and finish running work, but you can't start new tasks or bots." with "Manage plan". New bot and send-to-new-task are disabled with a tooltip |
| Offline, lease still valid | Banner "You're offline. H1Bot works until Nov 3, 02:10, then needs to reconnect." (show the lease expiry) |
| Lease expired | Banner "Reconnect to continue. New tasks are paused until H1Bot can check your account." Running work checkpoints; history stays readable |
| Computer woke from sleep | One-line note in each affected session: "This computer was asleep from 01:10 to 07:42." |
| Device revoked | Full-panel message with "Sign in again" |

## B9. Visual rules specific to the app

- Use the same colour tokens. Status colours are the only addition, and they always travel with an icon and text:
  - Running: `--sky`.
  - Needs you or waiting for approval: `--pink`.
  - Completed: `#5EE0B0` (derived mint).
  - Failed or needs attention: `#FF8A7A` (derived coral, a light tone that reads on dark glass).
  - Cancelled or idle: `--text-faint`.
- Radii by hierarchy: window 28, panels 24, dialogs 28, cards 18, buttons and chips 999.
- Icons: one consistent outline set (for example Lucide), 20px, 1.5px stroke.
- Text: sentence case, no all-caps labels, no tracked-out eyebrows, no monospace except code and command output.
- The execution panel and dialogs are the only places with dense text; keep the scrim from Part A layer C there.
- Windows high contrast (`forced-colors: active`): drop glass and blur, use system colours, keep borders on every panel and control.
- Focus: 2px white outline with 2px offset on glass; on the white button use a dark-blue outline.

## B10. Copy bank (reuse these exact strings)

- Primary actions: "Continue in browser", "New bot", "Create bot", "Approve", "Reject", "Cancel", "Retry", "Manage plan", "Manage computers", "Sign out".
- The same action keeps the same name everywhere. "Sign out", not "Log out" in one place and "Sign out" in another.
- Errors say what happened and how to fix it. Examples: "Your model key was rejected. Open Settings to update it." and "The workspace folder is missing. Choose another folder." Do not apologise.
- No claims like "always on", "unlimited" or "never fails".

## B11. Data and states the UI must handle (so nothing is faked)

Sessions and events come from the local task API; account, plan, bots used and lease expiry come from the cached lease; model and runtime health come from the local runtime. If a value is not available, show a clear empty or unavailable state, not a placeholder number. Any demo data used for screenshots must be behind a clearly named development flag and must not ship in a release build.

## B12. Acceptance checklist for Part B

Capture a screenshot of each of these and compare them to this spec:
- [ ] Sign-in: idle, waiting for browser, email not verified, device limit reached, offline.
- [ ] Transition into the workspace (or, with reduced motion, the cut).
- [ ] Workspace empty state with the three-step checklist.
- [ ] Running session with a tool call expanded and the composer visible.
- [ ] Approval card showing the exact command, and the collapsed "Approved" state.
- [ ] Interrupted, recovered and needs-attention banners.
- [ ] Offline-with-valid-lease banner and trial-ended banner.
- [ ] Profile popover with bots used and "Manage plan".
- [ ] 1000 x 640 minimum window (sidebar collapsed), and 125% and 150% scaling with nothing clipped.
- [ ] Keyboard only: Ctrl+K, Ctrl+N, F6, Esc, Tab order follows visual order, visible focus everywhere.
- [ ] High-contrast mode usable.
- [ ] No prices, no secrets and no hardcoded demo data in the release build; `/dev/states` is absent from the production bundle.
- [ ] Every state in B3, B6 and B8 renders from props on `/dev/states`, and component tests pass.
- [ ] Idle CPU stays low with the window open (no running animation in the workspace).

## B13. Do not (Part B)

- Do not show prices, take payment, or link anywhere except the system browser for billing.
- Do not add a fifth panel or move the profile away from the bottom of the sessions panel; the sketch is the layout.
- Do not put the fluted stripes inside the workspace.
- Do not use chat-app styling (avatars on every message, typing dots, emoji reactions). This is an execution log.
- Do not show invented metrics, fake users or sample tasks outside the clearly flagged development data.
- Do not hide approvals behind a hover or a toast; a pending approval must always be visible in the stream, the sessions panel group "Needs you", and the nav badge.

- Do not build any part of the UI as plain HTML, CSS and JS files, and do not use Next.js, Tailwind, a CSS-in-JS runtime or a ready-made component kit.
- Do not put theme values inline in JSX styles; use the tokens in `tokens.css`.
