# AGENTS.md

Knowledge base for AI coding agents working on **Pano** in this repository. Read
this before changing code, building, or running the app.

---

## 1. Architecture & Platform Primitives

- Terminal VT: `@xterm/xterm` + addons (fit, search, serialize, unicode11, web-links).
- PTY host: `node-pty` (patched via `scripts/patch-native.mjs`).
- Win32 system helper: `native/win-sys/` (`win_sys.node`, N-API v8) for snapshot process discovery, `NtQueryInformationProcess` command lines, `RegGetValueW` PATH lookups, and post-order process-tree termination (no hidden `powershell.exe`, `reg.exe`, or `taskkill.exe` spawns).
- Browser host: DOM `<webview>` elements with Chromium sessions.
- Window styling: CSS glass materials, `setBackgroundMaterial`, OS captions.
- Persistence: `better-sqlite3` (`Workspaces`, `ToolWindows`, `Settings` schema).

**Containment rule:**
Browser panes MUST be DOM `<webview>` elements, NEVER `WebContentsView`. A `WebContentsView` is composited above the DOM by the OS and cannot be clipped, z-ordered, or styled, breaking panes, Spotlight, and dialogs.
- Never set `display: block` on `.browser-frame` (overrides flex and collapses guest to 150px default; see `electron/electron#5059`).
- Panes must not create or attach native views.
- `tests/browserContainment.test.ts` guards this.

---

## 2. Environment & Tooling

### Setup & Native Patches
```bash
npm run setup
```
Runs `npm install --ignore-scripts`, downloads Electron, applies `scripts/patch-native.mjs`, rebuilds `node-pty`, `better-sqlite3`, and `native/win-sys` (`win_sys.node`), and generates icons.
`scripts/patch-native.mjs` fixes `node-pty` upstream compile issues on modern Windows SDK / MSVC:
1. `binding.gyp`: Drops forced Spectre mitigation to avoid MSVC **MSB8040** and drops legacy `winpty`.
2. `src/win/conpty.cc`: Splits macro guard around `PFNCREATEPSEUDOCONSOLE` to compile against Windows SDK 10.0.26100+ and prefers bundled `conpty.dll`.
*Never edit `node_modules` directly.*

### Running the App on Windows
```bash
npm run dev:interactive
```
Agent tool runners run in an isolated console/session context (`WinSta0`). Running bare `npm run dev` creates an invisible HWND. `npm run dev:interactive` executes `scripts/launch-interactive.ps1` via Task Scheduler to spawn Electron onto the user's active desktop session (`WinSta0\Default`).
Before launching, terminate orphaned background processes:
```powershell
Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force
```

### Testing & Typechecking
```bash
npm test            # node scripts/test.mjs run (runs Vitest under ELECTRON_RUN_AS_NODE=1)
npm run typecheck   # tsconfig.node.json (main/preload/shared) + tsconfig.web.json (renderer/shared)
```
- Vitest MUST run with Electron's ABI (`ELECTRON_RUN_AS_NODE=1`). Do not run bare `vitest run`.
- `src/shared/layout.ts` is shared: renderer runs `computeLayout` for DOM placement; control API runs it for inspection.

---

## 3. Architecture & Ownership

- **Main process** owns workspaces, panes, terminals, browsers, and settings (outlives renderer; accessible via control API).
- **Renderer process** owns layout geometry (measured from DOM elements).

### Workspaces & Panes Lifecycle
- **Match by `workspaceUid`, never SQLite `workspaceId`**: `workspaceId` rowid is only valid post-save. In-memory `workspaceUid` is the authoritative link.
- **Render all, lay out visible**: `WorkspaceCanvas` maps `selectAllPanes` so background PTYs and `<webview>` guests stay alive. Non-selected workspace panes are parked at `OFFSCREEN_RECT` (off-canvas, not unmounted).
- **First-run landing**: A fresh install has zero workspaces (`Landing` state). The default workspace is created lazily by `Host.ensureDefaultWorkspace` on first pane creation. Deleting the last workspace returns to Landing (`ipc.ts` does not re-mint Home).
- **Workspace reordering**: Left rail reordering updates `workspaces` array order in store and persists via `window.pano.workspaces.save`. SQLite persists array order into `OrderIndex` (`db.ts`).

---

## 4. Critical Traps & Invariants

