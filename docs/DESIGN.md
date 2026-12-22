# vTerminal design system

A calm, cozy macOS developer tool: two quiet side panels, one clearly distinct work area, rows
that breathe, and every common action one visible click away. This page is the contract; the
tokens live in `src/renderer/styles/tokens.css` (sizes, radii, elevation, motion),
`src/renderer/theme/appearance-values.ts` (scaled type, spacing and metrics) and the theme
builder `src/shared/themes/build.ts` (colours). Components use tokens only.

## Surfaces (separation by tone, not by lines)

| surface     | token                 | where                                                     | rule                                                                                        |
| ----------- | --------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| work area   | `--color-surface`     | panes, terminals, editors, previews, the Settings content | the cleanest surface; the terminal background is the same tone                              |
| pane header | `--color-pane-header` | pane headers, the active top tab                          | a hair off the work area (35 % towards chrome)                                              |
| chrome bars | `--color-chrome`      | tab bar, title strip, status bar                          | 60 % of the way from the side panels to the work area: quiet strips, close to the work area |
| side panels | `--color-sidebar`     | workspaces sidebar, rail, explorer, the Settings nav      | ≥ 2.5 L\* (CIE) below the work area; 4 when derived                                         |
| elevated    | `--color-elevated`    | palette, popovers, menus, toasts, dialogs, setting cards  | floats on `--elevation-*`                                                                   |

- Dark themes: side panels darker than the work area. Light themes: side panels greyer (darker)
  than the white/cream work area. Same rule, one derivation (`deriveSurfaces`): a palette's own
  chrome colour becomes the side panels when it already sits 3–9 L\* below the work area
  (Catppuccin mantle, GitHub canvas-inset, Gruvbox hard …); otherwise it is stepped down to 4 L\*
  (keeping its hue). Custom and imported themes saved before `sidebar` existed get it derived on
  load (`completeTheme`); a theme may set `ui.sidebar` explicitly.
- Hairlines (`--color-border`, `inset box-shadow` so they take no layout) only where two
  near-equal tones meet: under the tab bar, above the status bar, sidebar edges, pane headers,
  between workspace blocks. Panes are the exception: they are framed (see Pane frame).
- No transparency by default; `appearance.vibrancy` still makes side panels and bars translucent.
- Tests: `tests/unit/shared/themes.test.ts` (step sizes, chrome between, hairlines visible, text
  AA on every surface incl. `sidebar`), `tests/e2e/redesign.spec.ts` (painted tones).

## Colour: restraint

- Structure is grey. Selection (`--color-selected`) and hover (`--color-hover`) are **neutral**
  steps of the text ink in every theme (`build.ts`; the user accent no longer tints them).
- The accent marks only **focus** (rings, the focused pane's frame), **state** (toggles on,
  progress bars, drop targets, the modified dot, search matches, selected text) and the **one
  primary action** of a screen with several choices. Idle icons, selected rows, section labels
  and single empty-state actions never use it.
- Workspace colours are identity: the small tile and the selected row's bar in the sidebar.
- Tests: `themes.test.ts` (selection and hover neutral and visible on the side panels).

## Rows and selection

- Lists are **flat, full-width rows** (workspaces sidebar, loose terminals, explorer, Settings
  nav, palette, search): no inset cards, hover = `--color-hover`, selected = `--color-selected`
  plus a **2 px bar at the left edge** (`inset 2px 0 0`): the workspace colour in the sidebar,
  `--color-text-faint` elsewhere. Keyboard focus adds the focus ring.
- Section labels (sidebar, Settings groups, popovers) are upper-case `xs` semibold in
  `--color-text-faint` with `--tracking-caps`; they name a list, the rows carry the content.

## Type and density

- One family (system UI). Default interface size **13 px** body (`appearance.uiFontSize`, presets
  Small 12 / Default 13 / Large 15; View › Zoom Interface). Ramp at 13 px: `--text-2xs` 12,
  `xs` 12, `sm` 12.5, `md` 13, `lg` 15, `xl` 18. **Nothing is drawn under 12 px at any size**
  (`MIN_TEXT`); secondary and tertiary text ≥ 4.5:1 on every surface.
- Three text tiers that are visibly apart: `--color-text` (content), `--color-text-muted`
  (actions, secondary), `--color-text-faint` (labels, meta, idle icons). In the vTerminal pair
  ≈ 14 / 7.5 / 5.2 : 1 on the side panels (tested).
- Numbers that update are set in `--font-mono` (usage percentages, counts in the explorer
  footer); countdowns use tabular figures.
- The status bar reads at body size (`--text-md`); small trailing marks and the pace lines in the usage popover at `xs`.
- Density (`appearance.density`): **Comfortable** (default) — rows ≈ 2.3 × text: sidebar rows
  30, tabs 32, pane headers 28, status bar 28, bars 40; **Compact** — 25 / 28 / 24 / 24 / 38.
  All metrics scale with the interface size; icons with `--ui-scale`.
