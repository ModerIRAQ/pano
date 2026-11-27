# Pano (Electron) — Roadmap

Parity target: the Avalonia Pano in `..`. Items are grouped so each phase
leaves the app in a better state than it found it. "Gap" means present in the
Avalonia build and missing or weaker here.

Status: `[x]` done · `[~]` partial · `[ ]` open

---

## Phase A — Glassmorphism everywhere

The explicit ask: **every pane is glass**, not just the shell chrome. `Pano`'s
panes float over the workspace wallpaper and ambient wash, so a translucent
pane surface reads as glass regardless of whether the OS provides Mica — the
earlier coupling to `settings.glassPanes` + `systemBackdrop` meant Windows 10
users got flat panels.

The material changed hands mid-build, and this is a change of approach, not a
retcon. Glass shipped here first as `backdrop-filter` frost; Chromium samples a
backdrop a frame behind reality while the filtered element is transformed, so a
blurred surface may never move, and all the machinery built to dodge that
constraint — a melt/condense helper, destination plates, a frozen ambient wash
— still lost to a rail pin-toggle reflow where the panes hid their blur and
showed it back. The shipped material is a **coloured translucent tint** (deep
indigo, deliberately never black). It delivers the same premium
light-through-glass read — the goal these items were always arguing for — with
no constraint: exact by definition, free per frame, and moving with its surface
because it *is* its surface. See AGENTS.md, "Glass is a colour tint, not a
blur".

- [x] **Decouple pane glass from the system material.** `--shell-base` stays
      opaque when the OS paints no material; pane surfaces are always tinted
      glass.
- [x] **Layered surfaces.** Pane body → header → inner content, each its own
      translucent tint, so depth reads as stacked glass rather than one sheet.
- [x] **Film grain.** A ~3% SVG `feTurbulence` overlay kills the banding that
      large flat tints produce on 8-bit displays, and is the single detail that
      makes the effect read as a material instead of a filter.
- [x] **Specular edge.** Gradient hairline (bright at the top, fading down) plus
      an inner top highlight, so light has a direction.
- [x] **Active-pane lift.** Brighter tint and a stronger edge on the pane the
      user is in, matching the Avalonia `.active` border treatment.
- [x] **Terminal surface is transparent.** xterm paints glyphs on the pane's
      glass rather than its own fill, so the tint reads through the shell text.

## Phase B — Terminal fit and polish

- [x] Cascadia Code ahead of Cascadia Mono in the default stack (Windows 11
      ships Code; Mono is the fallback).
- [x] Tight, consistent cell padding; no double padding between the surface and
      the pane body.
- [x] Cursor style and blink derived from the shell: block+blink for
      cmd/PowerShell, bar for POSIX shells.
- [x] Bold-as-bright, transparent background, themed selection and scrollbar.
- [x] Links underlined on hover with a pointer cursor.
- [x] `lineHeight`/`letterSpacing` tuned for legibility at 8–24 px.
- [x] Rounded corners respected by clipping the surface, not by insetting it.

## Phase C — Remaining 1:1 gaps

- [x] `Ctrl+Shift+F` as well as `Ctrl+F` for terminal search.
- [x] Keyboard focus ring on the pane itself (`focus-within`), as Avalonia had.
- [x] Header tints when the pane is active, not just the border.
- [x] Drop indicator during a pane drag, with spring motion.
- [x] Browser download interception surfaced in the pane. (This box was ticked
      before the feature existed; it became true in Phase F — Save-as dialog
      plus a completion toast.)
- [x] Empty-workspace hint pointing at Spotlight.
- [x] Pane minimum sizes clamp on very small windows rather than overlapping.

## Phase D — Robustness and reach

- [x] Agent `focus_terminal` / `unfocus` round-trip through the layout.
- [x] `close_all_tools` disposes PTYs *and* native browser views.
- [x] Terminal exits are surfaced in the header, with the exit code.
- [x] Renderer console output forwarded to the log at info level.
- [x] Control API documented and scriptable (`PANO_CONTROL_TOKEN`).
- [x] `focus_terminal` and pane focus state survive a workspace round trip.

## Phase F — Premium desktop integration

Beyond parity: the things Electron offers that the Avalonia build never had,
plus the wiring repairs they exposed.

- [x] Native toasts when unfocused — agent finished, shell error, browser crash,
      update ready; click focuses and routes to the pane or Settings.
- [x] Taskbar: agent progress bar, `flashFrame` on background completion,
      JumpList tasks in packaged builds.
- [x] Global summon shortcut (opt-in, `Ctrl+Shift+Space`) + launch at login.
- [x] Windowed geometry, maximized state and fullscreen mode restored across
      launches, clamped to connected displays.
- [x] Guest browser: right-click menu, spellcheck, Save-as downloads,
      deny-by-default permissions, popups as new panes, load-failure banner.
- [x] Pinned workspace rail with a measured left band.
- [x] Repairs: renderer command channel (the Settings button), crash toasts,
      close-to-tray quit, renderer crash auto-reload, dead design tokens,
      `data-native-caption` / `data-glass` on the element the CSS queries.
- [x] Toasts hover-pause and cap; Spotlight restores focus; reduce-motion covers
      the workspace slide, Spotlight, toasts and the rail.

## Phase E — Deliberately out of scope

- **Windows-only dictation via `System.Speech`** — implemented, but the button
  reports honestly when the platform has no recogniser.
- **Authenticode verification of updates** — CI does not code-sign, so requiring
  a signature would reject every update. The SHA-256 over an allow-listed HTTPS
  host is the actual gate.
- **A second store for pane geometry.** The renderer owns it; `computeLayout` is
  shared with the control API so an external caller sees what the user sees.

---

## Verification

`npm run typecheck && npm test && npm run build`, then a live run:

```powershell
$env:PANO_START_WINDOWED = '1'
$env:PANO_CAPTURE = 'shot.png'; $env:PANO_CAPTURE_PANES = '4'
npx electron .            # writes shot.png, then exits
```

A green suite does not prove a pane renders. Look at the PNG.