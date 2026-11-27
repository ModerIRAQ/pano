/**
 * Pane selection and lifetime.
 *
 * The invariant under test is the one that was wrong once already: a pane in
 * another workspace must stay in the tree. Rendering only the active workspace
 * unmounts the rest, and unmounting a terminal pane is what kills its PTY — so a
 * user who switched away from a running agent CLI would come back to a dead
 * shell.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  selectAllPanes,
  selectVisiblePanes,
  useStore,
  type AppState,
  type PaneView
} from '../src/renderer/state/store'
import { defaultAppSettings } from '../src/shared/types'

// The store reaches out of the page on every selection and focus commit (the
// bridges that keep main's own workspace and focus state truthful); the tests
// shim them and assert what was reported.
const setFocus = vi.fn()
;((globalThis as Record<string, unknown>).window = (globalThis as Record<string, unknown>).window ?? {}) as Record<string, unknown>
Object.assign((globalThis as Record<string, unknown>).window as Record<string, unknown>, {
  pano: {
    workspaces: {
      setSelected: vi.fn()
    },
    panes: {
      setFocus
    }
  }
})

const WS_A = 'aaaa'
const WS_B = 'bbbb'

function pane(uid: string, workspaceUid: string, kind: 'Terminal' | 'Browser' = 'Terminal'): PaneView {
  return {
    id: 0,
    workspaceUid,
    uid,
    kind,
    title: kind,
    x: 0,
    y: 0,
    width: 420,
    height: 300,
    shellName: '',
    nickname: uid.slice(0, 4),
    workingDirectory: '',
    url: '',
    startupCommand: '',
    commandCompleted: false,
    rect: null,
    isPlacing: false,
    isDragging: false,
    browserReady: false,
    url_: undefined as never,
    loading: false,
    isRunning: true,
    exitCode: null,
    foregroundProcessName: '',
    pid: 0
  } as PaneView
}

function state(): AppState {
  return {
    ...useStore.getState(),
    settings: defaultAppSettings(),
    workspaces: [
      { id: 1, uid: WS_A, name: 'A', path: 'C:\\a', backgroundImagePath: '', backgroundOpacity: 1, orderIndex: 0 },
      { id: 2, uid: WS_B, name: 'B', path: 'C:\\b', backgroundImagePath: '', backgroundOpacity: 1, orderIndex: 1 }
    ],
    panes: {
      a1: pane('a1', WS_A),
      a2: pane('a2', WS_A, 'Browser'),
      b1: pane('b1', WS_B)
    },
    paneOrder: ['a1', 'a2', 'b1'],
    selectedWorkspaceUid: WS_A,
    pendingWorkspaceUid: null,
    ready: true
  }
}

describe('selectVisiblePanes', () => {
  it('returns only the active workspace, in canvas order', () => {
    expect(selectVisiblePanes(state()).map((p) => p.uid)).toEqual(['a1', 'a2'])
  })

  it('follows the selection', () => {
    const s = { ...state(), selectedWorkspaceUid: WS_B }
    expect(selectVisiblePanes(s).map((p) => p.uid)).toEqual(['b1'])
  })

  it('is empty when no workspace is selected', () => {
    expect(selectVisiblePanes({ ...state(), selectedWorkspaceUid: '' })).toEqual([])
  })

  it('matches on uid, not rowid', () => {
    // A pane whose workspace rowid is stale or 0 must still resolve.
    const s = state()
    const broken = { ...s, panes: { ...s.panes, a1: { ...s.panes.a1, workspaceId: 999 } } }
    expect(selectVisiblePanes(broken).map((p) => p.uid)).toEqual(['a1', 'a2'])
  })

  it('drops a pane with no resolvable workspace rather than showing it everywhere', () => {
    const s = state()
    const orphan = { ...s.panes.a1, workspaceUid: undefined }
    const withOrphan = { ...s, panes: { ...s.panes, a1: orphan } }
    expect(selectVisiblePanes(withOrphan).map((p) => p.uid)).toEqual(['a2'])
  })
})

describe('selectAllPanes', () => {
  it('returns every pane in every workspace', () => {
    expect(selectAllPanes(state()).map((p) => p.uid)).toEqual(['a1', 'a2', 'b1'])
  })

  it('does not depend on which workspace is selected', () => {
    const a = selectAllPanes(state()).map((p) => p.uid)
    const b = selectAllPanes({ ...state(), selectedWorkspaceUid: WS_B }).map((p) => p.uid)
    expect(a).toEqual(b)
  })

  it('drops panes whose workspace has been removed', () => {
    const s = state()
    const orphan = { ...s.panes.b1, workspaceUid: 'gone' }
    expect(selectAllPanes({ ...s, panes: { ...s.panes, b1: orphan } }).map((p) => p.uid)).toEqual([
      'a1',
      'a2'
    ])
  })

  it('is a superset of the visible panes — the key lifetime invariant', () => {
    const s = state()
    const visible = selectVisiblePanes(s).map((p) => p.uid)
    const all = selectAllPanes(s).map((p) => p.uid)
    for (const uid of visible) expect(all).toContain(uid)
    // …and it keeps at least one pane alive elsewhere.
    expect(all.length).toBeGreaterThan(visible.length)
  })
})

describe('store: addPane is idempotent', () => {
  it('does not duplicate a pane that arrives twice', () => {
    // A pane can reach the renderer both as the return value of `panes.add` and
    // as an `add-pane` push. Two PTY sessions for one pane would double every
    // command the agent ran.
    const use = useStore.getState()
    const before = use.paneOrder.length
    const record = {
      id: 0,
      workspaceUid: WS_A,
      uid: 'dup',
      kind: 'Terminal' as const,
      title: 'Terminal',
      x: 0,
      y: 0,
      width: 420,
      height: 300,
      shellName: '',
      nickname: 'dup',
      workingDirectory: '',
      url: '',
      startupCommand: '',
      commandCompleted: false
    }
    use.addPane(record)
    const afterFirst = useStore.getState().paneOrder.length
    useStore.getState().addPane({ ...record, title: 'Terminal (renamed)' })
    expect(useStore.getState().paneOrder.length).toBe(afterFirst)
    expect(afterFirst).toBe(before + 1)
    // The second delivery refreshes rather than appends.
    expect(useStore.getState().panes.dup.title).toBe('Terminal (renamed)')
    useStore.getState().removePane('dup')
  })
})

describe('store: canvas writes are no-ops when nothing changed', () => {
  it('does not churn the store on an identical measurement', () => {
    // The capsule measures itself after every streamed token; a fresh object
    // here would re-render the whole tree dozens of times a second.
    const use = useStore.getState()
    use.setCanvas({ width: 1200, height: 800 })
    const first = useStore.getState().canvas
    useStore.getState().setCanvas({ width: 1200, height: 800 })
    expect(useStore.getState().canvas).toBe(first)
    useStore.getState().setCanvas({ width: 1000, height: 800 })
    expect(useStore.getState().canvas.width).toBe(1000)
  })
})

describe('store: workspace selection is deferred', () => {
  it('stages a request and commits it separately', () => {
    // The canvas commits mid-slide; until then the outgoing workspace stays on
    // screen, which is what makes the handoff read as continuous.
    const use = useStore.getState()
    use.setWorkspaces([
      { id: 1, uid: WS_A, name: 'A', path: 'C:\\a', backgroundImagePath: '', backgroundOpacity: 1, orderIndex: 0 },
      { id: 2, uid: WS_B, name: 'B', path: 'C:\\b', backgroundImagePath: '', backgroundOpacity: 1, orderIndex: 1 }
    ])
    use.selectWorkspace(WS_A)
    useStore.getState().commitWorkspace()
    useStore.getState().selectWorkspace(WS_B)
    expect(useStore.getState().pendingWorkspaceUid).toBe(WS_B)
    expect(useStore.getState().selectedWorkspaceUid).toBe(WS_A)
    useStore.getState().commitWorkspace()
    expect(useStore.getState().selectedWorkspaceUid).toBe(WS_B)
    expect(useStore.getState().pendingWorkspaceUid).toBeNull()
  })

  it('ignores a request for a workspace that does not exist', () => {
    useStore.getState().setWorkspaces([])
    useStore.getState().selectWorkspace('nope')
    expect(useStore.getState().pendingWorkspaceUid).toBeNull()
  })

  it('ignores a request for the workspace already showing', () => {
    useStore.getState().selectWorkspace(WS_B)
    useStore.getState().selectWorkspace(WS_B)
    expect(useStore.getState().pendingWorkspaceUid).toBeNull()
  })
})
/**
 * Per-workspace active-pane memory.
 *
 * `activePaneUid` is a single value and has to be rewritten on every switch, so
 * without a per-workspace record it can only be replaced by a guess — and the
 * guess was "the first pane". A user with three workspaces came back to whatever
 * was top-left in each rather than the terminal they were actually working in.
 *
 * These exercise the real store, not a reimplementation, because the bug lived in
 * the gap between the fields: each was written correctly on its own and the pair
 * drifted apart.
 */