- Spacing: 2 px base scale `--space-0…9` (2 4 6 8 10 12 16 20 24 32).

## Shape and elevation

- Radii: `--radius-xs` 4 (badges), `sm` 6 (icon buttons, segments), `md` 8 (rows, tabs, inputs,
  buttons), `lg` 12 (cards, popovers, toasts, palette), `xl` 14 (the Settings sheet), `pill`.
- Elevation instead of heavy borders: `--elevation-raised` (a selected segment), `--elevation-popover`
  (usage, attention list, toasts, find bars, exit bar), `--elevation-modal` (palette, Settings,
  SSH dialog). Each is a 1 px rim plus soft shadows from `--color-shadow`.
- Motion: state changes only, `--duration-fast/base`; Reduce Motion sets every duration to 0.

## Pane frame

- The pane area is a **gutter in the chrome tone** (`--color-chrome`, padding `--pane-gap` 6 px)
  holding **framed cards**: every pane is `--color-surface` inside a `--pane-frame-width` (1.5 px)
  border in `--pane-frame` (= `--color-border-strong`), radius `--pane-radius` (= `--radius-md`),
  `overflow: clip` so the header and the content follow the corners (terminal padding keeps the
  first and last cell clear of the radius). The pane header is inside the frame.
- Between two frames is the divider: an invisible `--pane-gap` wide strip (hit area still 7 px, a
  thin accent line on hover/focus) so neighbouring frames never merge into a double line.
  `SplitView.tsx` mirrors the gap as `DIVIDER`.
- The focused pane of a split turns its whole frame `--color-accent`; unfocused panes keep the
  neutral frame; a single or zoomed pane is neutral. The empty work area is framed the same way.
- Tests: `tests/unit/shared/themes.test.ts` (frame ≥ 1.3:1 on the work area and the chrome, accent
  ≥ 3:1 on both, in all 16 themes).

## Workspaces sidebar rows

- One line per workspace group: chevron, a small tile (18 px, workspace colour), the name at full
  width (ellipsis, tooltip with the path). Trailing marks only for what needs attention: the SSH
  state dot and the aggregated agent state (waiting/working). No second line, no tab count.
- `appearance.workspaceBranch` (default off) adds a compact branch + dirty mark after the name;
  the name keeps priority (the branch gives way first). The branch otherwise lives in the status
  bar and the explorer header.
- Groups are separated by a hairline and a small gap; rows run edge to edge (no cards). The
  selected tab row — or the active workspace's own row when no tab row shows — is the neutral
  selection with a 2 px bar in the workspace colour; the active workspace's name is medium weight.
- The foot: the New Terminal row and the action bar (28 px buttons, slim bar).

## Pane headers

- **A pane alone in its tab with one item has no header**: the tab names it, the framed content
  starts right under the tab bar. Its controls move to the **end of the tab bar** (`PaneActions.tsx`):
  the agent badge, the item's own controls (the Markdown Source / Preview / Side by Side switch,
  icons only there) and its "…" menu. The tab shows the unsaved dot.
- **Pane actions** sit at the end of the tab bar (or the title strip when the tab bar is at the
  bottom), before a hairline and the explorer toggle: Split Right, Split Down and — with two or
  more panes — Zoom; they act on the active pane. Below 520 px of bar (`@container tab-bar`) they
  fold into "…".
- **A header where it is needed**: in a split, with several items, for a zoomed pane, with the tab
  bar hidden, or when Settings › Appearance › Pane headers is _Always_ / _Always, compact_. It is
  slim (`--pane-header-height` 28): the title or the item tabs on the left (drag handle, double
  click zooms, right click menu), the "…" menu and close on the right (shown on the active or
  hovered pane and on keyboard focus). No split buttons are repeated there.
- `paneHeaderHidden()` (`features/tabs/tabBarShown.ts`) is the one rule both places use.

## Explorer

- Rows 28 px, indent 14 px, neutral folder and file icons (the names carry the rows), the filter a
  borderless well until used. A **footer** shows where the cursor is — crumbs below the workspace
  folder, the last one in `--color-text` — and how many items its folder holds (mono), or how
  many are selected.

## Usage popover

- Each limit window: label · bar with an **even-pace marker** (thin tick at the elapsed share of
  the window) · percent; below it one muted line "resets in … · N% under/over pace · At this
  pace: ~X% used by reset / runs out in …" (`src/shared/usage/pace.ts`, pure and unit-tested;
  windows of unknown length show no pace). Bar colour: accent while under pace, warning when over
  pace or ≥ 80 %, danger ≥ 95 %.
