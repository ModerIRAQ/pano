/**
 * Renderer Web Audio engine for Live Mode and External STT.
 *
 * Handles:
 *  - Microphone capture with echo cancellation & noise suppression
 *  - Linear resampling to 16 kHz mono PCM16 for Gemini Live and WAV encoding
 *  - Real-time mic level metering (0..1) for reactive animations
 *  - Client-side VAD utterance segmentation for Chained Live mode
 *  - Gapless 24 kHz PCM16 scheduled playback + encoded MP3/WAV playback + Web Speech TTS
 *  - Instant playback flush on barge-in
 */

const TARGET_INPUT_RATE = 16_000
const GEMINI_OUTPUT_RATE = 24_000
/** Cap buffered audio chunks (~2 min at ~85ms/frame) so an open mic cannot grow RAM unbounded. */
const MAX_RECORDED_CHUNKS = 1400

// ---------------------------------------------------------------------------
// PCM / WAV / Base64 helpers
// ---------------------------------------------------------------------------

export function downsampleTo16kPcm16(input: Float32Array, inputRate: number): Int16Array {
  if (inputRate === TARGET_INPUT_RATE) {
    const out = new Int16Array(input.length)
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]))
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
    }
    return out
  }
  const ratio = inputRate / TARGET_INPUT_RATE
  const outLength = Math.max(1, Math.floor(input.length / ratio))
  const out = new Int16Array(outLength)
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio
    const idx = Math.floor(srcPos)
    const frac = srcPos - idx
    const s0 = input[idx] ?? 0
    const s1 = input[Math.min(idx + 1, input.length - 1)] ?? s0
    const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac))
    out[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff)
  }
  return out
}

export function int16ToBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

/** Wraps 16 kHz mono PCM16 chunks in a standard RIFF WAVE header and returns base64. */
export function encodeWavPcm16Base64(chunks: Int16Array[], sampleRate = TARGET_INPUT_RATE): string {
  let totalSamples = 0
  for (const c of chunks) totalSamples += c.length
  const dataBytes = totalSamples * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)

  const writeAscii = (offset: number, str: string): void => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
  }

  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM fmt chunk size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)

  const pcmOut = new Int16Array(buffer, 44, totalSamples)
  let offset = 0
  for (const c of chunks) {
    pcmOut.set(c, offset)
    offset += c.length
  }

  const bytes = new Uint8Array(buffer)
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary)
}

function computeRms(samples: Float32Array): number {
  let sum = 0
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]
    sum += v * v
  }
  return Math.sqrt(sum / Math.max(1, samples.length))
}

// ---------------------------------------------------------------------------
// Live Mic Capture (Native streaming + Chained VAD)
// ---------------------------------------------------------------------------

export interface LiveCaptureOptions {
  mode: 'native' | 'chained'
  vadSilenceMs?: number
  onLevel?(level: number): void
  onPcm16Chunk?(pcm16Base64: string): void
  onUtteranceWav?(wavBase64: string): void
  onSpeechStart?(): void
}

export class LiveAudioCapture {
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private processor: ScriptProcessorNode | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private muted = false
  private running = false

  // Chained VAD state
  private speaking = false
  private speechChunks: Int16Array[] = []
  private preRollChunks: Int16Array[] = []
  private lastSpeechAt = 0
  private speechStartedAt = 0

  constructor(private options: LiveCaptureOptions) {}

  get isMuted(): boolean {
    return this.muted
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    if (muted) {
      this.options.onLevel?.(0)
      this.speaking = false
      this.speechChunks = []
    }
  }