describe('active-pane memory per workspace', () => {
  /** Two workspaces, three panes: a1/a2 in A, b1 in B. */
  function seed(): void {
    useStore.setState({
      ...state(),
      activePaneUid: null,
      activePaneByWorkspace: {},
      selectedWorkspaceUid: WS_A,
      pendingWorkspaceUid: null
    })
  }

  /** Switch workspaces the way the UI does: pending, then commit. */
  function switchTo(uid: string): void {
    useStore.setState({ pendingWorkspaceUid: uid })
    useStore.getState().commitWorkspace()
  }

  it('restores the pane that was active, not the first pane', () => {
    seed()
    useStore.getState().setActivePane('a2')
    switchTo(WS_B)
    useStore.getState().setActivePane('b1')
    switchTo(WS_A)
    expect(useStore.getState().activePaneUid).toBe('a2')
  })

  it('restores each workspace independently', () => {
    seed()
    useStore.getState().setActivePane('a2')
    switchTo(WS_B)
    expect(useStore.getState().activePaneUid).toBe('b1')
    switchTo(WS_A)
    expect(useStore.getState().activePaneUid).toBe('a2')
  })

  it('never restores a pane from another workspace', () => {
    seed()
    // Poison the memory with a pane that does not belong to B.
    useStore.setState({ activePaneByWorkspace: { [WS_B]: 'a2' } })
    switchTo(WS_B)
    expect(useStore.getState().activePaneUid).toBe('b1')
  })

  it('falls back to the first pane when nothing was chosen', () => {
    seed()
    switchTo(WS_B)
    expect(useStore.getState().activePaneUid).toBe('b1')
  })

  it('leaves an empty workspace with nothing selected', () => {
    useStore.setState({
      ...state(),
      panes: {},
      paneOrder: [],
      activePaneUid: 'a1',
      activePaneByWorkspace: { [WS_A]: 'a1' },
      selectedWorkspaceUid: WS_A,
      pendingWorkspaceUid: null
    })
    switchTo(WS_B)
    expect(useStore.getState().activePaneUid).toBeNull()
  })

  it('falls back when the remembered pane was closed while away', () => {
    seed()
    useStore.getState().setActivePane('a2')
    switchTo(WS_B)
    // Closed from the other workspace, so `removePane` never saw it as active.
    useStore.setState({
      panes: { a1: pane('a1', WS_A), b1: pane('b1', WS_B) },
      paneOrder: ['a1', 'b1']
    })
    switchTo(WS_A)
    expect(useStore.getState().activePaneUid).toBe('a1')
  })

  it('forgets a closed pane everywhere it was remembered', () => {
    seed()
    useStore.getState().setActivePane('a2')
    expect(useStore.getState().activePaneByWorkspace[WS_A]).toBe('a2')
    switchTo(WS_B)
    useStore.getState().removePane('a2')
    expect(useStore.getState().activePaneByWorkspace[WS_A]).toBeUndefined()
  })

  it('activates a new pane and remembers it', () => {
    seed()
    const added = pane('a3', WS_A)
    useStore.setState({ panes: { ...useStore.getState().panes, a3: added } })
    useStore.getState().setActivePane('a3')
    switchTo(WS_B)
    switchTo(WS_A)
    expect(useStore.getState().activePaneUid).toBe('a3')
  })

  it('does not let a restore overwrite the memory it read', () => {
    seed()
    // B has never been chosen, so the restore falls back to b1. That fallback must
    // not be recorded as a choice, or the user's next click in B would be ignored.
    switchTo(WS_B)
    expect(useStore.getState().activePaneByWorkspace[WS_B]).toBeUndefined()
  })

  it('keeps the next pane in the same workspace when the active one closes', () => {
    seed()
    useStore.getState().setActivePane('a1')
    useStore.getState().removePane('a1')
    // b1 is earlier in paneOrder but belongs to another workspace.
    expect(useStore.getState().activePaneUid).toBe('a2')
  })

  it('prefers a Terminal when the active pane closes, matching Host.removePane', () => {
    useStore.setState({
      ...state(),
      // Layout order puts the browser first; Host.removePane would still choose
      // the terminal, so the accent border must land there too.
      panes: { a1: pane('a1', WS_A), a2: pane('a2', WS_A, 'Browser'), a3: pane('a3', WS_A) },
      paneOrder: ['a2', 'a3', 'a1'],
      activePaneUid: 'a2',
      activePaneByWorkspace: { [WS_A]: 'a2' },
      selectedWorkspaceUid: WS_A,
      pendingWorkspaceUid: null
    })
    useStore.getState().removePane('a2')
    expect(useStore.getState().activePaneUid).toBe('a3')
  })
})

