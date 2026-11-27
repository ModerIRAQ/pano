/**
 * Windows taskbar integration.
 *
 * Three surfaces, all of them things the taskbar already knows how to say and
 * nothing else in the app could:
 *
 *  - the progress bar, which turns "Pano is doing something" into a glance;
 *  - `flashFrame`, the OS's own "look over here" for a run that finished while
 *    the window was in the background;
 *  - the JumpList, whose entries relaunch the app with `--pano-task=…` and land
 *    in the already-running instance via the single-instance lock.
 *
 * Everything is a no-op off Windows and outside a packaged build (a dev
 * `process.execPath` is `electron.exe`, and a JumpList entry pointing at it
 * would launch Electron and not Pano). Callers do not branch on any of this.
 */
import { app, BrowserWindow } from 'electron'
import { Log } from './util/log'

const WINDOWS = process.platform === 'win32'

/** A determinate fraction, or -1 to clear, or 'indeterminate' for a rumour of progress. */
export function setTaskbarProgress(win: BrowserWindow | null, value: number | 'indeterminate'): void {
  if (!WINDOWS || !win || win.isDestroyed()) return
  try {
    if (value === 'indeterminate') win.setProgressBar(2, { mode: 'indeterminate' })
    else if (value < 0) win.setProgressBar(-1)
    else win.setProgressBar(Math.max(0, Math.min(1, value)))
  } catch (err) {
    Log.debug('Taskbar: could not set the progress bar', err)
  }
}

/** The OS's attention request. Cleared by the window's `focus` handler. */
export function flashTaskbar(win: BrowserWindow | null): void {
  if (!WINDOWS || !win || win.isDestroyed()) return
  try {
    win.flashFrame(true)
  } catch (err) {
    Log.debug('Taskbar: could not flash the frame', err)
  }
}

/**
 * The JumpList tasks: the things worth starting Pano for.
 *
 * `args` is a single string because that is the shape the shell stores; the app
 * parses it back in `runTaskArg`. Workspaces ride along as a custom category —
 * the taskbar right-click becomes a workspace switcher — each relaunching with
 * `--pano-task=workspace:<uid>`, which the running instance routes through the
 * single-instance lock.
 */
export function installJumpList(workspaces: Array<{ uid: string; name: string; path: string }> = []): void {
  if (!WINDOWS || !app.isPackaged) return
  try {
    const categories: Electron.JumpListCategory[] = [
      {
        type: 'tasks',
        items: [
          {
            type: 'task',
            title: 'New Terminal',
            description: 'Open Pano with a new terminal',
            program: process.execPath,
            args: '--pano-task=terminal'
          },
          {
            type: 'task',
            title: 'New Browser',
            description: 'Open Pano with a new browser pane',
            program: process.execPath,
            args: '--pano-task=browser'
          },
          {
            type: 'task',
            title: 'Settings',
            description: 'Open Pano settings',
            program: process.execPath,
            args: '--pano-task=settings'
          }
        ]
      }
    ]
    const recent = workspaces.slice(0, 6)
    if (recent.length) {
      categories.push({
        type: 'custom',
        name: 'Workspaces',
        items: recent.map((w) => ({
          type: 'task' as const,
          title: w.name,
          description: w.path,
          program: process.execPath,
          args: `--pano-task=workspace:${w.uid}`
        }))
      })
    }
    app.setJumpList(categories)
  } catch (err) {
    Log.warn('Taskbar: could not install the JumpList', err)
  }
}
