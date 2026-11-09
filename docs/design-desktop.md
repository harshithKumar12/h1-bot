# H1bot desktop: design spec v2 (landing hero theme)

Place this file in `h1bot-desktop-v2`. It replaces `docs/design-desktop.md`, the dark maroon theme, and any earlier "flat light" proposal. If it conflicts with anything older, this file wins.

**Style target:** the landing hero image the founder provided. Save it in the repo as `assets/brand/theme-reference.png` and look at it before styling. Take its style: a blue gradient with a soft warm blur, fine vertical ribs ("flutes") over the whole background, frosted glass cards, white pill buttons, a translucent nav pill, light large type, thin white line icons. Do not copy its content, brand name or text.

**Layout source:** the annotated three-pane reference (a Grok Bot style app). Take its structure only, not its look.

---

## 1. Hard requirements (check each one)

1. **Theme is the landing hero look** (section 3): blue gradient, soft warm blur, vertical flutes, frosted glass panes, white pills. No dark maroon anywhere.
2. **No fake window controls on Windows.** Native Windows caption buttons only (transparent overlay, white glyphs). macOS keeps its native traffic lights.
3. **No prefilled data.** No "Ledger", "Scout", "ada@studio.dev", no sample bots or account. Mock data lives only in tests behind an explicit flag.
4. **No model brand in the UI.** Settings says "OpenAI-compatible endpoint". Never name a model or company as a default or a recommendation.
5. **Name is exactly "H1bot"** in the title, wordmark and every label. Never "H1BOT", never "Dev".
6. **Logo comes from one file:** `assets/brand/app-icon.png`. Until it exists, show the plain text wordmark "H1bot". No "H1" tile.
7. **"Motion preview" is dev-only,** hidden unless `H1BOT_DEV_TOOLS=1`.
8. **The right panel is closed by default** and opens from a button (section 6).
9. **Text stays readable.** Body text must reach 4.5:1 contrast against the real rendered backdrop. Fix it with a stronger scrim, never by shrinking or dimming text.

## 2. Principles

- Atmosphere in the background, calm in the content. The gradient and flutes live behind the panes; text and controls sit on glass with a clear scrim.
- Big light headings, small quiet UI text.
- Status shows where it matters (bot row, thread), not in a top bar of pills.
- Honest empty states. Never fill a gap with fake content.

## 3. Theme

### Background (one layer behind everything, static)
1. **Base gradient**, left to right: deep sky `#0A5FB0` to sky `#0F8AD6` to light sky `#3FB4EA`.
2. **Warm blur:** two or three large blurred radial blobs (pink `#FF7DA6`, coral `#FF9A78`, violet `#3B3FB0`) at about 35 to 55% opacity, placed toward the lower middle and right edge, never behind the thread text area.
3. **Flutes:** a vertical ribbed overlay across the whole window, for example `repeating-linear-gradient(90deg, rgba(255,255,255,0.07) 0 2px, rgba(255,255,255,0) 2px 14px)` with a faint dark twin line at 3% to give depth.
4. Nothing animates by default.

Use values from `packages/design-tokens` (the landing page) wherever a token exists. The values here are fallbacks estimated from the reference image.

### Glass panes (sidebar, thread, work panel, cards, menus)
- Fill `rgba(255,255,255,0.14)`, `backdrop-filter: blur(24px) saturate(140%)`, border `1px solid rgba(255,255,255,0.22)`.
- **Reading scrim:** the thread and the work panel add `rgba(6,38,92,0.40)` under the glass so white text stays at 4.5:1 or better.
- Panes float 12 px inside the window with 16 px gaps. Radius 24 for panes, 20 for cards, 18 for bubbles, full for pills and avatars.
- Float shadow: `0 10px 40px rgba(5,30,80,0.25)`. Nothing else casts a shadow.