### Terminal & Console Emulation
- **Windows 10 ConPTY mouse**: Inbox ConPTY (build 10.0.19041/19045) drops VT mouse sequences on `conin`. Bundled `conpty.dll` and `OpenConsole.exe` from `Microsoft.Windows.Console.ConPTY` must be loaded by `node-pty`.
- **TUI mouse support**:
  - `terminalWantsMouse` checks both `mouseTrackingMode !== 'none'` AND `buffer.active.type === 'alternate'`.
  - Shift+Click / Shift+Drag bypasses app capture for native text selection.
  - Forward binary mouse events from xterm via `term.onBinary` in `TerminalPane.tsx`.
  - `CapResponder` (`src/main/capabilities.ts`) answers private modes and refuses SGR-Pixels (mode 1016) with `0`.
- **Cached scrollbar width in xterm**: `FitAddon` caches a fallback 15px width. `PaneFitAddon` in `TerminalPane.tsx` overrides `proposeDimensions` to derive grid size directly from container width. Pane and terminal have `padding: 0`.
- **Device-pixel terminal fill**:
  - Cell height is discrete device pixels (`char.height = ceil(charSize.height * dpr)`).
  - Terminal element is bottom-anchored (`position: absolute; inset: auto 0 0 0`) so status rows sit flush.
  - Sub-row remainder at top is filled with the TUI background sampled from DOM (`sampleTuiBackground`).
  - Output is coalesced into one `term.write` per RAF to eliminate multi-write redraw stutter.

### Keyboard & Event Routing
- **Capture phase for global chords**: xterm's hidden textarea swallows bubble `keydown`. Global dispatchers (Ctrl+Tab, find bars, modals) MUST listen with `window.addEventListener('keydown', handler, true)` and only `preventDefault` on actual matches.
- **Pastes**: Intercept paste chords in capture phase and route through `window.pano.terminal.paste`. Never pipe raw pastes directly into `term.onData`.
- **Clipboard file paths & images**:
  - In Electron 28+, resolve dropped files via `window.pano.shell.getPathForFile(file)`.
  - Windows Explorer `Ctrl+C` sets `FileNameW`/`CF_HDROP` without plain text; decode via `readClipboardFilePath()`.
  - Screenshots are written to `%TEMP%\pano\pasted-images\pasted_image_<ts>.png`.

### Layout & Animations
- **Focus rotation**: `computeLayout` puts the focus slot at index 0. Always sort visible panes via `orderVisiblePanes` (`shared/layout.ts`) before passing to layout.
- **Drops translate through workspace UIDs**: Pane drag drop targets are local to the workspace; translate local index into global `paneOrder` using workspace pane UIDs.
- **Transforms vs. Rect measurements**: `getBoundingClientRect()` includes active CSS/spring transforms; element measurement during transitions must use `offsetLeft` / `offsetWidth`.
- **Motion values**: Plain-number `useSpring(rect.x)` does not track component updates. Animate using `useMotionValue` and retarget with `animate(value, target, transition)`.

### Window Chrome & Windows 10 Fallbacks
- **Windows 10 title bar overlay**: `titleBarOverlay` is ignored on Windows 10 (`build < 22000`). When `!appInfo.nativeCaption`, renderer renders its own caption buttons. On Windows 11, OS overlay draws controls.
- **Windows 10 Mica**: Unsupported on Windows 10; `systemBackdropSupported()` gates it. Fall back to opaque `--shell-base`.
- **Window snap frame**: Main window must have `WS_THICKFRAME` (`thickFrame: true`, opaque window) to preserve Windows Aero Snap, maximize animations, and edge snapping.

### Database & IPC
- **Column aliases**: SQLite returns raw columns. `Store.loadWorkspaces` must alias all columns (`Type AS kind`, `OrderIndex AS orderIndex`). Coerce `CommandCompleted` with `!!`.
- **Orphan panes**: Skip orphan panes whose workspace is missing; never throw a foreign key error that aborts the transaction.
- **Store selectors**: Selectors creating arrays (`selectAllPanes`, `selectVisiblePanes`) must use `useShallow` to prevent infinite render loops.
- **Control server**: Event-driven reader (`socket.allowHalfOpen = true`). Send response head and body together via `socket.end(Buffer.concat(...))`. Fall back across ports 7899–7907.
- **IPC window guards**: Check `win.isDestroyed()` before calling `webContents.send()`.

### Glass Design System & Themes
- 4 glassmorphism themes (`obsidian` Smoked Obsidian default, `crystal` Frosted Crystal, `prismatic` Prismatic, `light` Daylight) defined in `src/renderer/styles/tokens.css`, with matching default wallpapers (`src/renderer/assets/wallpapers.ts`).
- Optional **Backdrop blur** toggle (`settings.blurEffect`) in Settings → Appearance with zero-overhead tinted glass fallback (`--glass-tint`, `--glass-tint-strong`).
- Tint colors are colored (indigo/emerald/cyan/violet), never neutral black/gray.

