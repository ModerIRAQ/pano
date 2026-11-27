# Pano

An AI-managed desktop workspace for Windows built with Electron, React, TypeScript, and native ConPTY terminals — tiling real PowerShell/ConPTY panes, isolated Chromium webviews, SSH/WSL remote workspaces, and autonomous AI agent orchestration on one fluid glass canvas.

- **Website:** https://pano.iqtp.top
- **Releases & Installer:** https://github.com/ModerIRAQ/pano/releases
- **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md)
- **Security Policy:** [SECURITY.md](SECURITY.md)

---

## Features

- **ConPTY Terminal Multiplexer** — Native `node-pty` (with bundled Microsoft `conpty.dll` + `OpenConsole.exe`) and `xterm.js` WebGL rendering, clean `pwsh` / Windows PowerShell sessions, full VT capability responses (`DA1`/`DA2`/`DSR`/`DECRQM`/`OSC 4/10/11/52`), find-in-pane (`Ctrl+F`), copy-on-select, copy with ANSI colors, bracketed paste, multi-line paste safety confirmation, and scrollback persistence across restarts.
- **Isolated Chromium Webviews** — Real DOM-composited `<webview>` panes (respecting CSS glass clipping, rounded corners, Spotlight, and modal z-ordering) with per-pane session partitions, address bar with search, live zoom %, find-in-page, detached DevTools, custom context menu, and `target="_blank"` pane spawning.
- **20 Pre-Seeded AI CLI Tools & Radial Agent Dial (`Ctrl+Shift+A`)** — One-click launch and batch spawning for `Claude Code`, `Antigravity`, `Devin`, `Qoder CLI`, `opencode`, `codex`, `gemini`, `cmdc`, `openclaude`, `aider`, `goose`, `amp`, `crush`, `droid`, `iflow`, `qwen`, `cline`, `kilo`, `cursor-agent`, and `copilot`.
- **Built-In AI Workspace Agent (`Ctrl+D`)** — OpenRouter-compatible streaming agent loop with 15 workspace tools, per-workspace memory, a live activity log, and two-tier destructive command protection.
- **Remote SSH & WSL Workspaces** — Pooled SFTP workspace browsing, remote terminal attach, and loopback TCP port forwarding.
- **Native Win32 N-API Addon (`win_sys.node`)** — In-process `CreateToolhelp32Snapshot`, `NtQueryInformationProcess`, `RegGetValueW`, and post-order `TerminateProcess` without spawning background `powershell.exe`, `reg.exe`, or `taskkill.exe` child processes.
- **Fluid Canvas & 4 Glass Themes** — Auto-tiling grid with Master-Stack Focus mode (`Ctrl+Shift+M`), drag-to-reorder panes and workspaces, Workspace Carousel (`Ctrl+Tab`), Spotlight command palette (`Ctrl+K`), 4 glassmorphism themes (`Smoked Obsidian`, `Frosted Crystal`, `Prismatic`, `Daylight`), optional Windows 11 Mica/Acrylic backdrop, system tray, JumpList, and Windows dictation.

---

## Prerequisites (Building from Source)

- **Windows 10** (build 1809+) or **Windows 11** (`x64`)
- **Node.js 22+**
- **Visual Studio 2022 Build Tools** (or Visual Studio 2022) with **Desktop development with C++** and a Windows 10/11 SDK

---

## Quick Start

```bash
git clone https://github.com/ModerIRAQ/pano.git
cd pano
npm run setup           # install deps (--ignore-scripts), patch + build native modules, generate icons
npm run dev             # launch Electron with Vite HMR
```

Other useful scripts:

```bash
npm test                # run 791 tests across 48 suites under Electron's ABI
npm run typecheck       # typecheck tsconfig.node.json and tsconfig.web.json
npm run build           # build main, preload, renderer, and native/win-sys into out/
npm run package         # package Windows installer via electron-builder
npm run website         # preview website/ locally at http://127.0.0.1:8085
```

### Why `npm run setup` instead of `npm install`?

1. `scripts/patch-native.mjs` patches `node-pty` before compilation (disables `SpectreMitigation` to avoid `MSB8040`, splits the `PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE` guard for Windows SDK 10.0.26100+, drops legacy `winpty`, and prefers bundled `conpty.dll`).
2. `npm run rebuild` compiles `node-pty`, `better-sqlite3`, and `native/win-sys` (`win_sys.node`, N-API v8) against Electron's ABI.
3. `npm run icons` generates the `.ico`/`.png` application icons.