### Color roles
| Role | Value |
|---|---|
| Text | `#FFFFFF` |
| Text soft | `rgba(255,255,255,0.72)` |
| Text faint | `rgba(255,255,255,0.50)` |
| Ink (text on white buttons) | `#0B2A4A` |
| Primary button | white fill, ink text, full pill |
| Secondary button | glass fill, white text, hairline border, full pill |
| User bubble | white fill, ink text |
| Bot bubble | glass fill, white text |
| Active or online dot | `#6EE7A0` |
| Warning (approval) | tint `rgba(255,210,122,0.18)`, text `#FFD27A` |
| Danger | `#FF8A8A` |

### Type
Landing font token, then `Manrope`, `Segoe UI Variable`, system-ui. Headings are light (weight 300 to 400) and large: 28 to 44 on empty and signed-out screens, 20 for pane titles. UI text 13 to 14 at weight 400, labels at 500. Thin white line icons, 1.5 px stroke.

### Motion and performance
- Panel slide 220 ms ease-out; hovers 120 ms. Respect reduced motion.
- At most three `backdrop-filter` layers visible at once (sidebar, thread, work panel), blur 24 px maximum. Menus and popovers use a solid translucent fill without blur.
- Provide a solid-color fallback when `prefers-reduced-transparency` is set or when GPU acceleration is off. Check scrolling stays smooth with a long thread.

## 4. Window
- Minimum 960 x 640, default 1280 x 800.
- Windows: hidden title bar with native caption buttons top right, transparent overlay with white glyphs. The top strip of the thread pane is the drag region.
- macOS: native traffic lights top left of the sidebar.
- The shell and preload own window creation. The renderer reads the platform and leaves room for the controls.

## 5. Layout
```
 (gradient + flutes background)
 +--------------+  +------------------------------+  +--------------------+
 | icon H1bot [+]| | Bot name  status  [panel][..]|  | (Automation|Browser|
 | [Search]      | |------------------------------|  |  Review|Terminal)  |
 | Bot A    2m . | |                              |  |--------------------|
 | Bot B    1h   | |      execution thread        |  |  tab content       |
 | Bot C    Tue  | |                              |  |                    |
 | Plugins       | | [+] Message Bot A      [send]|  |                    |
 | [A] name   v  | +------------------------------+  +--------------------+
 +--------------+
```
Left pane 280 px. Thread fills the rest (minimum 420 px). Work panel 380 px, resizable 320 to 560. When it is closed the thread takes the full width.

### Left pane
1. Top: icon and "H1bot" wordmark, a "+" new-bot icon button (Ctrl+N), then a glass search field (Ctrl+K).
2. Flat bot list sorted by latest activity. Row: initial-letter glass circle, name, one-line last activity, time. Amber dot with "Needs approval" as the preview means the bot is waiting. A green dot means running. A white dot means unread. "Read-only" label for bots over the plan limit.
3. Bottom: "Plugins" row, then profile row (initial circle, name, plan). Its menu opens upward: account, plan and billing, settings, sign out.
4. Plan and trial status lives only here. A slim glass banner appears on top of the thread only when the trial has 3 days or fewer left, or the plan has expired.

### Thread pane
1. Header: initial circle, bot name, one-line status ("Working", "Waiting for approval", "Idle"), then on the right the panel toggle and a "..." menu (edit bot, standing instructions, delete). Under it in faint text: workspace folder and permission level.
2. Messages: user in white bubbles on the right, bot in glass bubbles on the left, centered time stamps, file chips.
3. Task card inline: goal, collapsible todo list with step states, step counter.
4. Approval card inline: warning tint glass, the action in a mono block, where it runs, why it needs approval, then **Approve** (white pill) and **Reject** (glass pill).
5. Composer at the bottom: glass pill with "+" attach, input "Message {bot name}", send button. Ctrl+Enter sends. No model, folder or permission chips here; those live in bot settings.
6. "Jump to latest" appears only when scrolled up.

## 6. Work panel
**Opening:** a panel-icon button in the thread header (tooltip "Show work") and **Ctrl+J**. Closed by default. It never opens by itself; when a bot starts using the browser or terminal, a small green dot appears on the toggle. At 1100 px and wider the panel pushes the thread; below that it overlays. Esc returns focus to the composer and does not close the panel.