### Built-In AI CLI Tools & Radial Agent Dial
- **20 Pre-seeded AI CLI Tools** (`src/shared/agents.ts` & `src/main/settings.ts`): `Claude Code`, `Antigravity` (`agy`), `Devin` (`devin --permission-mode bypass`), `Qoder CLI` (`qodercli --yolo`), `opencode`, `codex`, `gemini`, `cmdc`, `openclaude`, `aider`, `goose`, `amp`, `crush`, `droid`, `iflow`, `qwen`, `cline`, `kilo`, `cursor-agent`, `copilot`.
- **Formal tool names** (`src/shared/toolFormalName.ts`): Pane headers strip raw CLI version noise and display canonical names + brand icons (`ToolIcon.tsx`).
- **Radial Agent Dial (`Ctrl+Shift+A`)**: `AgentDial.tsx` renders a conic-gradient segmented donut wheel for keyboard/mouse preview and 1-click agent pane launch.
- **Batch Launch Counter**: Empty-workspace launchpad (`EmptyState.tsx`) supports spawning `1..N` panes per tool click (`panesPerToolLaunch`).

---

## 5. Verification, Live Probing & Promo Video Pipeline

Before claiming work complete, run:
```bash
npm run typecheck && npm test && npm run build
```

### Probing & Capturing Running Instances
- Fresh capture: Run with `PANO_CAPTURE=1` to generate a screenshot.
- Clean isolated profile: Pass `PANO_USER_DATA_DIR=<dir>` so personal workspaces in `%APPDATA%/pano` or `%APPDATA%/pano-dev` are never touched.
- Live instance capture: Send `POST http://127.0.0.1:7899/screenshot` with `Authorization: Bearer <token>` to get `{ ok: true, png: "<base64>" }`.
- Dev control token: Located at `%APPDATA%/pano-dev/control-token.txt` (or passed via `$env:PANO_CONTROL_TOKEN` >= 32 chars).
- **Live `/eval` quirks**:
  1. `server.ts` compares `bodyRaw.length < declared.length` (`Content-Length` bytes vs UTF-16 string length). Always escape non-ASCII chars (`\uXXXX`) in JSON bodies posted to `/eval` or `/type`.
  2. In dev mode, Vite serves from `src/renderer` root — import the Zustand store via `import('/state/store.ts')` (not `/src/renderer/state/store.ts`).
  3. Secondary windows can be rendered inside `mainWindow` for `/screenshot` by navigating to `?window=settings&section=appearance` (`tools`, `ai`, etc.) or `?window=help`.
  4. When switching workspaces programmatically in `WorkspaceCanvas.tsx`, call `store.selectWorkspace(uid)` and wait `>= 600ms` for the 540ms `OUT_MS + IN_MS` slide transition to finish before capturing (do not call `commitWorkspace()` synchronously in the same tick, or the cleanup cancels the return slide).

---

## 6. Release Versioning (`0.2.x`) & Website Deployment

### App Release Pipeline (`.github/workflows/build-release.yml`)
- Triggered on push to `main`/`master` (ignoring `website/**` and docs).
- **Release `0.2.x` Auto-Increment**: Uses `VERSION_MAJOR_MINOR: '0.2'` and computes `0.2.$github.run_number` (`0.2.1`, `0.2.2`, etc.).
- Runs `node scripts/generate-release-notes.mjs <version>` to categorize commits since the previous tag, updates `CHANGELOG.md` and `release-notes.md`, builds the Inno Setup installer (`installer/Pano.iss`), signs binaries if signing secrets are configured, publishes the GitHub release, and uploads `Pano-Setup.exe` + `update-manifest.json` via repository secrets (`VPS_HOST`, `VPS_USER`, `VPS_DEST`, `VPS_DEPLOY_KEY`).
- In-app **"What's New in Pano"** modal reads structured release highlights from `src/shared/changelog.ts` and triggers once per version upgrade (`pano.version.lastSeen` in `localStorage`).

### Website (`website/`)
- **`website/`**: Bilingual (`EN`/`AR` RTL) static site with 4-theme switcher and dynamic `/download/update-manifest.json` version badge fetcher. Local preview server: `npm run website` (`http://127.0.0.1:8085`).
- Automated deployment on upstream pushes touching `website/**` runs via `.github/workflows/deploy-website.yml` using repository secrets.
