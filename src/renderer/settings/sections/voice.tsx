/**
 * Voice AI — speech in, and the room for speech out.
 *
 * Built around the real service rather than a promise: the button toggles the
 * same Windows recogniser the capsule's mic drives (`SpeechService` in main),
 * and the status line reports what that service last said — including why it
 * failed, which is the question someone actually has when the mic does
 * nothing.
 */
import { useCallback, useEffect, useState } from 'react'
import { SettingRow } from '../controls'
import type { SettingsEntry } from '../registry'

export function useVoiceEntries(): SettingsEntry[] {
  const [listening, setListening] = useState(false)
  const [status, setStatus] = useState('Ready when you are.')

  /*
   * The recogniser is one global service; every window hears the same events,
   * so this stays honest when the toggle is used from the capsule instead.
   */
  useEffect(() => {
    return window.pano.shell.onSpeech((message) => {
      if (message.kind === 'final') {
        setStatus('Heard you — the text went to the AI capsule.')
        return
      }
      if (message.kind !== 'state') return
      if (message.state === 'started') {
        setListening(true)
        setStatus('Listening…')
      } else if (message.state === 'stopped') {
        setListening(false)
        setStatus('Stopped.')
      } else if (message.state === 'failed') {
        setListening(false)
        setStatus(`Unavailable — ${message.message ?? 'unknown reason'}.`)
      }
    })
  }, [])

  const toggle = useCallback(async () => {
    const result = await window.pano.shell.toggleDictation()
    setListening(result.isListening)
    if (!result.supported) {
      setStatus('No speech engine on this machine — type your prompt instead.')
      return
    }
    setStatus(result.isListening ? 'Listening…' : 'Stopped.')
  }, [])

  return [
    {
      id: 'voice.dictation',
      group: 'voice',
      title: 'Dictation',
      description: "Windows' own speech recogniser — the same engine the capsule's mic drives.",
      keywords: ['speech', 'microphone', 'mic', 'dictation', 'stt', 'transcription', 'voice'],
      render: () => (
        <SettingRow
          title="Dictation"
          description={`Windows' own speech recogniser — the same engine the capsule's mic drives. ${status}`}
          control={
            <button className="btn btn-ghost" onClick={() => void toggle()}>
              {listening ? 'Stop listening' : 'Start listening'}
            </button>
          }
        />
      )
    },
    {
      id: 'voice.notes',
      group: 'voice',
      title: 'How voice fits',
      description: 'Where the mic lives and what it writes to.',
      keywords: ['capsule', 'compose', 'composer'],
      render: () => (
        <div className="stg-hint-row">
          <span className="stg-hint">
            The mic lives in the AI capsule; dictation composes with typing instead of replacing what is
            already in the prompt.
          </span>
        </div>
      )
    }
  ]
}
