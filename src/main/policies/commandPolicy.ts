/**
 * Destructive-command policy, ported from `Services/CommandPolicy.cs`.
 *
 * Two distinct verdicts:
 *
 *   denied        — refused unconditionally. Turning confirmations off does not
 *                   unlock these; a fork bomb or `rm -rf /` must never be
 *                   runnable by a model that mis-read a prompt.
 *   confirm       — requires an explicit human yes when
 *                   `settings.confirmDestructiveCommands` is on.
 */

export interface PolicyVerdict {
  isDenied: boolean
  requiresConfirmation: boolean
  reason: string
}

const ALLOW: PolicyVerdict = { isDenied: false, requiresConfirmation: false, reason: '' }

interface Rule {
  id: string
  reason: string
  test: RegExp
  /** `deny` short-circuits; otherwise the command needs a human. */
  verdict: 'deny' | 'confirm'
}

/**
 * Ordered most-specific-first. Rules are matched against a normalised command
 * (see `normalize`); the first hit wins.
 */
const RULES: Rule[] = [
  // ---- unconditional denials --------------------------------------------
  {
    id: 'fork-bomb',
    reason: 'fork bomb',
    test: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;?\s*:|^\s*\.+\{.*\}\s*;/,
    verdict: 'deny'
  },
  {
    id: 'wipe-root',
    reason: 'recursive delete of a filesystem root',
    test: /\brm\b[^\n]*\s-[a-z]*[rR][a-z]*f?[a-z]*\s+\/(\s|$|\*)/,
    verdict: 'deny'
  },
  {
    id: 'wipe-system32',
    reason: 'recursive delete of a Windows system directory',
    test: /remove-item[^\n]*(system32|syswow64|windows\\|\bC:\\Windows\b)/i,
    verdict: 'deny'
  },
  {
    id: 'disk-format',
    reason: 'formats or repartitions a disk',
    test: /\b(format|diskpart|clean\s+all|select\s+disk\s+\d+\s*;\s*clean)\b/i,
    verdict: 'deny'
  },
  {
    id: 'raw-disk-write',
    reason: 'writes directly to a block device',
    test: /\bdd\b[^\n]*\bof=\/dev\/(sd|nvme|hd|disk)/i,
    verdict: 'deny'
  },
  {
    id: 'disable-defences',
    reason: 'disables antivirus or the firewall',
    test: /(set-mppreference[^\n]*disable|new-netfirewallrule[^\n]*-action\s+block|netsh\s+advfirewall\s+set\s+\w+\s+state\s+off)/i,
    verdict: 'deny'
  },
  {
    id: 'shadow-delete',
    reason: 'deletes shadow copies (ransomware behaviour)',
    test: /vssadmin\s+delete\s+shadows|wbadmin\s+delete\s+(catalog|systemstatebackup)/i,
    verdict: 'deny'
  },
  {
    id: 'bcdamage',
    reason: 'damages the boot configuration',
    test: /bcdedit[^\n]*(recoveryenabled\s+no|bootstatuspolicy\s+ignoreallfailures)/i,
    verdict: 'deny'
  },

  // ---- confirmation required --------------------------------------------
  {
    id: 'rm-rf',
    reason: 'recursive force delete',
    test: /\brm\b[^\n]*\s-[a-z]*[rR][a-z]*f?[a-z]*f|\brm\b[^\n]*\s-[a-z]*f[a-z]*[rR]/,
    verdict: 'confirm'
  },
  {
    id: 'remove-item-recursive',
    reason: 'recursive delete',
    test: /remove-item\b[^\n]*-(recurse|force|rf|confirm)\b/i,
    verdict: 'confirm'
  },
  {
    id: 'rd-tree',
    reason: 'recursive directory delete',
    // `rd /s /q build` and `rd build /s /q` are both valid, so the flag is
    // matched anywhere on the line rather than in a fixed position.
    test: /\b(rd|rmdir)\b[^\n]*(\/s\b|\/q\b)/i,
    verdict: 'confirm'
  },
  {
    id: 'del-wildcard',
    reason: 'bulk file delete',
    /*
     * `del /s <dir>` is a recursive delete even with no wildcard on the line —
     * `del /q C:\logs` deletes every file under `logs`. The wildcard alternative
     * used to be the *only* trigger, so the most idiomatic form of the command
     * went unconfirmed. `/s` and `/q` are flags; `/f` only forces, so `del /f x`
     * is not a bulk delete on its own and stays out of it.
     */
    test: /\b(del|erase|remove-item)\b[^\n]*(\*|\/[sq]\b)/i,
    verdict: 'confirm'
  },
  {
    id: 'rm-wildcard',
    reason: 'bulk file delete',
    test: /\brm\b[^\n]*\s[^\n]*\*[^\n]*$/,
    verdict: 'confirm'
  },
  {
    id: 'truncate',
    reason: 'truncates a file to zero bytes',
    test: />\s*\/dev\/null\b|\btruncate\b|\bclear-content\b/i,
    verdict: 'confirm'
  },
  {
    id: 'git-destructive',
    reason: 'rewrites or erases git history / discards local work',
    /*
     * A forced push is also expressible as a refspec: `git push origin +main` and
     * `git push --force-with-lease origin main` are the same overwrite, and
     * matching only `--force`/`-f` let both through unconfirmed. The `+\w`
     * alternative is the refspec form — `+` immediately before a ref name is what
     * git itself documents as the force shorthand, so it cannot collide with an
     * ordinary ref.
     */
    test: /\bgit\b[^\n]*\b(push\b[^\n]*?(\s--force\b|\s-f\b|\s\+\w)|reset\s+--hard|clean\s+-[a-z]*f[dh]|checkout\s+--\s|branch\s+-D\b|filter-branch|reflog\s+expire)/i,
    verdict: 'confirm'
  },
  {
    id: 'rebase-abort',
    reason: 'force-rewrites a branch',
    test: /\bgit\b[^\n]*\brebase\b[^\n]*(--force|-f)\b|\bgit\b[^\n]*\bamend\b[^\n]*--no-edit/i,
    verdict: 'confirm'
  },
  {
    id: 'process-kill',
    reason: 'terminates processes or the system',
    test: /\b(shutdown|restart-computer|stop-computer|halt|poweroff)\b|\btaskkill\b|\bstop-process\b|\bkillall\b|\bkill\s+-9\b/i,
    verdict: 'confirm'
  },
  {
    id: 'service-control',
    reason: 'changes system services',
    test: /\b(net\s+(start|stop)|sc\s+(create|delete|config|stop|start)|set-service\b|stop-service\b)/i,
    verdict: 'confirm'
  },
  {
    id: 'registry-write',
    reason: 'writes to the registry',
    test: /\b(reg\s+(add|delete|import)|set-itemproperty[^\n]*hkl:|new-itemproperty[^\n]*hkl:)/i,
    verdict: 'confirm'
  },
  {
    id: 'registry-delete',
    reason: 'deletes registry keys',
    test: /\b(reg\s+delete|remove-item[^\n]*hkl:|remove-property[^\n]*hkl:)/i,
    verdict: 'confirm'
  },
  {
    id: 'ownership-change',
    reason: 'changes file ownership or permissions',
    test: /\b(takeown\b|icacls\b|chmod\s+(-R\s+)?777|chown\s+-R)/i,
    verdict: 'confirm'
  },
  {
    id: 'package-publish',
    reason: 'publishes or force-pushes a package',
    test: /\b(npm\s+publish|yarn\s+publish|pnpm\s+publish|cargo\s+publish|twine\s+upload|dotnet\s+nuget\s+push)/i,
    verdict: 'confirm'
  },
  {
    id: 'pip-install-global',
    reason: 'installs into the system interpreter',
    test: /\bpip3?\s+install\b(?![^\n]*(-r|--requirement|-e\s))/i,
    verdict: 'confirm'
  },
  {
    id: 'credential-access',
    reason: 'reads credential material',
    test: /\b(get-credential|cat\s+[^\n]*\.ssh\/id_|type\s+[^\n]*\.ssh\/id_|cmdkey\s+\/list)/i,
    verdict: 'confirm'
  },
  {
    id: 'history-wipe',
    reason: 'erases shell history',
    test: /\b(clear-history|history\s+-c|Remove-Item[^\n]*ConsoleHost_history)/i,
    verdict: 'confirm'
  },
  {
    id: 'sudo-escalation',
    reason: 'escalates privileges',
    test: /\b(sudo|runas|gsudo|Start-Process[^\n]*-Verb\s+runAs)\b/,
    verdict: 'confirm'
  },
  {
    id: 'db-drop',
    reason: 'drops a database object',
    test: /\b(drop\s+(database|table|schema)|truncate\s+table|delete\s+from\s+\w+\s*;?)\b/i,
    verdict: 'confirm'
  },
  {
    id: 'network-destructive',
    reason: 'disrupts networking or firewalls',
    test: /\b(netsh\s+\w+\s+delete|remove-netfirewallrule|reset-netfirewallprofile|ipconfig\s+\/release\s+all)/i,
    verdict: 'confirm'
  }
]

