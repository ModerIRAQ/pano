import { describe, expect, it } from 'vitest'
import { defaultAppSettings } from '../src/shared/types'
import { normalizeLiveModeSettings, normalizeVoiceSettings } from '../src/main/settings'
import {
  buildLiveSystemPrompt,
  buildLiveToolDefinitions,
  toGeminiFunctionDeclarations
} from '../src/main/live/livePrompt'
import {
  buildGeminiSetupPayload,
  normalizeGeminiModelPath,
  redactApiKey
} from '../src/main/live/geminiLive'
import {
  isGoogleAiHost,
  isLocalHost,
  isOpenRouterHost,
  parseHttpBaseUrl
} from '../src/main/live/urlGuard'
import { redact } from '../src/main/util/redact'

describe('Live Mode & External STT settings normalization', () => {
  it('seeds Google Gemini Live as the starter native provider and OpenRouter as starter External STT', () => {
    const defaults = defaultAppSettings()
    expect(defaults.liveMode.mode).toBe('native')
    expect(defaults.liveMode.nativeProviders.length).toBeGreaterThan(0)
    expect(defaults.liveMode.nativeProviders[0].providerType).toBe('google')
    expect(defaults.liveMode.nativeProviders[0].name).toMatch(/Google Gemini Live/i)

    expect(defaults.voice.sttMode).toBe('windows')
    expect(defaults.voice.externalSttProviders.length).toBeGreaterThan(0)
    expect(defaults.voice.externalSttProviders[0].preset).toBe('openrouter')
    expect(defaults.voice.externalSttProviders[0].transport).toBe('chat-audio')
  })

  it('normalizes missing or out-of-range persisted settings safely', () => {
    const voice = normalizeVoiceSettings(undefined)
    expect(voice.sttMode).toBe('windows')
    expect(voice.externalSttProviders.length).toBeGreaterThanOrEqual(4)
    expect(voice.externalSttProviders.map((p) => p.preset)).toEqual(
      expect.arrayContaining(['openrouter', 'openai', 'groq', 'google'])
    )

    const live = normalizeLiveModeSettings({
      mode: 'chained',
      chained: {
        sttSource: 'external',
        sttProviderId: 'p1',
        vadSilenceMs: 99999,
        brainSource: 'active-ai',
        brainBaseUrl: '',
        brainModel: '',
        brainEncryptedApiKey: '',
        ttsSource: 'browser',
        ttsBaseUrl: '',
        ttsModel: '',
        ttsVoice: '',
        ttsEncryptedApiKey: '',
        ttsRate: 99
      }
    })
    expect(live.mode).toBe('chained')
    expect(live.chained.vadSilenceMs).toBe(3000)
    expect(live.chained.ttsRate).toBe(2)
    expect(live.nativeProviders[0].providerType).toBe('google')
  })
})

