/**
 * node-pty 1.0.0 does not build against a current Windows SDK / MSVC toolset.
 * Three independent breakages, all fixed here:
 *
 *  A. binding.gyp forces `SpectreMitigation: 'Spectre'`. If the VS Build Tools
 *     install lacks the Spectre-mitigated CRT, MSBuild dies with MSB8040
 *     ("Spectre-mitigated libraries are required for this project").
 *
 *  B. src/win/conpty.cc wraps its ConPTY fallbacks in
 *     `#ifndef PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE`. Windows SDK 10.0.26100
 *     *does* define that macro (and *no longer* declares PFN*PSEUDOCONSOLE at
 *     all), so the guard skips the fallbacks and the build fails with
 *     "PFNCREATEPSEUDOCONSOLE: undeclared identifier".
 *
 *  C. The `pty` target is the winpty fallback for Windows builds older than
 *     1809. winpty.cc trips C2362 ("initialization of X is skipped by goto")
 *     on modern MSVC. We never take that path — node-pty only loads pty.node
 *     when `useConpty === false`, i.e. Windows < 1809 — so we drop the target.
 *
 * Idempotent: safe to run on every install.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const ptyDir = join(root, 'node_modules', 'node-pty')

const log = (m) => console.log(`[setup] ${m}`)

/** Remove the brace-delimited gyp target object that contains `anchor`. */
function removeTargetContaining(src, anchor) {
  const at = src.indexOf(anchor)
  if (at < 0) return null

  // Walk back to the `{` that opens this object.
  let open = -1
  for (let i = at; i >= 0; i--) {
    if (src[i] === '{') {
      open = i
      break
    }
  }
  if (open < 0) return null

  // Brace-match forward (gyp objects here contain no braces inside strings).
  let depth = 0
  let close = -1
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) {
        close = i
        break
      }
    }
  }
  if (close < 0) return null

  // Swallow the trailing comma + newline so the list stays well-formed.
  let end = close + 1
  while (end < src.length && (src[end] === ',' || src[end] === '\r' || src[end] === '\n')) end++

  // Also swallow the leading indentation of the removed line.
  while (open > 0 && (src[open - 1] === ' ' || src[open - 1] === '\t')) open--

  return { patched: src.slice(0, open) + src.slice(end), removed: src.slice(open, end) }
}

function patchBindingGyp() {
  const gyp = join(ptyDir, 'binding.gyp')
  if (!existsSync(gyp)) {
    log('WARNING: node-pty/binding.gyp not found — skipping')
    return
  }
  let src = readFileSync(gyp, 'utf8')
  let changed = false

  if (src.includes("'SpectreMitigation': 'Spectre'")) {
    src = src.replace("'SpectreMitigation': 'Spectre'", "'SpectreMitigation': 'false'")
    log('binding.gyp: SpectreMitigation -> false')
    changed = true
  }

  if (src.includes('src/win/winpty.cc')) {
    const r = removeTargetContaining(src, 'src/win/winpty.cc')
    if (r) {
      src = r.patched
      log('binding.gyp: dropped the winpty `pty` target (legacy Windows < 1809 fallback)')
      changed = true
    }
  }

  if (changed) writeFileSync(gyp, src)
}

