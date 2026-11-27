/**
 * Global keyboard map, ported from `MainWindow.OnGlobalKeyDown` — and since
 * the keymap work, driven by the user's own chord table instead of literals.
 *
 *   Escape           cancel the agent / close the topmost overlay / exit focus mode
 *   F11              toggle fullscreen                     (rebindable)
 *   Ctrl+T           new terminal                          (rebindable)
 *   Ctrl+B           new browser                           (rebindable)
 *   Ctrl+K           Spotlight                             (rebindable)
 *   Ctrl+Shift+A     radial agent dial                    (rebindable)
 *   Ctrl+D           toggle the AI capsule                 (rebindable)
 *   Ctrl+Shift+E     toggle the left workspace rail        (rebindable)
 *   Ctrl+Tab         workspace carousel (Ctrl+Shift+Tab steps back)  (rebindable)
 *   Ctrl+Shift+←↑→↓ move the active pane within the canvas (rebindable)
 *   <tool chords>    open a configured tool in its own pane (user-defined)
 *
 * Every handler is suppressed while a pane drag is in flight, except Escape —
 * which cancels the drag — and the carousel/pane-move chords, which kept that
 * behaviour from the literal version. That precedence matters: a drag that
 * swallows Escape cannot be aborted, and one that lets a terminal's Escape
 * through mid-drag breaks the shell.
 *
 * Escape itself is deliberately *not* rebindable: it is the universal cancel
 * and the one chord the help window lists as fixed.
 *
 * The listener runs in the **capture** phase at `window`, and a matched chord
 * is consumed (`preventDefault` + `stopPropagation`) before anything below sees
 * it. That is not a preference: xterm's textarea handler cancels every key it
 * consumes — `preventDefault` + `stopPropagation` after writing the byte to
 * the PTY — so a bubble listener at `window` is unreachable while a terminal
 * has focus. The symptom was total: with the active pane a terminal, Ctrl+K
 * did not open Spotlight, Ctrl+F did not open find, Ctrl+Tab did not open the
 * carousel and Escape did not close an open overlay (it went to the shell
 * instead). `TerminalPane`'s local chords use capture on their host node for
 * exactly the same reason. Consuming here also keeps the chord *out* of the
 * PTY — a press that opens Spotlight must not also write `^K` into the shell.
 *
 * Anything not in the keymap passes through untouched: plain typing, the
 * terminal's own control keys, and `findInPane`, whose find bars own their
 * own listener (capture there, for the same xterm reason).
 */
import { useEffect } from 'react'
import { useStore } from '@renderer/state/store'
import { comboFromEvent, isBindable, isToolAction } from '@shared/keymap'
import { paneFocusHandlers } from '@renderer/components/TerminalPane'