- The status-bar item reads like an instrument: per tool its name, per window a small key chip
  (`5h`, `7d`, mono), the percentage in mono — semibold, warning colour from 80 % or over pace,
  danger from 95 % — a 3 px meter in the same state colour, and the muted countdown
  (`5h 68 % 22 min`). A dot parts windows, a hairline parts tools. Narrow windows drop the
  countdowns, then the weekly figure, then the tool names. The token fallback uses the same item.
- Header: "updated …" (the data's own report time), Refresh (icon, re-reads the local files, no
  network), an (i) button that reveals the even-pace explanation and the privacy note on demand,
  and close. Token breakdown and models are folded under "Tokens and models". Model-specific
  windows ("Week · <model>") are not shown.

## Tabs

- **Top tab bar** (workspace tabs): chrome bar; tabs sit on its floor; the pane actions and the
  explorer toggle sit at its end (see Pane headers). Inactive tab = icon +
  title in muted text, a short hairline separator at its end (`background-image`, so drop markers
  keep `::before/::after`); no separator next to a hovered or the active tab. Hover = `--color-hover`
  fill with top radii. **Active** = filled `--color-pane-header` with a hairline rim on three
  sides, open at the bottom into the content, title in medium weight.
- End slot (24 px): the attention dot (agent working/waiting/done, bell, unread); on hover — and
  on the active tab without a dot — the close button takes the slot. Middle-click closes.
- Width 120–220 px × `--ui-scale`, ellipsis. Overflow: the strip scrolls, hidden edges fade, the
  active tab is kept in view, and an **All tabs (n)** button lists every tab (native menu).
- **Pane item tabs** (inside a pane header): the same language one size down — hairline
  separators, the shown item filled with `--color-surface` and open into the content.
- The active pane (only with a choice) turns its whole frame accent (see Pane frame).

## Actions ("more buttons")

One system, two places, all driven by the command registry (title, shortcut in the tooltip,
enabled state — no duplicate logic):

1. **Action bar** at the foot of the workspaces sidebar (`ActionBar.tsx`, `role="toolbar"`):
   Settings (gear), Command Palette (⌘ glyph), Go to File (magnifier), Find in Workspace, Saved
   Commands (play; the new-tab button's menu, shown even with none saved — SPEC §4.2), and — set
   apart at the end — Switch Between Light and Dark (`view.toggleColorScheme`). All six are
   always shown: the sidebar's minimum width grows with the interface size so they fit
   (`leftSidebarMinWidth`: 180 px stored, 201 px at the default size). The collapsed rail shows Settings and the palette. `appearance.actionBar` hides it.
2. **View toggles at the edge they toggle**: the workspaces sidebar toggle at its top, the explorer
   toggle at the end of the tab bar (or the title strip), split / zoom buttons just before it, a
   pane's menu and close in its header (or, without a header, in the tab bar), the explorer's
   tools in its header.
3. Icon buttons are 28 px (24 in rows), resting in `--color-text-faint`, `--color-text` on hover; a
   toggle that is on shows the icon in `--color-text` on a light `--color-hover` fill.

New tabs: `+` after the tabs; new terminals: the Terminals group in the sidebar.

## Settings: an app-level sheet

Settings are about the app, not a workspace: a large centred sheet over the dimmed window
(`SettingsView.tsx`, mounted by `SettingsHost.tsx` as its own chunk), never a tab.
`aria-modal` (the command registry's modal gate keeps shortcuts and menu commands off the window
behind it); focus is trapped and returns where it was; Escape closes — a shortcut being recorded
or a field being edited takes the first one; ⌘F selects the search field. Up to 1080 × 800,
always inside the window (fits the 720 × 420 minimum, scrolls inside). Its nav is a side panel
(`--color-sidebar`), its content the work-area tone with elevated cards. While a theme is
previewed the scrim clears so the window behind shows it. Deep links: `openSettings(section,
key)` scrolls to and marks a setting or panel (`data-setting` / `data-settings-panel`).
Saved layouts with the old Settings item are cleaned on load (`src/shared/state/retired.ts`).

## Keeping it coherent

- New colour → a theme token (derived in `build.ts`, listed in `tokens.ts`, tested), never a
  literal. New size → a token or a scaled metric.
- A new surface picks one of the five tones above; separation comes from the tone step first.
- A new common action → a command first, then (if it is app-level and frequent) a button in the
  action bar, or at the edge of the thing it acts on.
- Overlays: transient pickers (palette, quick open, popovers, menus) stay overlays; app-level
  places (Settings) are sheets; workspace content (files, previews, diffs, search, terminals)
  stays in tabs and panes.
- Look at it: `npm run screenshots` renders the app from fixture folders — the README images in
  `docs/images/` (`tests/e2e/readme-screenshots.spec.ts`), and fuller review sets of every
  screen, dialog and built-in theme in dark and light (`polish-screenshots.spec.ts` and the
  other `*-screenshots.spec.ts`); `VTERM_E2E_HIDDEN=1` keeps the windows invisible.