function patchConptyCc() {
  const cc = join(ptyDir, 'src', 'win', 'conpty.cc')
  if (!existsSync(cc)) {
    log('WARNING: node-pty/src/win/conpty.cc not found — skipping')
    return
  }
  let src = readFileSync(cc, 'utf8')
  let changed = false

  if (src.includes('#define _WIN32_WINNT 0x600')) {
    src = src.replace('#define _WIN32_WINNT 0x600', '#define _WIN32_WINNT 0x0A00')
    log('conpty.cc: _WIN32_WINNT 0x600 -> 0x0A00 (ConPTY needs Windows 10)')
    changed = true
  }

  const guard = '#ifndef PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE'
  if (src.includes(guard)) {
    // Windows SDK 10.0.26100 defines PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE but does not declare PFN*PSEUDOCONSOLE.
    // Split the guard so the typedefs are always compiled, while the macro is guarded.
    src = src.replace(
      /#ifndef PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE[\s\S]*?#endif/,
      `#ifndef PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE\n#define PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE \\\n  ProcThreadAttributeValue(22, FALSE, TRUE, FALSE)\n#endif\n\ntypedef VOID* HPCON;\ntypedef HRESULT (__stdcall *PFNCREATEPSEUDOCONSOLE)(COORD c, HANDLE hIn, HANDLE hOut, DWORD dwFlags, HPCON* phpcon);\ntypedef HRESULT (__stdcall *PFNRESIZEPSEUDOCONSOLE)(HPCON hpc, COORD newSize);\ntypedef HRESULT (__stdcall *PFNCLEARPSEUDOCONSOLE)(HPCON hpc);\ntypedef void (__stdcall *PFNCLOSEPSEUDOCONSOLE)(HPCON hpc);`
    )
    log('conpty.cc: split PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE guard and declare PFN*PSEUDOCONSOLE unconditionally')
    changed = true
  } else if (src.includes('#if 1 /* patched: always declare the RS5 ConPTY fallbacks */')) {
    src = src.replace(
      /#if 1 \/\* patched: always declare the RS5 ConPTY fallbacks \*\/[\s\S]*?#endif/,
      `#ifndef PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE\n#define PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE \\\n  ProcThreadAttributeValue(22, FALSE, TRUE, FALSE)\n#endif\n\ntypedef VOID* HPCON;\ntypedef HRESULT (__stdcall *PFNCREATEPSEUDOCONSOLE)(COORD c, HANDLE hIn, HANDLE hOut, DWORD dwFlags, HPCON* phpcon);\ntypedef HRESULT (__stdcall *PFNRESIZEPSEUDOCONSOLE)(HPCON hpc, COORD newSize);\ntypedef HRESULT (__stdcall *PFNCLEARPSEUDOCONSOLE)(HPCON hpc);\ntypedef void (__stdcall *PFNCLOSEPSEUDOCONSOLE)(HPCON hpc);`
    )
    log('conpty.cc: update fallbacks to guard PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE against redefinition')
    changed = true
  }

  const helper = `static HMODULE getConPtyLibrary() {\n  static HMODULE hLib = nullptr;\n  if (!hLib) {\n    hLib = LoadLibraryExW(L"conpty.dll", nullptr, 0x00001000 /* LOAD_LIBRARY_SEARCH_DEFAULT_DIRS */ | 0x00000200 /* LOAD_LIBRARY_SEARCH_APPLICATION_DIR */);\n    if (!hLib) hLib = LoadLibraryExW(L"conpty.dll", nullptr, 0);\n    if (!hLib) hLib = LoadLibraryExW(L"kernel32.dll", nullptr, 0);\n  }\n  return hLib;\n}\n\n`
  if (src.startsWith(helper)) {
    src = src.slice(helper.length)
    changed = true
  }
  if (!src.includes('getConPtyLibrary()')) {
    if (src.includes('#include "path_util.h"')) {
      src = src.replace('#include "path_util.h"', '#include "path_util.h"\n\n' + helper)
    } else {
      src = helper + src
    }
    src = src.replace(/HANDLE hLibrary = LoadLibraryExW\(L"kernel32\.dll", 0, 0\);/g, 'HMODULE hLibrary = getConPtyLibrary();')
    log('conpty.cc: prefer redistributable conpty.dll over kernel32.dll')
    changed = true
  } else if (!src.includes('#include "path_util.h"\n\nstatic HMODULE getConPtyLibrary()')) {
    // If it was already inserted at the top or elsewhere, ensure it is after headers
    src = src.replace(helper, '')
    src = src.replace('#include "path_util.h"', '#include "path_util.h"\n\n' + helper)
    changed = true
  }

  if (changed) writeFileSync(cc, src)
}