export function useKeyboard(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const state = useStore.getState()
      const dragging = Object.values(state.panes).some((p) => p.isDragging)

      /**
       * Take the event off the path once it is ours — see the file header for
       * why an un-consumed chord would otherwise be swallowed by xterm (or
       * reach the shell as well). Only called from branches that *act*;
       * pass-through branches return without it.
       */
      const consume = (): void => {
        event.preventDefault()
        event.stopPropagation()
      }

      if (event.key === 'Escape') {
        /*
         * The radial agent dial outranks every other overlay: it sits above
         * the carousel and Spotlight and is the most recent thing the user
         * opened, so Escape closes it before anything else reacts.
         */
        if (state.agentDialOpen) {
          state.setAgentDial(false)
          consume()
          return
        }
        /*
         * The carousel first: it is the topmost thing on screen when it is open,
         * and the card's own handler does not see Escape unless it has focus.
         */
        if (state.workspacePeek !== null) {
          state.cancelWorkspacePeek()
          consume()
          return
        }
        if (state.spotlightOpen) {
          state.setSpotlight(false)
          consume()
          return
        }
        if (state.flyout) {
          state.setFlyout(null)
          consume()
          return
        }
        if (state.isProcessing) {
          void window.pano.agent.cancel()
          consume()
          return
        }
        // Let it through: the drag's own window-capture handler runs next on
        // this same node (stopPropagation does not block sibling listeners),
        // and a terminal's Escape must keep reaching the shell when nothing
        // above is open.
        if (dragging) return
        /*
         * Focus mode is the last state Escape clears.
         *
         * After the overlays (they outrank it) and never while a drag is in
         * flight (the drag's own handler owns that Escape). `inField` is
         * deliberately required: inside an input or the terminal's textarea,
         * Escape belongs to whatever has the caret — a TUI's menus use it —
         * so focus mode leaves only from the plain surface. A split pane
         * click or its expand button are the other ways out.
         */
        const escTarget = event.target as HTMLElement | null
        const escInField =
          !!escTarget &&
          (escTarget.tagName === 'INPUT' || escTarget.tagName === 'TEXTAREA' || escTarget.isContentEditable === true)
        if (state.focusedPaneUid && !escInField) {
          state.toggleFocus(state.focusedPaneUid)
          consume()
          return
        }
        return
      }

      // Typing in a field must never trigger a global shortcut — except in a
      // terminal: xterm's helper textarea is a caret the shell owns, not a
      // text input of ours, and guarding it would make every chord (Ctrl+Tab,
      // tool chords, all of them) dead in the app's most common state. The
      // chords that *do* reach here carry modifiers, so they cannot type a
      // character into the shell — they are consumed before xterm sees them.
      // Escape's own `escInField` below deliberately still counts the
      // terminal: a TUI's menus need their Escape.
      const target = event.target as HTMLElement | null
      const inField =
        !!target &&
        target.classList?.contains('xterm-helper-textarea') !== true &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable === true)

      /*
       * One canonical combo, one lookup. The table is the user's — Settings
       * writes it, main persists it, this handler obeys it. A bare modifier
       * press is not a chord and matches nothing.
       */
      const combo = comboFromEvent(event)
      if (!combo) return
      const action = reverseKeymap(state.keymap).get(combo)
      if (!action) return

      /*
       * The radial agent dial.
       *
       * This runs before the modal gate below so the same chord toggles it
       * closed. Repeat is consumed but ignored; holding the chord must not
       * flicker the dial.
       */
      if (action === 'openAgentDial') {
        if (dragging) return
        consume()
        if (event.repeat) return
        if (state.agentDialOpen) {
          state.setAgentDial(false)
        } else if (
          !state.spotlightOpen &&
          state.flyout === null &&
          state.workspacePeek === null &&
          state.toolMissing === null
        ) {
          state.setAgentDial(true)
        }
        return
      }

      /*
       * While the dial is open it owns the keyboard. Its own window-capture
       * listener — registered after this one — handles arrows/Enter and
       * swallows everything else, so this gate deliberately does *not* consume:
       * `defaultPrevented` would make that listener skip the event.
       */
      if (state.agentDialOpen) return

      /*
       * Find is listed in the keymap (the help window prints its chord, the
       * recorder can move it) but it is *dispatched* by the find bars
       * themselves — each knows its own pane and refuses the chord unless its
       * pane is active. Pass through unconsumed so their capture listener
       * still sees it; consuming here would close find permanently.
       */
      if (action === 'findInPane') return

      // Fullscreen is the one chord that works from inside a field: it owns
      // the whole window, not the caret. Tool chords never fire while typing —
      // a chord minted for a CLI must not ambush a sentence about that CLI.
      if (inField && isToolAction(action)) return

      if (action === 'cycleWorkspaceNext' || action === 'cycleWorkspacePrev') {
        if (inField) return
        consume()
        /*
         * Hold-to-preview, not switch-on-press.
         *
         * Ctrl+Tab used to change workspace immediately, which meant the only way
         * to see what was in the next one was to switch to it and switch back. Now
         * it opens the carousel and the workspace only changes when the key is
         * released — Windows' Alt+Tab model, where the selection is a preview until
         * you commit it.
         *
         * The first press advances as well as opening, so a single tap still lands
         * on the next workspace.
         */
        state.openWorkspacePeek(action === 'cycleWorkspaceNext' ? 1 : -1)
        return
      }

      if (action === 'movePaneEarlier' || action === 'movePaneLater') {
        if (inField) return
        consume()
        moveActivePane(action === 'movePaneEarlier' ? 'ArrowLeft' : 'ArrowRight')
        return
      }

      if (action === 'focusPaneNext' || action === 'focusPanePrev') {
        if (inField) return
        consume()
        cycleFocusPane(action === 'focusPaneNext' ? 1 : -1)
        return
      }

      if (action === 'toggleFocusMode') {
        if (inField) return
        consume()
        const uid = state.focusedPaneUid || state.activePaneUid
        if (uid) state.toggleFocus(uid)
        return
      }

      if (action === 'closeActivePane') {
        if (inField) return
        consume()
        const uid = state.activePaneUid
        if (uid && state.panes[uid]) {
          state.removePane(uid)
          void window.pano.panes.remove(uid)
        }
        return
      }

      if (dragging) return

      consume()
      switch (action) {
        case 'toggleFullscreen':
          window.pano.win.toggleFullscreen()
          break
        case 'newTerminal':
          void spawnPane('Terminal')
          break
        case 'newBrowser':
          void spawnPane('Browser')
          break
        case 'spotlight':
          /*
           * Ctrl+K while open *reactivates*: the query clears and the box takes
           * focus. Toggling it shut — which is what this used to do — meant the
           * one shortcut the user knows for "search" closed the thing they were
           * searching in, and left them with no way to clear a query they had
           * fat-fingered except selecting the text and deleting it.
           */
          state.setSpotlight(true, state.spotlightOpen ? '' : state.spotlightQuery)
          break
        case 'toggleAiBar': {
          const next = !state.settings.isAiBarVisible
          state.setSettings({ isAiBarVisible: next })
          void window.pano.settings.patch({ isAiBarVisible: next })
          break
        }
        case 'toggleWorkspaceRail':
          if (!event.repeat) state.toggleWorkspaceRail()
          break
        default:
          if (isToolAction(action)) {
            // A tool chord opens the tool exactly where Spotlight and the AI do.
            void window.pano.agent.invokeTool('run_tool', { name: action.slice('tool:'.length) })
          }
          break
      }
    }

    /*
     * Capture, not bubble — the file header explains it. Registration order
     * among window-capture listeners matters only for siblings (the drag's
     * Escape, the find bars), and each of those guards its own state, so this
     * handler simply runs first and only consumes what it actually acted on.
     */
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}