/*
 * Focus mode is arranged by the renderer, but the agent and `/layout` read
 * main's copy. The renderer must report the *result* state; a toggle message
 * inverts whenever main already agrees (a repeated `focus_terminal`, or a
 * pane the user expanded from the UI), and a UI toggle that never reaches
 * main makes `unfocus` a no-op.
 */
describe('focus mode mirrored to main', () => {
  function seedFocus(): void {
    useStore.setState({
      ...state(),
      focusedPaneUid: null,
      selectedWorkspaceUid: WS_A,
      pendingWorkspaceUid: null
    })
    setFocus.mockClear()
  }

  it('reports the expanded pane, then the cleared state', () => {
    seedFocus()
    useStore.getState().toggleFocus('a1')
    expect(useStore.getState().focusedPaneUid).toBe('a1')
    expect(setFocus).toHaveBeenLastCalledWith(WS_A, 'a1')

    useStore.getState().toggleFocus('a1')
    expect(useStore.getState().focusedPaneUid).toBeNull()
    expect(setFocus).toHaveBeenLastCalledWith(WS_A, null)
  })

  it('is idempotent: setting the state main already has reports nothing extra', () => {
    seedFocus()
    useStore.getState().setFocusedPane('a2')
    useStore.getState().setFocusedPane('a2')
    expect(useStore.getState().focusedPaneUid).toBe('a2')
    expect(setFocus).toHaveBeenCalledTimes(1)
  })

  it('clears focus on both workspaces when the user switches', () => {
    seedFocus()
    useStore.getState().toggleFocus('a1')
    setFocus.mockClear()

    useStore.setState({ pendingWorkspaceUid: WS_B })
    useStore.getState().commitWorkspace()

    expect(useStore.getState().focusedPaneUid).toBeNull()
    expect(setFocus).toHaveBeenCalledWith(WS_A, null)
    expect(setFocus).toHaveBeenCalledWith(WS_B, null)
  })
})

