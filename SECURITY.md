# Security Policy

## Supported Versions

| Version | Supported |
|---|---|
| `0.2.x` | Yes |
| `< 0.2.0` | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report security issues privately through GitHub Security Advisories:
- **https://github.com/ModerIRAQ/pano/security/advisories/new**

Please include:
- A clear description of the vulnerability and potential impact
- Steps to reproduce or a minimal proof of concept
- Any affected versions or configuration prerequisites

You can expect an acknowledgment within 72 hours and a coordinated fix before public disclosure.

## Security Architecture

- **Renderer isolation**: `contextIsolation: true`, `nodeIntegration: false`, strict CSP, and a narrow typed bridge in `src/preload/index.ts`.
- **Browser guest isolation**: Web panes use isolated `<webview>` session partitions and a deny-by-default permission policy.
- **Credential protection**: API keys and SSH/remote secrets are encrypted using Chromium/OS `safeStorage` (DPAPI on Windows) and never sent back in plaintext across IPC.
- **Command policy**: Two-tier enforcement in `src/main/policies/commandPolicy.ts` unconditionally denies catastrophic commands and requires user confirmation for risky actions.
- **Loopback control API**: Binds strictly to `127.0.0.1`, rejects non-loopback `Origin` headers before checking auth, uses a 32-byte CSPRNG bearer token compared in constant time, and is disabled in packaged releases unless explicitly opted in.
- **Update verification**: Updates are fetched only from the allow-listed HTTPS host (`pano.iqtp.top`) and verified in constant time against a SHA-256 digest before launching the installer.
