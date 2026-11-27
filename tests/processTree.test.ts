/**
 * Process-name resolution for pane subtitles.
 *
 * Two properties matter, and the second matters as much as the first: a Node CLI
 * must not be reported as `node`, and nothing already correctly named may be
 * renamed. A heuristic that "fixed" `vim` into `my-config` would be worse than the
 * bug it replaced.
 */
import { describe, expect, it } from 'vitest'
import {
  displayName,
  selectForeground,
  shortProcessName,
  splitCommandLine,
  type ProcNode
} from '../src/main/processTree'

describe('shortProcessName', () => {
  it('strips directory and executable extension', () => {
    expect(shortProcessName('C:\\Windows\\System32\\cmd.exe')).toBe('cmd')
    expect(shortProcessName('C:/tools/my-cli.CMD')).toBe('my-cli')
  })

  it('is safe on nothing', () => {
    expect(shortProcessName('')).toBe('')
  })
})

describe('splitCommandLine', () => {
  it('splits on unquoted whitespace', () => {
    expect(splitCommandLine('node app.js --port 3000')).toEqual(['node', 'app.js', '--port', '3000'])
  })

  it('keeps a quoted path with spaces as one argument', () => {
    // The case that makes `split(' ')` wrong on nearly every real machine.
    expect(splitCommandLine('"C:\\Program Files\\node.exe" "C:\\Users\\First Last\\app.js"')).toEqual([
      'C:\\Program Files\\node.exe',
      'C:\\Users\\First Last\\app.js'
    ])
  })

  it('treats a backslash before a quote as an escape, as Windows does', () => {
    // `CommandLineToArgvW` reads `\"` as a literal quote, so the argument really is
    // `C:\tools"` and the quoted run is left unterminated. Asserting the Windows
    // rule rather than the intuitive reading: getting this wrong corrupts every
    // argument that legitimately ends in a backslash, which is every path handed
    // to `cd` or `rmdir`.
    expect(splitCommandLine('node "C:\\tools\\"')).toEqual(['node', 'C:\\tools"'])
  })

  it('returns nothing for an empty line', () => {
    expect(splitCommandLine('   ')).toEqual([])
  })
})

describe('displayName', () => {
  it('names a Node CLI after its script, not the interpreter', () => {
    // The realistic shape: an npm shim quotes both the interpreter and the script,
    // and the install prefix very often contains a space.
    const cmd =
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\First Last\\npm\\opencode\\bin\\opencode.js"'
    expect(displayName('node', cmd)).toBe('opencode')
  })

  it('accepts an extensionless script, which is what bun and pnpm shims use', () => {
    // `C:\Users\me\.bun\bin\opencode` has no extension at all. An earlier version
    // of this required a dot in the basename, so it fell back to `node` for
    // precisely the shims most people actually have installed.
    expect(displayName('node', 'node C:\\Users\\me\\.bun\\bin\\opencode')).toBe('opencode')
  })

  it('skips interpreter flags to find the script', () => {
    expect(displayName('node', 'node --experimental-strip-types --no-warnings C:\\a\\b\\tsc.js')).toBe(
      'tsc'
    )
  })

  it('reduces the npm harness to npm', () => {
    expect(displayName('node', 'node C:\\npm\\node_modules\\npm\\bin\\npm-cli.js')).toBe('npm')
  })

  it('names other interpreters from their script too', () => {
    expect(displayName('python', 'python C:\\tools\\pip\\__main__.py')).toBe('__main__')
    expect(displayName('bun', 'bun C:\\tools\\serve.mjs')).toBe('serve')
  })

  it('leaves a real program alone', () => {
    const cases = [
      ['code', '"C:\\Program Files\\Microsoft VS Code\\Code.exe" --new-window'],
      ['vim', 'vim C:\\Users\\me\\notes.md'],
      ['git', 'git commit -m "wip"']
    ] as const
    for (const [image, cmd] of cases) {
      expect(displayName(image, cmd), image).toBe(image)
    }
  })

  it('falls back to the interpreter when there is no script', () => {
    // `node -e` has no file, and guessing would be worse than saying `node`.
    expect(displayName('node', 'node -e "console.log(1)"')).toBe('node')
    expect(displayName('node', 'node')).toBe('node')
    expect(displayName('node', '')).toBe('node')
  })

  it('is safe on nothing', () => {
    expect(displayName('', 'node x.js')).toBe('')
  })

  it('does not mistake an option value for the program name', () => {
    expect(displayName('node', 'node --title="My App" -e "run()"')).toBe('node')
  })

  it('skips the value of an inline-program flag rather than naming it', () => {
    // The value here is code, not a path. Naming the pane after it would put a
    // fragment of the program into the subtitle.
    expect(displayName('node', 'node -e "require(\'opencode\')"')).toBe('node')
    expect(displayName('python', 'python -c "print(1)"')).toBe('python')
  })
})/**
 * Which descendant of a shell gets reported.
 *
 * Modelled on the shape that actually broke: running `opencode` in a pane captioned
 * it `node`, because opencode had spawned an MCP server as a `node` process deeper
 * in the tree. The rule has to pick what the user *typed*, not the deepest thing
 * underneath it.
 */