describe('workspace reordering', () => {
  it('moves a workspace from one index to another', () => {
    const ws1 = { id: 1, uid: 'w1', name: 'First', path: 'C:/1' }
    const ws2 = { id: 2, uid: 'w2', name: 'Second', path: 'C:/2' }
    const ws3 = { id: 3, uid: 'w3', name: 'Third', path: 'C:/3' }
    useStore.setState({ workspaces: [ws1, ws2, ws3] })

    useStore.getState().reorderWorkspaces(0, 2)
    expect(useStore.getState().workspaces.map((w) => w.uid)).toEqual(['w2', 'w3', 'w1'])

    useStore.getState().reorderWorkspaces(1, 0)
    expect(useStore.getState().workspaces.map((w) => w.uid)).toEqual(['w3', 'w2', 'w1'])
  })

  it('no-ops when indices match or are out of bounds', () => {
    const ws1 = { id: 1, uid: 'w1', name: 'First', path: 'C:/1' }
    const ws2 = { id: 2, uid: 'w2', name: 'Second', path: 'C:/2' }
    useStore.setState({ workspaces: [ws1, ws2] })

    useStore.getState().reorderWorkspaces(0, 0)
    expect(useStore.getState().workspaces.map((w) => w.uid)).toEqual(['w1', 'w2'])

    useStore.getState().reorderWorkspaces(5, 0)
    expect(useStore.getState().workspaces.map((w) => w.uid)).toEqual(['w1', 'w2'])
  })
})

describe('workspace rail toggle (Ctrl+Shift+E / capsule chip)', () => {
  it('toggles the floating workspace flyout when railPinned is false', () => {
    useStore.setState({
      ...state(),
      settings: { ...defaultAppSettings(), railPinned: false },
      flyout: null,
      railHidden: false
    })

    useStore.getState().toggleWorkspaceRail()
    expect(useStore.getState().flyout).toBe('workspace')

    useStore.getState().toggleWorkspaceRail()
    expect(useStore.getState().flyout).toBeNull()
  })

  it('toggles railHidden when railPinned is true without unpinning', () => {
    useStore.setState({
      ...state(),
      settings: { ...defaultAppSettings(), railPinned: true },
      flyout: null,
      railHidden: false
    })

    useStore.getState().toggleWorkspaceRail()
    expect(useStore.getState().railHidden).toBe(true)
    expect(useStore.getState().settings.railPinned).toBe(true)

    useStore.getState().toggleWorkspaceRail()
    expect(useStore.getState().railHidden).toBe(false)
    expect(useStore.getState().settings.railPinned).toBe(true)
  })

  it('is a no-op on the landing page when no workspaces exist', () => {
    useStore.setState({
      ...state(),
      workspaces: [],
      flyout: null,
      railHidden: false
    })

    useStore.getState().toggleWorkspaceRail()
    expect(useStore.getState().flyout).toBeNull()
    expect(useStore.getState().railHidden).toBe(false)
  })
})