/**
 * combo → action, rebuilt per press: fifteen entries, cheaper than caching
 * invalidation across a push. Non-bindable entries (a bare letter a hand-
 * edited `keymap.json` might contain) are skipped — dispatching one would
 * consume the letter everywhere and make it untypeable. See `isBindable`.
 */
function reverseKeymap(keymap: Record<string, string>): Map<string, string> {
  const reverse = new Map<string, string>()
  for (const [id, combo] of Object.entries(keymap)) {
    if (!isBindable(combo)) continue
    if (!reverse.has(combo)) reverse.set(combo, id)
  }
  return reverse
}

/**
 * Ask the main process to mint a pane. Main owns uid and nickname generation, so
 * two rapid Ctrl+T presses can never collide the way a renderer-side
 * `crypto.randomUUID()` + local counter would.
 */
async function spawnPane(kind: 'Terminal' | 'Browser', toolName?: string): Promise<void> {
  const pane = await window.pano.panes.add({ kind, toolName })
  if (pane) {
    const store = useStore.getState()
    if (!store.selectedWorkspaceUid && pane.workspaceUid) {
      store.selectWorkspace(pane.workspaceUid)
      store.commitWorkspace()
    }
    store.addPane(pane)
  }
}

/**
 * Move the active pane one slot earlier or later in the canvas order, then
 * persist. `←`/`↑` mean earlier, `→`/`↓` mean later, matching the Avalonia build.
 */
function moveActivePane(key: string): void {
  const state = useStore.getState()
  const workspace = state.workspaces.find((w) => w.uid === state.selectedWorkspaceUid)
  if (!workspace) return

  /*
   * Two things this must get right, and both used to be wrong.
   *
   * Membership is matched on `workspaceUid`, never the numeric `workspaceId`.
   * That id is a SQLite rowid which is only valid once the workspace row exists,
   * so matching on it silently drops every pane created before the first save —
   * `AGENTS.md` records the symptom as "panes were created but nothing renders".
   *
   * And the indices handed to `reorderPanes` are positions in the *global* order,
   * not the workspace-filtered one. The filter used to produce workspace-local
   * indices which were then spliced into the full list, so with panes in more
   * than one workspace the move landed on an unrelated pane.
   */
  const order = state.paneOrder
  const local = order.filter((uid) => state.panes[uid]?.workspaceUid === workspace.uid)
  if (local.length < 2) return

  const active = state.activePaneUid
  const index = local.indexOf(active ?? '')
  if (index < 0) return

  const delta = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1
  const target = local[index + delta]
  if (!target) return

  // Re-order, then re-read: the snapshot captured above still holds the
  // pre-reorder `paneOrder`, and saving that would persist the OLD order.
  state.reorderPanes(order.indexOf(active ?? ''), order.indexOf(target))
  const saved = useStore.getState()
  // The snapshot's array order is what a load replays (OrderIndex), so the
  // canvas order — not dict insertion order — is what goes out.
  void window.pano.workspaces.save({
    workspaces: saved.workspaces,
    panes: saved.paneOrder.map((uid) => saved.panes[uid]).filter((p) => !!p)
  })
}

/**
 * Cycle active and keyboard focus through panes in the current workspace.
 */
function cycleFocusPane(delta: number): void {
  const state = useStore.getState()
  const workspace = state.workspaces.find((w) => w.uid === state.selectedWorkspaceUid)
  if (!workspace) return

  const local = state.paneOrder.filter((uid) => state.panes[uid]?.workspaceUid === workspace.uid)
  if (local.length < 2) return

  const active = state.activePaneUid
  const index = local.indexOf(active ?? '')
  const nextIndex = index < 0 ? 0 : (index + delta + local.length) % local.length
  const nextUid = local[nextIndex]
  if (!nextUid) return

  state.setActivePane(nextUid)
  paneFocusHandlers.get(nextUid)?.()
}