**Tabs:** one translucent nav pill (like the reference's top nav) with exactly four items in this order: Automation, Browser, Review, Terminal. The active item has a lighter fill and a green dot. Arrow keys move between tabs. The last tab used is remembered.

| Tab | Shows | Data source | Empty state |
|---|---|---|---|
| **Automation** | Routines as schedule cards (name, days, start and end times, a small chip for status), then triggers, workflows, and connected integrations (MCP servers) | Automation routes of the runtime server | "No routines yet" with a "Create routine" pill (disabled with a plan hint if the plan lacks automation) |
| **Browser** | The bot's browser session: address (read only), latest screenshot in a rounded frame, step list | Browser tool events, when a driver exists | "No browser session yet" |
| **Review** | Files the bot changed, a diff per file, the checkpoint list, a Revert button per checkpoint, and an "All files" toggle for the workspace tree | Checkpoint snapshots and a read-only workspace route | "No changes to review" |
| **Terminal** | Commands the bot ran with output, exit code and time; read only | Shell tool events | "No commands yet" |

If a data route is missing, show the empty state and record the missing route in `docs/PROGRESS.md`. Never show sample content. Revert always asks for confirmation and states what it will undo.

## 7. States
| State | Screen |
|---|---|
| Signed out | Full hero, like the reference: big light heading "Your agents. Your keys. Your machine." left aligned over the gradient, one short line under it, a white pill "Continue in browser" and a text link "Enter a code". A thin strip at the bottom with four small items separated by hairlines (Local-first, Bring your own key, Resumes after a crash, Asks before it acts). No panes. |
| Pairing | Glass card: code entry or "Waiting for the browser", with Cancel. |
| First run | Sidebar empty. Thread shows a big light heading "Create your first bot" and one white pill. |
| Service unreachable | Blocking glass card: "Can't reach the local H1bot service", Retry, Export diagnostics. Never falls back to mock data. |
| Read-only bot | Read-only label on the row; composer replaced by "This bot is read-only on your current plan" and an upgrade pill. |
| Expired plan | Slim banner plus the read-only rule. History stays visible. |

## 8. Components
- **Primary:** white pill, ink text, 38 px high. **Secondary:** glass pill, white text. **Icon button:** 34 px circle, hover brightens the glass.
- **Inputs:** glass pill or rounded 14, white text, 2 px white focus ring.
- **Chips:** small glass pills (status, duration). **Nav pill:** section 6.
- **Menus and popovers:** solid translucent navy `rgba(8,44,98,0.92)`, hairline border, float shadow, no blur.
- **Focus:** 2 px white ring with a faint dark outer ring on everything focusable. F6 cycles sidebar, thread, work panel.

## 9. Settings
- **Model:** "OpenAI-compatible endpoint" with base URL, model name, API key (write only, shows "Saved" with Replace), and Test connection. No presets, no brand names, no recommendations.
- **Permissions:** default permission level and workspace folder rules.
- **Account:** email, plan, devices, sign out.
- **About:** version, and the channel label (only place a channel may appear).

## 10. Content rules
Sentence case, short plain labels, no exclamation marks, no emoji. Never mention a model company or product anywhere in the UI.

## 11. Differences from the Grok Bot reference
- Initial-letter glass circles instead of mascot avatars.
- Landing hero look (gradient, flutes, glass) instead of its plain white style.
- The work panel is closed by default with four tabs, not an always-on screen view.
- Approval state shows on the bot row and in the thread.
- No microphone button for now.

## 12. Screenshot checklist (review before merging)
Signed out hero, pairing, first run, one bot with a running task, approval card, panel closed, panel open on each of the four tabs, settings (model), service unreachable, expired plan with a read-only bot, a long thread (scroll smoothness and contrast).
Confirm in every shot: gradient and flutes visible, no maroon, no fake window dots on Windows, no sample names, no model brand, wordmark reads "H1bot", body text readable.