  async start(): Promise<void> {
    if (this.running) return
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    })
    this.stream = stream
    const ctx = new AudioContext()
    this.ctx = ctx
    if (ctx.state === 'suspended') await ctx.resume()

    const source = ctx.createMediaStreamSource(stream)
    // 4096 samples at 48kHz ≈ 85ms per frame — low latency, zero AudioWorklet bundle path issues.
    const processor = ctx.createScriptProcessor(4096, 1, 1)
    const silentGain = ctx.createGain()
    silentGain.gain.value = 0

    processor.onaudioprocess = (event) => {
      if (!this.running || this.muted) return
      const input = event.inputBuffer.getChannelData(0)
      const rms = computeRms(input)
      const level = Math.min(1, rms * 6.5)
      this.options.onLevel?.(level)

      const pcm16 = downsampleTo16kPcm16(input, ctx.sampleRate)

      if (this.options.mode === 'native') {
        this.options.onPcm16Chunk?.(int16ToBase64(pcm16))
        return
      }

      // Chained mode VAD
      const now = performance.now()
      const threshold = 0.018
      const silenceMs = this.options.vadSilenceMs ?? 950

      if (rms >= threshold) {
        if (!this.speaking) {
          this.speaking = true
          this.speechStartedAt = now
          this.speechChunks = [...this.preRollChunks]
          this.options.onSpeechStart?.()
        }
        this.lastSpeechAt = now
        if (this.speechChunks.length < MAX_RECORDED_CHUNKS) {
          this.speechChunks.push(pcm16)
        }
      } else if (this.speaking) {
        if (this.speechChunks.length < MAX_RECORDED_CHUNKS) {
          this.speechChunks.push(pcm16)
        }
        if (now - this.lastSpeechAt >= silenceMs) {
          const duration = now - this.speechStartedAt
          const captured = this.speechChunks
          this.speaking = false
          this.speechChunks = []
          this.preRollChunks = []
          // Ignore tiny transient clicks < 280ms
          if (duration >= 280 && captured.length > 0) {
            this.options.onUtteranceWav?.(encodeWavPcm16Base64(captured))
          }
        }
      } else {
        // Keep ~250ms pre-roll so word beginnings are never clipped.
        this.preRollChunks.push(pcm16)
        if (this.preRollChunks.length > 3) this.preRollChunks.shift()
      }
    }

    source.connect(processor)
    processor.connect(silentGain)
    silentGain.connect(ctx.destination)

    this.source = source
    this.processor = processor
    this.running = true
  }

  stop(): void {
    this.running = false
    this.speaking = false
    this.speechChunks = []
    this.preRollChunks = []
    this.options.onLevel?.(0)

    try {
      this.processor?.disconnect()
      this.source?.disconnect()
    } catch {
      /* ignore */
    }
    this.processor = null
    this.source = null

    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop()
      this.stream = null
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {})
      this.ctx = null
    }
  }
}

// ---------------------------------------------------------------------------
// One-shot External STT Recorder (for AI Capsule dictation mic)
// ---------------------------------------------------------------------------

export class ExternalSttRecorder {
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private processor: ScriptProcessorNode | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private chunks: Int16Array[] = []
  private recording = false

  get isRecording(): boolean {
    return this.recording
  }

  async start(): Promise<void> {
    if (this.recording) return
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
    })
    const ctx = new AudioContext()
    if (ctx.state === 'suspended') await ctx.resume()
    const source = ctx.createMediaStreamSource(stream)
    const processor = ctx.createScriptProcessor(4096, 1, 1)
    const silentGain = ctx.createGain()
    silentGain.gain.value = 0

    this.chunks = []
    processor.onaudioprocess = (event) => {
      if (!this.recording || this.chunks.length >= MAX_RECORDED_CHUNKS) return
      const input = event.inputBuffer.getChannelData(0)
      this.chunks.push(downsampleTo16kPcm16(input, ctx.sampleRate))
    }

    source.connect(processor)
    processor.connect(silentGain)
    silentGain.connect(ctx.destination)

    this.stream = stream
    this.ctx = ctx
    this.source = source
    this.processor = processor
    this.recording = true
  }

  stopAndEncodeWav(): string {
    this.recording = false
    const captured = this.chunks
    this.chunks = []
    try {
      this.processor?.disconnect()
      this.source?.disconnect()
    } catch {
      /* ignore */
    }
    this.processor = null
    this.source = null
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop()
      this.stream = null
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {})
      this.ctx = null
    }
    if (captured.length === 0) return ''
    return encodeWavPcm16Base64(captured)
  }
}