function patchConptyConsoleList() {
  const cc = join(ptyDir, 'src', 'win', 'conpty_console_list.cc')
  if (existsSync(cc)) {
    let src = readFileSync(cc, 'utf8')
    let changed = false

    if (src.includes('const SHORT pid =')) {
      src = src.replace('const SHORT pid =', 'const DWORD pid =')
      log('conpty_console_list.cc: const SHORT pid -> const DWORD pid (support PIDs > 32767)')
      changed = true
    }

    const attachBlock = `  if (!FreeConsole()) {\n    Nan::ThrowError("FreeConsole failed");\n  }\n  if (!AttachConsole(pid)) {\n    Nan::ThrowError("AttachConsole failed");\n  }`
    const attachBlockCrlf = `  if (!FreeConsole()) {\r\n    Nan::ThrowError("FreeConsole failed");\r\n  }\r\n  if (!AttachConsole(pid)) {\r\n    Nan::ThrowError("AttachConsole failed");\r\n  }`

    const safeAttachBlock = `  FreeConsole();\n  if (!AttachConsole(pid)) {\n    v8::Local<v8::Array> fallback = Nan::New<v8::Array>();\n    Nan::Set(fallback, 0, Nan::New<v8::Number>(pid));\n    info.GetReturnValue().Set(fallback);\n    return;\n  }`

    if (src.includes(attachBlock)) {
      src = src.replace(attachBlock, safeAttachBlock)
      log('conpty_console_list.cc: safely fallback on AttachConsole failure')
      changed = true
    } else if (src.includes(attachBlockCrlf)) {
      src = src.replace(attachBlockCrlf, safeAttachBlock.replace(/\n/g, '\r\n'))
      log('conpty_console_list.cc: safely fallback on AttachConsole failure (CRLF)')
      changed = true
    }

    if (changed) writeFileSync(cc, src)
  }

  const agentJs = join(ptyDir, 'lib', 'conpty_console_list_agent.js')
  if (existsSync(agentJs)) {
    let src = readFileSync(agentJs, 'utf8')
    if (src.includes('var consoleProcessList = getConsoleProcessList(shellPid);') && !src.includes('consoleProcessList = [shellPid]')) {
      src = src.replace(
        'var consoleProcessList = getConsoleProcessList(shellPid);',
        'var consoleProcessList;\ntry {\n    consoleProcessList = getConsoleProcessList(shellPid);\n}\ncatch (err) {\n    consoleProcessList = [shellPid];\n}'
      )
      log('conpty_console_list_agent.js: wrap getConsoleProcessList in try/catch')
      writeFileSync(agentJs, src)
    }
  }
}

function patchNodeGyp() {
  const gypFinder = join(root, 'node_modules', 'node-gyp', 'lib', 'find-visualstudio.js')
  if (existsSync(gypFinder)) {
    let src = readFileSync(gypFinder, 'utf8')
    let changed = false
    if (src.includes('if (ret.versionMajor === 17) {')) {
      src = src.replace('if (ret.versionMajor === 17) {', 'if (ret.versionMajor >= 17) {')
      changed = true
    }
    if (src.includes("this.findVSFromSpecifiedLocation([2019, 2022])")) {
      src = src.replace("this.findVSFromSpecifiedLocation([2019, 2022])", "this.findVSFromSpecifiedLocation([2019, 2022, 2026])")
      changed = true
    }
    if (src.includes("this.findNewVS([2019, 2022])")) {
      src = src.replace("this.findNewVS([2019, 2022])", "this.findNewVS([2019, 2022, 2026])")
      changed = true
    }
    if (src.includes("this.findNewVSUsingSetupModule([2019, 2022])")) {
      src = src.replace("this.findNewVSUsingSetupModule([2019, 2022])", "this.findNewVSUsingSetupModule([2019, 2022, 2026])")
      changed = true
    }
    if (changed) {
      writeFileSync(gypFinder, src)
      log('find-visualstudio.js: patched node-gyp to support Visual Studio 18+')
    }
  }
}

patchBindingGyp()
patchConptyCc()
patchConptyConsoleList()
patchNodeGyp()
log('native patches applied')
