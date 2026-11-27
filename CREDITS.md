# Third-party assets

## `lucide-react` (npm dependency)

Every icon in the shell — title bar, capsule, pane headers, browser toolbar,
the settings nav, Spotlight, the workspace rail — comes from
[lucide](https://lucide.dev).

- **Licence** — [ISC](https://lucide.dev/license)
- **Source** — https://github.com/lucide-icons/lucide

The window-caption glyphs (maximize/restore on the custom Windows 10 caption)
and the agent's filled stop square stay bespoke: they are OS geometry / a
filled state, neither of which the stroke set expresses.

## `src/renderer/assets/wallpaper-aurora.jpg`

The default Pano wallpaper: the aurora borealis over Svolvær, Lofoten, Norway.

- **Title** — *Aurora Borealis (Northern Light) over Svolvær, Lofoten, Norway*
- **Author** — Christoph Strössler
- **Licence** — [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0)
- **Source** — https://commons.wikimedia.org/wiki/File:Aurora_Borealis_(Northern_Light)_over_Svolv%C3%A6r,_Lofoten,_Norway2.jpg
- **Changes** — downscaled to 2560 px wide; no other modification.

Chosen for the dark UI that sits on top of it: the upper third is near-black so
the title bar and overlays stay legible, the aurora band gives the translucent
panes real colour to show through the tint, and the green/teal sits with the
accent palette. A brighter landscape reads better as a photograph but destroys
terminal legibility.

**ShareAlike:** CC BY-SA requires derivative works of this image to be shared
under the same terms. That applies to *modified copies of the photograph*, not to
the application that displays it — but if you crop, filter or recompress it
substantially and redistribute Pano, redistribute the modified image under
CC BY-SA 2.0 too. The attribution in this file and in the Settings window is the
attribution requirement; keep it.

Users can replace the wallpaper with any local image in
**Settings → General → Background image**.

---

## Bundled ConPTY Redistributables (`conpty.dll`, `x64/OpenConsole.exe`)

- **Project** — [Windows Terminal / ConPTY (`Microsoft.Windows.Console.ConPTY`)](https://github.com/microsoft/terminal)
- **Author** — Microsoft Corporation
- **Licence** — [MIT](https://github.com/microsoft/terminal/blob/main/LICENSE)

Bundled beside Pano so Windows 10 and Windows 11 builds receive modern VT sequences, true color, and reliable TUI mouse tracking instead of inbox `conhost` behavior.

---

## Core Open-Source Libraries

Pano is built on top of open-source software including [Electron](https://www.electronjs.org/) (MIT), [React](https://react.dev/) (MIT), [xterm.js](https://xtermjs.org/) (MIT), [node-pty](https://github.com/microsoft/node-pty) (MIT), [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) (MIT), [ssh2](https://github.com/mscdex/ssh2) (MIT), and [Zustand](https://github.com/pmndrs/zustand) (MIT).