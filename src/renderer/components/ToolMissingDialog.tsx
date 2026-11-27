/**
 * "That tool isn't installed."
 *
 * Opening a tool used to fail silently from the user's point of view. The main
 * process worked out that the executable was not on PATH and returned a string to
 * its caller, but the callers a human touches are buttons — the tool list in
 * Settings, the tiles in an empty workspace, Spotlight — and a button has nowhere
 * to put a return value. So the pane either never appeared or appeared and did
 * nothing, and the only clue was that nothing had happened.
 *
 * Main now pushes a `tool-missing` command and this puts it on screen.
 *
 * Deliberately a single slot, not a queue: a burst of attempts — an agent retrying,
 * a user clicking several tiles — replaces the message instead of stacking
 * modals behind each other.
 */
import { useEffect } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Terminal, TriangleAlert } from 'lucide-react'
import { useStore } from '@renderer/state/store'
import { EASE } from '@renderer/motion/springs'

const KNOWN_INSTALL_COMMANDS: Record<string, string> = {
  antigravity: 'powershell -NoProfile -Command "irm https://antigravity.google/install.ps1 | iex"',
  'antigravity cli': 'powershell -NoProfile -Command "irm https://antigravity.google/install.ps1 | iex"',
  agy: 'powershell -NoProfile -Command "irm https://antigravity.google/install.ps1 | iex"',
  claude: 'npm install -g @anthropic-ai/claude-code',
  'claude code': 'npm install -g @anthropic-ai/claude-code',
  devin: 'npm install -g devin',
  'devin cli': 'npm install -g devin',
  opencode: 'npm install -g opencode-ai',
  codex: 'npm install -g @openai/codex',
  gemini: 'npm install -g @google/gemini-cli',
  'gemini cli': 'npm install -g @google/gemini-cli',
  'qoder cli': 'powershell -NoProfile -Command "irm https://qoder.com/install.ps1 | iex"',
  qodercli: 'powershell -NoProfile -Command "irm https://qoder.com/install.ps1 | iex"'
}

export function ToolMissingDialog(): JSX.Element {
  const missing = useStore((s) => s.toolMissing)
  const dismiss = useStore((s) => s.dismissToolMissing)

  const installCommand = missing
    ? KNOWN_INSTALL_COMMANDS[missing.name.toLowerCase().trim()] ||
      KNOWN_INSTALL_COMMANDS[(missing.command || '').toLowerCase().trim()] ||
      null
    : null

  const handleInstall = (): void => {
    if (!missing || !installCommand) return
    const toolTitle = missing.name
    dismiss()
    void window.pano.panes.add({
      kind: 'Terminal',
      startupCommand: installCommand
    }).then((pane) => {
      if (pane) {
        useStore.getState().patchPane(pane.uid, { title: `Install ${toolTitle}` })
      }
    })
  }

  useEffect(() => {
    if (!missing) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      } else if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        if (installCommand) {
          handleInstall()
        } else {
          dismiss()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [missing, dismiss, installCommand])

  return (
    <AnimatePresence>
      {missing && (
        <motion.div
          className="confirm-scrim"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14, ease: EASE.out }}
          onClick={dismiss}
        >
          <motion.div
            className="confirm glass tool-missing"
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            role="alertdialog"
            aria-modal="true"
            aria-label={`${missing.name} is not installed`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="confirm-icon" aria-hidden>
              <TriangleAlert size={22} strokeWidth={1.75} color="var(--accent)" />
            </div>

            <h2 className="confirm-title">{missing.name} is not installed</h2>

            <p className="tool-missing-body">{missing.reason}</p>

            {missing.command && (
              <pre className="confirm-body tool-missing-cmd" tabIndex={0}>
                {missing.command}
              </pre>
            )}

            {installCommand && (
              <div className="tool-install-preview">
                <span className="tool-install-label">Suggested install command:</span>
                <pre className="tool-install-cmd">{installCommand}</pre>
              </div>
            )}

            <p className="tool-missing-hint">
              {installCommand
                ? 'Click below to run the installer in a terminal, or fix the command in Settings → Tools.'
                : 'Install it, then try again — or fix the command in Settings → Tools.'}
            </p>

            <div className="confirm-actions">
              {installCommand ? (
                <>
                  <button className="btn btn-secondary" onClick={dismiss}>
                    Dismiss
                  </button>
                  <button className="btn btn-primary" onClick={handleInstall} autoFocus>
                    <Terminal size={14} style={{ marginRight: 6 }} /> Install in Terminal
                  </button>
                </>
              ) : (
                <button className="btn btn-primary" onClick={dismiss} autoFocus>
                  Got it
                </button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
