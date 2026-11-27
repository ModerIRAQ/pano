# Changelog

## [0.1.5] - 2026-11-13

### 🎨 UI & Workspace Experience
- Add remote SSH/WSL workspaces with server picker and port forwarding (`605586c`)

### 🐛 Bug Fixes & Refinements
- Limit native rebuild to node-pty and better-sqlite3 (`8b40922`)
- Overhaul mobile responsiveness and add hamburger nav (`10c7551`)

**Full Changelog**: https://github.com/ModerIRAQ/pano/compare/v0.1.3...v0.1.5


## [0.0.19] - 2026-11-05

### 🤖 AI Agents & Built-in Tools
- Add Devin CLI built-in tool, pane formal name resolution, and workspace drag-reorder (`17f234e`)
- Add Antigravity CLI tool, refine terminal pane insets, and improve workspace delete confirmation (`57b09a2`)
- Refine agent visibility, title bar reveal, and workspace creation (`a35e448`)
- Add Qoder CLI support and improve workspace focus management (`9a0c45c`)
- Add Claude Code with official Anthropic icon as top built-in tool (`ec1149b`)

### 🚀 Features & Capabilities
- Remove ExecutionPolicy bypass from PowerShell command arguments for improved security (`58841f0`)
- Enhance update process with cancellation support and UI improvements (`c0877a7`)

### 🎨 UI & Workspace Experience
- Default to pwsh with inline predictions, multi-threaded updates, and workspace hub polish (`413f5c8`)
- Update glass effect styles in tokens.css for improved UI aesthetics (`aeed257`)
- Overhaul empty workspace into mission control hub with per-workspace auto-seeding (`fb4dc48`)

### 🐛 Bug Fixes & Refinements
- Center showcase on mobile and fix scroll animation triggering (`81bea86`)
- Remove local 1.0 override in deploy-to-vps job (`ab4aea1`)
- Standardize pre-1.0 beta semver to 0.0.x across workflow, installer, and website (`c7d503a`)

### ⚙️ Performance & Internal Systems
- Fix PowerShell manifest JSON generation and inline release deploy (`33660e7`)
- Streamline build-release workflow by removing redundant artifact uploads and enhancing smoke test steps (`75ec613`)
- Clean up test marker comment (`4c060b6`)
- Test isolated website deployment workflow (`57e6a1b`)
- Decouple website deployment from desktop app build and release (`87435a4`)

**Full Changelog**: https://github.com/ModerIRAQ/pano/compare/v1.0.7...v0.0.19
