/**
 * Subscribes to every main-process push channel and translates it into store
 * updates. One place, so nothing can silently stop listening when a channel is
 * renamed.
 */
import { useEffect } from 'react'
import type { AppSettings, PaneRecord, TerminalRuntimeState, WorkspaceRecord } from '@shared/types'
import { useStore } from '@renderer/state/store'

export function usePushEvents(): void {
  useEffect(() => {
    const store = useStore.getState()

    const offSettings = window.pano.settings.onChange((settings) => {
      store.replaceSettings(settings as AppSettings)
    })

    const offWin = window.pano.win.onState((state) => {
      useStore.getState().setWindowState(state)
    })

    const offTerminalState = window.pano.terminal.onState((payload: unknown) => {
      const terminal = payload as TerminalRuntimeState
      useStore.getState().setTerminalState(terminal.uid, {
        isRunning: terminal.isRunning,
        exitCode: terminal.exitCode,
        foregroundProcessName: terminal.foregroundProcessName,
        pid: terminal.pid
      })
    })

    /*
 * One `nav` payload carries URL, title and loading state together, so the
 * toolbar and the agent's view of the page can never disagree.
 */
    const offNav = window.pano.browser.onNav((payload) => {
      useStore.getState().setBrowserState(payload.uid, {
        url: payload.url,
        title: payload.title,
        loading: payload.loading,
        browserReady: true
      })
    })

    // Commands the main process wants the UI to act on.
    const offCommand = window.pano.spotlight.onCommand((payload) => {
      console.log('[pano] command', JSON.stringify(payload))
      if (!payload) return
      const command = (typeof payload === 'string' ? { kind: payload } : payload) as {
        kind?: string
        uid?: string | null
        name?: string
        command?: string
        reason?: string
        visible?: boolean
        route?: { kind?: string; workspaceUid?: string; paneUid?: string }
        pane?: PaneRecord
        workspaces?: WorkspaceRecord[]
      }
      switch (command.kind) {
        case 'add-pane': {
          const uid = command.uid
          if (!uid) break
          const store = useStore.getState()
          if (command.pane) {
            if (Array.isArray(command.workspaces)) {
              store.setWorkspaces(command.workspaces)
            }
            if (!store.selectedWorkspaceUid && command.pane.workspaceUid) {
              store.selectWorkspace(command.pane.workspaceUid)
              store.commitWorkspace()
            }
            store.addPane(command.pane)
            break
          }
          void window.pano.workspaces.load().then(({ workspaces, panes }) => {
            const record = panes.find((p: { uid: string }) => p.uid === uid)
            if (!record) return
            // Refresh the workspace list too: main has just assigned real rowids,
            // and the renderer's copy still has zeroes.
            store.setWorkspaces(workspaces)
            if (!store.selectedWorkspaceUid && record.workspaceUid) {
              store.selectWorkspace(record.workspaceUid)
              store.commitWorkspace()
            }
            store.addPane(record)
          })
          break
        }
        case 'close-pane': {
          useStore.getState().removePane(command.uid ?? '')
          break
        }
        case 'workspace-added':
        case 'switch-workspace': {
          void window.pano.workspaces.load().then(({ workspaces }) => {
            const store = useStore.getState()
            store.setWorkspaces(workspaces)
            if (!command.uid) return
            /*
             * Coming off the landing there is no previous workspace to slide
             * away from, so the first one commits directly — the landing's own
             * exit carries the transition, and the canvas mounts already
             * showing panes instead of animating an empty room.
             */
            if (!store.selectedWorkspaceUid) {
              store.selectWorkspace(command.uid)
              store.commitWorkspace()
              return
            }
            store.selectWorkspace(command.uid)
          })
          break
        }
        case 'tool-missing': {
          /*
           * A tool could not be opened — usually not installed. The button the user
           * pressed has no way to report this itself, so main pushes it and the
           * modal does the talking.
           */
          useStore.getState().showToolMissing({
            name: String(command.name ?? 'That tool'),
            command: String(command.command ?? ''),
            reason: String(command.reason ?? 'It is not installed, or is not on PATH.')
          })
          break
        }
        case 'set-active-pane':
          if (command.uid) {
            useStore.getState().setActivePane(command.uid)
          }
          break
        case 'set-focus':
          useStore.getState().setFocusedPane(command.uid ?? null)
          break
        case 'ai-bar':
          useStore.getState().setSettings({ isAiBarVisible: !!command.visible })
          break
        case 'open-whats-new': {
          useStore.getState().openWhatsNew()
          break
        }
        case 'toggle-workspace-rail': {
          useStore.getState().toggleWorkspaceRail()
          break
        }
        case 'open-settings': {
          /*
           * Spotlight and the agent reach this through main, which asked the
           * renderer to act. Main owns the Settings window, so the renderer's
           * part is the round trip: bring the window forward, then ask main to
           * open Settings. Both calls used to travel on a channel main never
           * listened on, which is why the gear button did nothing.
           */
          void window.pano.app.command('focus-main')
          void window.pano.app.command('open-settings')
          break
        }
        case 'open-spotlight':
          useStore.getState().setSpotlight(true)
          break
        case 'notify-route': {
          /*
           * A toast the user clicked in Action Center. Main has already brought
           * the window forward; the route says which workspace and pane the
           * notice was about. Seeding `activePaneByWorkspace` before the switch
           * is what makes the commit restore the right pane rather than the
           * workspace's first one.
           */
          const route = command.route
          if (route?.kind === 'pane' && route.workspaceUid) {
            const state = useStore.getState()
            const target = route.paneUid
            if (target && state.panes[target]?.workspaceUid === route.workspaceUid) {
              useStore.setState((s) => ({
                activePaneByWorkspace: { ...s.activePaneByWorkspace, [route.workspaceUid!]: target }
              }))
            }
            if (route.workspaceUid === state.selectedWorkspaceUid) {
              if (target) state.setActivePane(target)
            } else {
              state.selectWorkspace(route.workspaceUid)
            }
          }
          break
        }
        case 'spawn-terminal':
          void window.pano.panes.add({ kind: 'Terminal' }).then((pane) => {
            if (pane) {
              const store = useStore.getState()
              if (!store.selectedWorkspaceUid && pane.workspaceUid) {
                store.selectWorkspace(pane.workspaceUid)
                store.commitWorkspace()
              }
              store.addPane(pane)
            }
          })
          break
        case 'spawn-browser':
          void window.pano.panes.add({ kind: 'Browser' }).then((pane) => {
            if (pane) {
              const store = useStore.getState()
              if (!store.selectedWorkspaceUid && pane.workspaceUid) {
                store.selectWorkspace(pane.workspaceUid)
                store.commitWorkspace()
              }
              store.addPane(pane)
            }
          })
          break
        case 'add-workspace':
          void window.pano.settings.pickFolder().then((path) => {
            if (!path) return
            void window.pano.workspaces.add(path).then(() => {
              void window.pano.workspaces.load().then(({ workspaces }) =>
                useStore.setState({ workspaces })
              )
            })
          })
          break
        case 'add-remote-workspace':
          useStore.getState().openRemoteDialog({ step: 'pick' })
          break
        case 'forward-port': {
          const state = useStore.getState()
          const ws = state.workspaces.find((w) => w.uid === state.selectedWorkspaceUid)
          if (ws && (ws.kind === 'Ssh' || ws.kind === 'Wsl')) {
            state.openPortForwardDialog(ws.uid)
          }
          break
        }
        default:
          break
      }
    })

    // Port-forward list: one initial fetch, then main pushes on every change.
    void window.pano.remote.forwards().then((list) => {
      useStore.getState().setForwards(list)
    })
    const offForwards = window.pano.remote.onForwards((list) => {
      useStore.getState().setForwards(list)
    })

    /*
     * Main-process notices (a browser pane crashing, for example). This channel
     * was already being sent to — `host.ts` raises a toast on a guest
     * `render-process-gone` — but nothing had ever subscribed, so those notices
     * were invisible.
     */
    const offToast = window.pano.app.onToast((payload) => {
      const text = typeof payload?.text === 'string' ? payload.text : ''
      if (!text) return
      const kind =
        payload.kind === 'error' || payload.kind === 'warn' || payload.kind === 'success'
          ? payload.kind
          : 'info'
      useStore.getState().pushToast(kind, text)
    })

    // `PANO_CAPTURE_SHOW` asks the app to open specific surfaces so a screenshot
    // review does not need a human driving the UI.
    const offCapture = window.pano.win.onCaptureShow((targets: string[]) => {
      const applyScene = (target: string): void => {
        // Fresh state per scene: a scene can change what the next one reacts to.
        const store = useStore.getState()
        switch (target) {
          case 'spotlight':
            store.setSpotlight(true)
            break
          case 'agent-log':
            store.setFlyout('agent-log')
            break
          case 'workspace':
            store.setFlyout('workspace')
            break
          case 'carousel':
            // `openWorkspacePeek` starts at the live workspace and advances by one,
            // which is the Ctrl+Tab behaviour: the first press already shows the
            // neighbour. A second workspace has to exist for the carousel to open at
            // all, so this is only meaningful in a multi-workspace capture.
            store.openWorkspacePeek(1)
            break
          case 'tool-missing':
            // The modal the agent and Spotlight raise when a named tool is not
            // installed. Reached in normal use by asking the AI to run a tool that
            // is not on PATH.
            store.showToolMissing({
              name: 'aider',
              command: 'aider --model sonnet',
              reason: "'aider' is not on PATH."
            })
            break
          case 'rail-pinned':
            /*
             * Persist through main, exactly as the rail's pin button does.
             *
             * A renderer-local flip is not enough: `settings:changed` pushes
             * carry main's copy of the settings blob, and `replaceSettings`
             * replaces it wholesale — so any push that lands after a local-only
             * pin silently reverts it.
             */
            void window.pano.settings.patch({ railPinned: true })
            break
          case 'rail-hidden':
            // Hide a docked rail the way the capsule chip does: transient, the
            // pin preference untouched, so `rail-show` brings it back docked.
            store.setRailHidden(true)
            break
          case 'rail-show':
            store.setRailHidden(false)
            break
          case 'ai-bar-hidden':
            // The Ctrl+D path, driven end-to-end: store, capsule animation and a
            // patch through main so the persisted state and any later push agree.
            store.setSettings({ isAiBarVisible: false })
            void window.pano.settings.patch({ isAiBarVisible: false })
            break
          case 'toast':
            store.pushToast('info', 'Everything saves automatically.')
            store.pushToast('success', 'Shell started in Home.')
            break
          case 'confirm':
            store.pushToast('warn', 'The AI wants to run: rm -rf ./build')
            break
          default:
            break
        }
      }
      /*
       * One scene at a time, with a beat between them.
       *
       * They used to run in a single synchronous loop, which made the order an
       * illusion: `rail-pinned` dispatches a patch through main, and the next
       * scene ran before that round-trip landed — a follow-up `rail-hidden` was
       * then reset by the pin transition, and the screenshot showed the exact
       * opposite of what was asked. Real interactions are seconds apart; the
       * harness should be too.
       */
      const queue = [...targets]
      const step = (): void => {
        const target = queue.shift()
        if (!target) return
        applyScene(target)
        window.setTimeout(step, 400)
      }
      step()
    })

    return () => {
      offSettings()
      offWin()
      offTerminalState()
      offNav()
      offCommand()
      offForwards()
      offToast()
      offCapture()
    }
  }, [])
}