// ---------------------------------------------------------------------------
// Gapless Playback Engine (24kHz PCM + Encoded MP3/WAV + Web Speech)
// ---------------------------------------------------------------------------

export class LiveAudioPlayer {
  private ctx: AudioContext | null = null
  private nextTime = 0
  private activeSources = new Set<AudioBufferSourceNode>()
  private endTimer: number | null = null

  constructor(private onPlaybackEnded?: () => void) {}

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioContext({ sampleRate: GEMINI_OUTPUT_RATE })
      this.nextTime = 0
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume()
    }
    return this.ctx
  }

  enqueuePcm24k(base64: string): void {
    const bytes = base64ToUint8Array(base64)
    if (bytes.byteLength < 2) return
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const sampleCount = Math.floor(bytes.byteLength / 2)
    const floats = new Float32Array(sampleCount)
    for (let i = 0; i < sampleCount; i++) {
      floats[i] = view.getInt16(i * 2, true) / 32768
    }

    const ctx = this.ensureContext()
    const audioBuffer = ctx.createBuffer(1, sampleCount, GEMINI_OUTPUT_RATE)
    audioBuffer.getChannelData(0).set(floats)

    const source = ctx.createBufferSource()
    source.buffer = audioBuffer
    source.connect(ctx.destination)

    const now = ctx.currentTime
    const startAt = Math.max(now + 0.015, this.nextTime)
    this.nextTime = startAt + audioBuffer.duration

    this.activeSources.add(source)
    if (this.endTimer !== null) {
      window.clearTimeout(this.endTimer)
      this.endTimer = null
    }

    source.onended = () => {
      this.activeSources.delete(source)
      if (this.activeSources.size === 0) {
        this.scheduleEndedCallback()
      }
    }
    source.start(startAt)
  }

  async playEncoded(base64: string): Promise<void> {
    const bytes = base64ToUint8Array(base64)
    const ctx = this.ensureContext()
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const decoded = await ctx.decodeAudioData(copy)
    const source = ctx.createBufferSource()
    source.buffer = decoded
    source.connect(ctx.destination)

    this.activeSources.add(source)
    if (this.endTimer !== null) {
      window.clearTimeout(this.endTimer)
      this.endTimer = null
    }
    source.onended = () => {
      this.activeSources.delete(source)
      if (this.activeSources.size === 0) {
        this.onPlaybackEnded?.()
      }
    }
    source.start()
  }

  speakBrowserTts(text: string, rate = 1.05, voiceName?: string): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.onPlaybackEnded?.()
      return
    }
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.rate = Math.min(2, Math.max(0.5, rate))
    if (voiceName) {
      const found = window.speechSynthesis.getVoices().find((v) => v.name === voiceName)
      if (found) utterance.voice = found
    }
    utterance.onend = () => this.onPlaybackEnded?.()
    utterance.onerror = () => this.onPlaybackEnded?.()
    window.speechSynthesis.speak(utterance)
  }

  flush(): void {
    if (this.endTimer !== null) {
      window.clearTimeout(this.endTimer)
      this.endTimer = null
    }
    for (const src of this.activeSources) {
      try {
        src.onended = null
        src.stop()
      } catch {
        /* already stopped */
      }
    }
    this.activeSources.clear()
    this.nextTime = 0
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
  }

  dispose(): void {
    this.flush()
    if (this.ctx) {
      void this.ctx.close().catch(() => {})
      this.ctx = null
    }
  }

  private scheduleEndedCallback(): void {
    if (this.endTimer !== null) window.clearTimeout(this.endTimer)
    this.endTimer = window.setTimeout(() => {
      this.endTimer = null
      if (this.activeSources.size === 0) {
        this.onPlaybackEnded?.()
      }
    }, 220)
  }
}