describe('Live Mode prompt, tools, and Gemini Live protocol', () => {
  it('exposes full Pano tools including read_terminal and get_workspace_state in Gemini format', () => {
    const tools = buildLiveToolDefinitions()
    const names = tools.map((t) => t.function.name)
    expect(names).toContain('spawn_terminal')
    expect(names).toContain('run_tool')
    expect(names).toContain('open_browser')
    expect(names).toContain('read_terminal')
    expect(names).toContain('get_workspace_state')

    const geminiDecls = toGeminiFunctionDeclarations(tools)
    expect(geminiDecls.length).toBe(tools.length)
    const runTool = geminiDecls.find((d) => d.name === 'run_tool')
    expect(runTool?.parameters?.type).toBe('OBJECT')
  })

  it('builds a Pano-aware system prompt with live workspace snapshot', () => {
    const prompt = buildLiveSystemPrompt(
      {
        activeWorkspace: { uid: 'w1', name: 'pano', path: 'F:\\My Apps\\pano' },
        workspaces: [{ uid: 'w1', name: 'pano', path: 'F:\\My Apps\\pano' }],
        terminals: [
          {
            uid: 't1',
            nickname: 'anvil',
            shellName: 'pwsh',
            foregroundProcessName: 'claude',
            isRunning: true,
            isActive: true
          }
        ],
        browsers: [{ uid: 'b1', nickname: 'prism', url: 'https://example.com', isActive: false }],
        tools: [{ name: 'Claude Code', command: 'claude', shell: '', workingDirectory: '', launchDirectly: true }]
      },
      'Keep replies super short.'
    )

    expect(prompt).toContain('Pano Live')
    expect(prompt).toContain('anvil')
    expect(prompt).toContain('prism')
    expect(prompt).toContain('Claude Code')
    expect(prompt).toContain('Keep replies super short.')
  })

  it('normalizes Gemini model paths, builds setup payload, and redacts API keys', () => {
    expect(normalizeGeminiModelPath('gemini-2.5-flash-native-audio-preview-12-2025')).toBe(
      'models/gemini-2.5-flash-native-audio-preview-12-2025'
    )
    expect(normalizeGeminiModelPath('models/gemini-3.8-live')).toBe('models/gemini-3.8-live')

    const payload = buildGeminiSetupPayload({
      apiKey: 'AIzaSecretKey12345',
      model: 'gemini-3.8-live',
      voiceName: 'Puck',
      systemPrompt: 'Hello Pano',
      tools: toGeminiFunctionDeclarations(buildLiveToolDefinitions()),
      bargeIn: true
    })
    const setup = payload.setup as Record<string, unknown>
    expect(setup.model).toBe('models/gemini-3.8-live')
    expect(setup.contextWindowCompression).toBeDefined()
    expect(setup.sessionResumption).toBeDefined()

    const redacted = redactApiKey(
      'Failed wss://example.com?key=AIzaSecretKey12345&foo=1 with AIzaSecretKey12345',
      'AIzaSecretKey12345'
    )
    expect(redacted).not.toContain('AIzaSecretKey12345')
    expect(redacted).toContain('[REDACTED]')
  })
})

describe('Live Mode & External STT security guards', () => {
  it('rejects non-HTTP(S) schemes and embedded credentials in base URLs', () => {
    expect(parseHttpBaseUrl('https://openrouter.ai/api/v1/').ok).toBe(true)
    expect(parseHttpBaseUrl('http://127.0.0.1:8880/v1').ok).toBe(true)
    expect(parseHttpBaseUrl('file:///C:/Windows/System32').ok).toBe(false)
    expect(parseHttpBaseUrl('javascript:alert(1)').ok).toBe(false)
    expect(parseHttpBaseUrl('https://user:pass@openrouter.ai/api/v1').ok).toBe(false)
    expect(parseHttpBaseUrl('').ok).toBe(false)
  })

  it('prevents host-spoofing on same-host API key inheritance', () => {
    expect(isOpenRouterHost('https://openrouter.ai/api/v1')).toBe(true)
    expect(isOpenRouterHost('https://api.openrouter.ai/v1')).toBe(true)
    expect(isOpenRouterHost('http://openrouter.ai/api/v1')).toBe(false)
    expect(isOpenRouterHost('https://evil.example/openrouter.ai/v1')).toBe(false)
    expect(isOpenRouterHost('https://openrouter.ai.evil.example/v1')).toBe(false)

    expect(isGoogleAiHost('https://generativelanguage.googleapis.com/v1beta/openai')).toBe(true)
    expect(isGoogleAiHost('http://generativelanguage.googleapis.com/v1beta')).toBe(false)
    expect(isGoogleAiHost('https://evil.example/generativelanguage.googleapis.com')).toBe(false)

    expect(isLocalHost('http://127.0.0.1:11434/v1')).toBe(true)
    expect(isLocalHost('http://localhost:8880/v1')).toBe(true)
    expect(isLocalHost('https://evil.example/localhost')).toBe(false)
  })

  it('redacts Groq, ElevenLabs, header keys, and query-string API keys', () => {
    expect(redact('failed with gsk_1234567890abcdef')).not.toContain('1234567890abcdef')
    expect(redact('failed with sk_9876543210fedcba')).not.toContain('9876543210fedcba')
    expect(redact('xi-api-key: secretvalue123')).not.toContain('secretvalue123')
    expect(redact('x-goog-api-key: secretvalue456')).not.toContain('secretvalue456')
    expect(redact('wss://generativelanguage.googleapis.com/ws?key=mySecretKey123&a=1')).not.toContain(
      'mySecretKey123'
    )
  })
})
