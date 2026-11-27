# Contributing to Pano

Thank you for your interest in contributing to **Pano**!

## Prerequisites (Windows)

- **Windows 10** (build 1809+) or **Windows 11** (x64)
- **Node.js 22+**
- **Visual Studio 2022 Build Tools** (or VS 2022) with the **Desktop development with C++** workload and Windows 10/11 SDK — required to compile `node-pty`, `better-sqlite3`, and `native/win-sys`

## Local Setup

Because `node-pty` requires Windows SDK patches before compilation, use `npm run setup` instead of a bare `npm install`:

```bash
git clone https://github.com/ModerIRAQ/pano.git
cd pano
npm run setup
```

`npm run setup` installs dependencies with `--ignore-scripts`, downloads Electron, runs `scripts/patch-native.mjs`, rebuilds native modules against Electron's ABI (plus the N-API v8 `native/win-sys` helper), and generates application icons.

## Development Workflow

```bash
npm run dev        # Start Electron + Vite HMR
npm run typecheck  # Typecheck main/preload (tsconfig.node.json) and renderer (tsconfig.web.json)
npm test           # Run Vitest under ELECTRON_RUN_AS_NODE=1
npm run build      # Build production main, preload, renderer, and native bundles
npm run package    # Package Windows installer via electron-builder
```

> **Important:** Always run tests with `npm test` (not bare `vitest run`) so native modules (`better-sqlite3`, `win_sys.node`) match Electron's ABI.

## Guidelines

- **Keep browser panes as `<webview>`**: Never replace `<webview>` with native `WebContentsView` overlays (breaks CSS glass clipping, layering, Spotlight, and modal z-order).
- **Avoid background Windows LOLBin spawns**: Do not introduce hidden `powershell.exe`, `reg.exe`, `wmic.exe`, or `taskkill.exe` child calls in `src/main/`. Use the native Win32 N-API addon in `native/win-sys/` instead.
- **Include tests**: Add or update Vitest coverage under `tests/` for new behavior or bug fixes.
- **Follow the PR checklist**: Ensure `npm run typecheck`, `npm test`, and `npm run build` all pass cleanly before submitting a Pull Request.
