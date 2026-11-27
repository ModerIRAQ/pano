/**
 * Windows dictation.
 *
 * The Avalonia build had a `WindowsSpeechService`; reproducing it needs no
 * native addon. `System.Speech.Recognition.SpeechRecognitionEngine` with a
 * `DictationGrammar` recognises free-form dictation, and PowerShell exposes it.
 *
 * The catch is that recognition is *push* based: the engine raises
 * `SpeechRecognized` whenever it hears something, so this has to be a long-lived
 * child process with a line protocol rather than one `execFileSync` per phrase —
 * starting a recogniser costs ~1 s, which would make it useless.
 *
 * Protocol (stdin -> stdout, one JSON object per line):
 *   {"cmd":"start"}   -> {"type":"ready"} | {"type":"error","message":…}
 *   {"cmd":"stop"}    -> {"type":"stopped"}
 *   <- {"type":"partial","text":…}
 *   <- {"type":"final","text":…}
 *
 * Not implemented elsewhere: on a platform without System.Speech the toggle
 * reports `supported: false` and the caller shows an honest message rather than a
 * button that does nothing.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { Log } from './util/log'

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech

$engine = $null
$listener = $null

function Send($obj) { [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress)); [Console]::Out.Flush() }

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $msg = $line | ConvertFrom-Json

    switch ($msg.cmd) {
        'start' {
            if ($engine) { continue }
            try {
                # The default culture follows the user's input language.
                $culture = [System.Globalization.CultureInfo]::CurrentUICulture.Name
                $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($culture)
                $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
                $engine.SetConfidenceModel(
                    (New-Object System.Speech.Recognition.SemanticConfidenceModel -Exemplar $engine.DefaultRecognizer),
                    0.01)
                $engine.AudioStateChanged += { param($s, $e)
                    $state = $e.AudioState.ToString()
                    if ($state -ne 'Recognizing') {
                        Send @{ type = 'state'; state = $state }
                    }
                }
                $engine.SpeechRecognized += { param($s, $e)
                    Send @{ type = 'final'; text = $e.Result.Text }
                }
                $engine.SpeechHypothesized += { param($s, $e)
                    Send @{ type = 'partial'; text = $e.Result.Text }
                }
                $engine.RecognitionError += { param($s, $e)
                    Send @{ type = 'error'; message = $e.ErrorKind.ToString() }
                }
                $engine.RecognizeAsync([System.Threading.RecognitionMode]::Multiple)
                Send @{ type = 'ready' }
            } catch {
                $engine = $null
                Send @{ type = 'error'; message = $_.Exception.Message }
            }
        }
        'stop' {
            if ($engine) {
                try { $engine.StopRecognizing() } catch {}
                $engine.Dispose()
                $engine = $null
            }
            Send @{ type = 'stopped' }
        }
    }
}
`

export interface SpeechEvents {
  /** Interim hypothesis; safe to show as greyed-out text. */
  partial(text: string): void
  /** A recognised phrase. */
  final(text: string): void
  /** Microphone state changed: 'started' | 'stopped'. */
  state(state: string): void
  /** Something went wrong; the listener stops. */
  failed(message: string): void
}

export class SpeechService extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private starting = false
  private listening = false

  constructor(private events: SpeechEvents) {
    super()
  }

  get supported(): boolean {
    return process.platform === 'win32'
  }

  get isListening(): boolean {
    return this.listening
  }

  /** @returns the state after the toggle. */
  async toggle(): Promise<{ isListening: boolean; supported: boolean }> {
    if (!this.supported) return { isListening: false, supported: false }
    if (this.listening || this.starting) {
      this.stop()
      return { isListening: false, supported: true }
    }
    await this.start()
    return { isListening: this.listening, supported: true }
  }

  private start(): Promise<void> {
    if (!this.supported || this.child) return Promise.resolve()
    this.starting = true

    return new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        this.starting = false
        resolve()
      }

      let child: ChildProcessWithoutNullStreams
      try {
        child = spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            '-',
            '-InputFormat',
            'Text'
          ],
          { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
        )
      } catch (err) {
        Log.warn('Speech: could not start PowerShell', err)
        this.events.failed((err as Error).message)
        finish()
        return
      }

      this.child = child
      // The recogniser script is fed over stdin rather than argv: it is long and
      // argv has a length limit that Windows enforces at ~32k.
      child.stdin.write(SCRIPT)
      child.stdin.write('\n')

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        this.buffer += chunk
        let index = this.buffer.indexOf('\n')
        while (index >= 0) {
          const line = this.buffer.slice(0, index).trim()
          this.buffer = this.buffer.slice(index + 1)
          if (line) this.handleLine(line, finish)
          index = this.buffer.indexOf('\n')
        }
      })

      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => Log.warn(`Speech: ${chunk.trim()}`))

      child.on('error', (err) => {
        this.events.failed(err.message)
        this.reset()
        finish()
      })

      child.on('exit', (code) => {
        // A non-zero exit before 'ready' means dictation is unavailable here.
        if (!this.listening && code !== 0) {
          this.events.failed(`the speech recogniser exited with code ${code}`)
        }
        this.reset()
        finish()
      })

      // Do not wait forever: a machine with no microphone must not hang the UI.
      setTimeout(() => {
        if (!this.listening && this.child) {
          this.events.failed('the speech recogniser did not start within 8 seconds')
          this.stop()
          finish()
        }
      }, 8000)
    })
  }

  private handleLine(line: string, finish: () => void): void {
    let message: Record<string, unknown>
    try {
      message = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }
    switch (message.type) {
      case 'ready':
        this.listening = true
        this.starting = false
        this.events.state('started')
        finish()
        break
      case 'stopped':
        this.listening = false
        this.events.state('stopped')
        finish()
        break
      case 'partial':
        this.events.partial(String(message.text ?? ''))
        break
      case 'final':
        this.events.final(String(message.text ?? ''))
        break
      case 'state':
        this.events.state(String(message.state ?? ''))
        break
      case 'error': {
        const text = String(message.message ?? 'unknown error')
        // 'NoAudio' / 'AudioTimeout' are routine: the user simply stopped talking.
        if (/noaudio|audiotimeout/i.test(text)) {
          this.events.partial('')
        } else {
          Log.warn(`Speech: ${text}`)
        }
        break
      }
      default:
        break
    }
  }

  stop(): void {
    this.listening = false
    const child = this.child
    if (!child) return
    try {
      child.stdin.write('{"cmd":"stop"}\n')
    } catch {
      /* the child is already gone */
    }
    // Give the recogniser a moment to dispose cleanly, then insist.
    setTimeout(() => {
      if (this.child === child) {
        try {
          child.kill()
        } catch {
          /* already exited */
        }
        this.reset()
      }
    }, 1200)
  }

  private reset(): void {
    this.child = null
    this.listening = false
    this.starting = false
    this.buffer = ''
  }

  dispose(): void {
    this.listening = false
    const child = this.child
    this.reset()
    if (!child) return
    try {
      child.stdin.write('{"cmd":"stop"}\n')
    } catch {
      /* already closed */
    }
    try {
      child.kill()
    } catch {
      /* already exited */
    }
  }
}