---

## Architecture Overview

```text
src/
├── main/               Electron main process
│   ├── index.ts        Entry point: single-instance lock, windows, tray, shutdown
│   ├── host.ts         Workspace/pane state, AI agent dispatch, Spotlight, control routes
│   ├── ipc.ts          Typed renderer-facing IPC handlers
│   ├── window.ts       Frameless snap-eligible window + Mica/Acrylic material
│   ├── db.ts           SQLite persistence (Workspaces, ToolWindows, Settings)
│   ├── settings.ts     Settings store, PATH resolution, AI CLI catalog seeding
│   ├── pty.ts          ConPTY terminal sessions and shell resolution
│   ├── processTree.ts  Foreground program detection for pane subtitles
│   ├── winSys.ts       Loader for native/win-sys Win32 N-API addon
│   ├── browser.ts      Isolated <webview> guest management
│   ├── remote/         SSH/SFTP pools, WSL enumeration, port forwarding
│   ├── control/        Authenticated loopback HTTP control API
│   ├── updates/        HTTPS manifest + constant-time SHA-256 update verification
│   ├── plugins/        Crash-isolated utilityProcess plugin host
│   ├── policies/       Two-tier destructive command policy
│   └── ai/             OpenRouter client, tool schemas, agent loop
├── preload/            Typed contextBridge API (window.pano)
├── shared/             Domain types, IPC contract, layout math, keymaps
└── renderer/           React + Zustand + Motion + xterm.js UI
native/win-sys/         Zero-LOLBin Win32 N-API v8 C++ addon
tests/                  791 Vitest tests across 48 suites (run under Electron ABI)
```

### Ownership & Design Invariants

- **Main owns truth** for workspaces, panes, PTYs, browsers, and settings so the AI agent and control API stay authoritative regardless of renderer state.
- **Renderer owns layout geometry**, running the shared pure layout algorithm in `src/shared/layout.ts` across DOM containers.
- **Browser panes are `<webview>` elements**, never `WebContentsView`, keeping glass borders, rounded clipping, Spotlight, and dialogs intact.

---

## Loopback Control API (Dev & Scripted Automation)

In development builds (or when opted in cleanly), Pano exposes a loopback-only HTTP API (`127.0.0.1`) protected by a 32-byte CSPRNG bearer token and non-loopback `Origin` rejection:

```powershell
$env:PANO_CONTROL_TOKEN = 'devtoken_devtoken_devtoken_devtoken_devtoken_12'
$env:PANO_CONTROL_PORT  = '39503'
npx electron .

$h = @{ Authorization = "Bearer $env:PANO_CONTROL_TOKEN" }
Invoke-RestMethod http://127.0.0.1:39503/status  -Headers $h
Invoke-RestMethod http://127.0.0.1:39503/spawn  -Method Post -Headers $h `
  -ContentType 'application/json' -Body '{"type":"terminal"}'
Invoke-RestMethod http://127.0.0.1:39503/screen -Headers $h
```

---

## Keyboard Shortcuts

| Key | Action |
|---|---|
| `Ctrl+T` / `Ctrl+B` | New terminal / new browser |
| `Ctrl+K` | Spotlight command palette |
| `Ctrl+Shift+A` | Radial Agent Dial |
| `Ctrl+D` | Toggle the AI agent capsule |
| `Ctrl+Shift+E` | Show or hide the left workspace rail |
| `Ctrl+Shift+M` | Toggle Master-Stack focus / maximize pane |
| `Ctrl+F` | Find in the active pane (terminal or browser) |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous workspace carousel deck |
| `Ctrl+Shift+←↑→↓` | Move or focus panes within the canvas |
| `Ctrl+,` | Open Settings Command Deck |
| `F1` / `?` | Open Keyboard Shortcuts reference |
| `F11` | Toggle fullscreen |
| `Esc` | Cancel the agent / close the topmost overlay / abort a drag |

---

## License

Licensed under the [MIT License](LICENSE). Third-party asset and redistributable attributions are documented in [CREDITS.md](CREDITS.md).