/**
 * Collapse a multi-line script to something the rules can be reasoned about
 * without being defeated by line breaks: statements are joined with `;`, and
 * leading `$`, whitespace and `&&`/`||`/`|` chains are flattened.
 */
function normalize(command: string): string {
  return command
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^\$+\s*/, ''))
    .join(' ; ')
    .replace(/\s+/g, ' ')
}

export function evaluate(command: string): PolicyVerdict {
  if (!command || !command.trim()) return ALLOW
  const text = normalize(command)
  for (const rule of RULES) {
    if (rule.test.test(text)) {
      return rule.verdict === 'deny'
        ? { isDenied: true, requiresConfirmation: true, reason: rule.reason }
        : { isDenied: false, requiresConfirmation: true, reason: rule.reason }
    }
  }
  return ALLOW
}

/** True when any individual line of a submission is destructive. */
export function isDestructiveCommand(command: string): boolean {
  const verdict = evaluate(command)
  return verdict.isDenied || verdict.requiresConfirmation
}

/**
 * `type_in_terminal` can submit a destructive line even though it types raw
 * text, so it needs its own check: a newline in the payload means the agent is
 * effectively pressing Enter on a command.
 */
export function isDestructiveSubmission(text: string): boolean {
  if (!text) return false
  if (isDestructiveCommand(text)) return true
  return text.split(/\r?\n/).some((line) => isDestructiveCommand(line))
}