describe('choosing among a shell descendants', () => {
  const SHELLS = new Set(['cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh'])
  const HELPERS = new Set(['conhost', 'openconsole', 'winpty-agent'])

  /** A synthetic process: raw image name and command line, as CIM reports them. */
  type Edge = [pid: number, image: string, cmd: string, parentPid: number]

  /**
   * Mirror of the selection in `foregroundProcessName`.
   *
   * Reimplemented rather than exported so the *rule* is what is under test, and so
   * a change to the walk has to be made deliberately in two places. Two details are
   * load-bearing and easy to get wrong:
   *
   *  - names are shortened before comparison, exactly as `loadSnapshot` does when
   *    parsing the real table. Skipping `conhost` requires matching `conhost`, not
   *    `conhost.exe`.
   *  - the walk is breadth-first and the *shallowest* survivor wins, so nested
   *    shells are descended through while a program's own children are not
   *    preferred over it.
   */
  /**
   * Build a `ProcNode` table from the synthetic edges and hand it to the real
   * `selectForeground`.
   *
   * It calls the production function rather than restating the rule: an earlier
   * version of this file reimplemented the walk, and so passed unchanged even with
   * the tie-break deliberately inverted in `processTree.ts`. A test that restates the
   * thing it is testing proves nothing about it.
   *
   * Names are shortened here because that is what `loadSnapshot` does when parsing
   * the real process table — skipping `conhost` requires matching `conhost`, not
   * `conhost.exe`.
   */
function resolve(rootPid: number, edges: Edge[]): string {
    const nodes = new Map<number, ProcNode>()
    // The root is the pane's shell. It is in the real table because it is a
    // running process, and `selectForeground` starts the walk from it — but it is
    // never *reported*, because a shell is what it is walking past.
    nodes.set(rootPid, { pid: rootPid, parent: 0, name: 'cmd', cmd: 'cmd.exe' })
    for (const [pid, image, cmd, parentPid] of edges) {
      nodes.set(pid, { pid, parent: parentPid, name: shortProcessName(image), cmd })
    }
    return selectForeground(nodes, rootPid)
  }
  const SHELL_PID = 1

  it('reports the program the user typed, not a helper it spawned', () => {
    // cmd -> conhost, opencode -> opencode server -> node (MCP server)
    const edges: Edge[] = [
      [10, 'conhost.exe', '', SHELL_PID],
      [11, 'opencode.exe', '"C:\\Users\\me\\.bun\\bin\\opencode.exe"', SHELL_PID],
      [12, 'opencode.exe', '"C:\\Users\\me\\opencode-ai\\bin\\opencode.exe"', 11],
      [13, 'node.exe', 'node C:\\mcp\\server\\index.js', 12]
    ]
    expect(resolve(SHELL_PID, edges)).toBe('opencode')
  })

  it('descends through a nested shell to reach the program', () => {
    const edges: Edge[] = [
      [20, 'conhost.exe', '', SHELL_PID],
      [21, 'powershell.exe', 'powershell.exe -NoLogo', SHELL_PID],
      [22, 'claude.exe', '"C:\\Users\\me\\.local\\bin\\claude.exe"', 21]
    ]
    expect(resolve(SHELL_PID, edges)).toBe('claude')
  })

  it('reports a bare command directly under the shell', () => {
    const edges: Edge[] = [
      [30, 'conhost.exe', '', SHELL_PID],
      [31, 'ping.exe', 'ping example.com -n 4', SHELL_PID]
    ]
    expect(resolve(SHELL_PID, edges)).toBe('ping')
  })

  it('names a Node tool after its script, not after node', () => {
    // A `.cmd` shim is not its own process, so the shell's child is node itself.
    const edges: Edge[] = [
      [40, 'node.exe', 'node C:\\Users\\me\\npm\\opencode\\bin\\opencode.js', SHELL_PID]
    ]
    expect(resolve(SHELL_PID, edges)).toBe('opencode')
  })

  it('reports a dev server, not the bundler it supervises', () => {
    // `npm run dev` -> node -> node (the bundler watching files)
    const edges: Edge[] = [
      [50, 'node.exe', 'node C:\\npm\\node_modules\\npm\\bin\\npm-cli.js run dev', SHELL_PID],
      [51, 'node.exe', 'node C:\\proj\\node_modules\\vite\\bin\\vite.js', 50]
    ]
    expect(resolve(SHELL_PID, edges)).toBe('npm')
  })

  it('reports nothing for an idle shell', () => {
    const edges: Edge[] = [[60, 'conhost.exe', '', SHELL_PID]]
    expect(resolve(SHELL_PID, edges)).toBe('')
  })
})

