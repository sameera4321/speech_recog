import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LANGUAGES, DEFAULT_LANGUAGE, findLanguage } from './languages.js'
import { blobToWav, isRecordingSupported } from './lib/audio.js'

const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '')
const MAX_HISTORY = 24
const MAX_RECORD_SECONDS = 30

const SUGGESTIONS = [
  'What is artificial intelligence?',
  'Explain Wi-Fi like I am five.',
  'Write a Python function to reverse a string.',
  'Summarise the causes of the French Revolution.',
]

function uid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function formatTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

async function readError(response) {
  let detail = ''
  try {
    const data = await response.json()
    detail = data.detail || data.message || ''
  } catch {
    detail = ''
  }
  if (detail) return detail
  if (response.status === 429) return 'The AI is rate limited right now. Please wait a moment and try again.'
  if (response.status === 401 || response.status === 403) return 'The server could not authenticate with the AI provider. Check the backend API key.'
  if (response.status === 503) return 'The AI service is temporarily unavailable. Please try again shortly.'
  return `Request failed (HTTP ${response.status}). Is the backend running on ${API_BASE}?`
}

export default function App() {
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [languageCode, setLanguageCode] = useState(DEFAULT_LANGUAGE.code)
  const [busy, setBusy] = useState(false)
  const [recording, setRecording] = useState(false)
  const [muted, setMuted] = useState(false)
  const [error, setError] = useState(null)
  const [theme, setTheme] = useState('dark')
  const [health, setHealth] = useState(null)
  const [voicesReady, setVoicesReady] = useState(false)

  const busyRef = useRef(false)
  const mutedRef = useRef(false)
  const recorderRef = useRef(null)
  const chunksRef = useRef([])
  const streamRef = useRef(null)
  const recordTimerRef = useRef(null)
  const scrollRef = useRef(null)
  const textareaRef = useRef(null)

  const language = useMemo(() => findLanguage(languageCode), [languageCode])

  useEffect(() => {
    mutedRef.current = muted
    if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
  }, [muted])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  useEffect(() => {
    let alive = true
    fetch(`${API_BASE}/api/health`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (alive) setHealth(data)
      })
      .catch(() => {
        if (alive) setHealth({ status: 'unreachable', ai_configured: false })
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!('speechSynthesis' in window)) return undefined
    const load = () => setVoicesReady(true)
    load()
    window.speechSynthesis.addEventListener('voiceschanged', load)
    return () => window.speechSynthesis.removeEventListener('voiceschanged', load)
  }, [])

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [messages, busy, recording])

  useEffect(
    () => () => {
      if (recordTimerRef.current) clearTimeout(recordTimerRef.current)
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop()
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop())
      }
      if ('speechSynthesis' in window) window.speechSynthesis.cancel()
    },
    [],
  )

  const speak = useCallback((text, locale) => {
    if (!text) return
    if (!('speechSynthesis' in window)) {
      setError('This browser does not support text-to-speech. The answer is displayed in the chat instead.')
      return
    }
    if (mutedRef.current) return
    const synth = window.speechSynthesis
    synth.cancel()
    const utterance = new SpeechSynthesisUtterance(text)
    const voices = synth.getVoices()
    const target = (locale || 'en-US').toLowerCase()
    const primary = target.split('-')[0]
    const exact = voices.find((v) => v.lang.toLowerCase() === target)
    const sameLanguage = voices.find((v) => v.lang.toLowerCase().startsWith(primary))
    const fallback = voices.find((v) => v.lang.toLowerCase().startsWith('en'))
    const chosen = exact || sameLanguage || fallback
    if (chosen) utterance.voice = chosen
    utterance.lang = exact?.lang || sameLanguage?.lang || chosen?.lang || target
    utterance.rate = 1
    utterance.pitch = 1
    synth.speak(utterance)
  }, [])

  const sendText = useCallback(
    async (rawText) => {
      const text = (rawText || '').trim()
      if (!text || busyRef.current) return
      busyRef.current = true
      setBusy(true)
      setError(null)
      setInput('')

      const userMessage = { id: uid(), role: 'user', content: text, locale: language.locale, at: new Date().toISOString() }
      const history = messages
        .slice(-MAX_HISTORY)
        .map((m) => ({ role: m.role, content: m.content }))
      setMessages((prev) => [...prev, userMessage])

      try {
        const res = await fetch(`${API_BASE}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: text,
            history,
            output_language: language.label,
            output_locale: language.locale,
          }),
        })
        if (!res.ok) throw new Error(await readError(res))
        const data = await res.json()
        const reply = (data.response || '').trim()
        if (!reply) throw new Error('The AI returned an empty answer. Please try again.')
        const aiMessage = {
          id: uid(),
          role: 'assistant',
          content: reply,
          locale: data.output_locale || language.locale,
          at: new Date().toISOString(),
        }
        setMessages((prev) => [...prev, aiMessage])
        speak(reply, aiMessage.locale)
      } catch (err) {
        setError(err.message || 'Something went wrong while contacting the AI.')
      } finally {
        busyRef.current = false
        setBusy(false)
        textareaRef.current?.focus()
      }
    },
    [language, messages, speak],
  )

  const stopRecording = useCallback(() => {
    if (recordTimerRef.current) {
      clearTimeout(recordTimerRef.current)
      recordTimerRef.current = null
    }
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop()
    }
  }, [])

  const startRecording = useCallback(async () => {
    if (busyRef.current || recording) return
    if (!isRecordingSupported()) {
      setError('Audio recording is not supported in this browser. Try Chrome or Edge, or type your message instead.')
      return
    }
    setError(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      })
      streamRef.current = stream
      chunksRef.current = []
      const recorder = new MediaRecorder(stream)
      recorderRef.current = recorder

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data)
      }

      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop())
        streamRef.current = null
        recorderRef.current = null
        setRecording(false)

        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        chunksRef.current = []
        if (!blob.size) {
          setError('No audio was captured. Please try recording again.')
          return
        }

        busyRef.current = true
        setBusy(true)
        try {
          const wav = await blobToWav(blob)
          const form = new FormData()
          const filename = wav.type === 'audio/wav' ? 'recording.wav' : 'recording.webm'
          form.append('audio', wav, filename)
          form.append('history', JSON.stringify(messages.slice(-MAX_HISTORY).map((m) => ({ role: m.role, content: m.content }))))
          form.append('output_language', language.label)
          form.append('output_locale', language.locale)

          const res = await fetch(`${API_BASE}/api/voice`, { method: 'POST', body: form })
          if (!res.ok) throw new Error(await readError(res))
          const data = await res.json()
          const reply = (data.response || '').trim()
          if (!reply) throw new Error('The AI could not understand the recording. Please try again.')

          const userMessage = {
            id: uid(),
            role: 'user',
            content: '🎤 Voice message',
            locale: language.locale,
            at: new Date().toISOString(),
          }
          const aiMessage = {
            id: uid(),
            role: 'assistant',
            content: reply,
            locale: data.output_locale || language.locale,
            at: new Date().toISOString(),
          }
          setMessages((prev) => [...prev, userMessage, aiMessage])
          speak(reply, aiMessage.locale)
        } catch (err) {
          setError(err.message || 'Voice request failed.')
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      recorder.start()
      setRecording(true)
      recordTimerRef.current = setTimeout(stopRecording, MAX_RECORD_SECONDS * 1000)
    } catch (err) {
      setRecording(false)
      const name = err?.name || ''
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setError('Microphone permission was denied. Allow microphone access in your browser settings and try again.')
      } else if (name === 'NotFoundError') {
        setError('No microphone was found on this device.')
      } else {
        setError(`Could not start recording: ${err?.message || 'unknown error'}`)
      }
    }
  }, [language, messages, recording, speak, stopRecording])

  const clearChat = useCallback(() => {
    setMessages([])
    setError(null)
    setInput('')
    if ('speechSynthesis' in window) window.speechSynthesis.cancel()
  }, [])

  const onKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      sendText(input)
    }
  }

  const aiStatus = (() => {
    if (!health) return { label: 'Checking AI…', ok: null }
    if (health.status === 'unreachable') return { label: 'Backend offline', ok: false }
    if (!health.ai_configured) return { label: 'AI key missing', ok: false }
    return { label: `AI ready · ${health.model}`, ok: true }
  })()

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            वा
          </span>
          <div className="brand-text">
            <h1>VAANI</h1>
            <p>Multilingual AI voice assistant</p>
          </div>
        </div>

        <div className="controls">
          <span className={`status-pill ${aiStatus.ok === null ? 'idle' : aiStatus.ok ? 'ok' : 'bad'}`} title={aiStatus.label}>
            <span className="dot" aria-hidden="true" />
            {aiStatus.label}
          </span>

          <label className="lang-picker">
            <span className="sr-only">Response language</span>
            <select
              value={languageCode}
              onChange={(event) => setLanguageCode(event.target.value)}
              aria-label="Response language"
            >
              {LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="icon-btn"
            onClick={() => setMuted((prev) => !prev)}
            aria-pressed={muted}
            title={muted ? 'Unmute spoken replies' : 'Mute spoken replies'}
          >
            {muted ? '🔇' : '🔊'}
            <span className="sr-only">{muted ? 'Unmute' : 'Mute'}</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            title="Toggle light / dark mode"
          >
            {theme === 'dark' ? '☀️' : '🌙'}
            <span className="sr-only">Toggle theme</span>
          </button>

          <button type="button" className="icon-btn" onClick={clearChat} title="Clear conversation">
            🗑️<span className="sr-only">Clear chat</span>
          </button>
        </div>
      </header>

      <main className="chat" ref={scrollRef}>
        {messages.length === 0 && !busy && (
          <section className="welcome">
            <div className="welcome-orb" aria-hidden="true">
              वा
            </div>
            <h2>Namaste, I am VAANI</h2>
            <p>
              Type or speak in <strong>any language</strong>. Choose the language you want me to reply in — the two are
              completely independent.
            </p>
            <div className="suggestions">
              {SUGGESTIONS.map((text) => (
                <button key={text} type="button" className="chip" onClick={() => sendText(text)}>
                  {text}
                </button>
              ))}
            </div>
            <p className="hint">
              Replying in <strong>{language.label}</strong> · {voicesReady ? 'speech ready' : 'loading voices…'}
            </p>
          </section>
        )}

        {messages.map((message) => (
          <article key={message.id} className={`msg ${message.role}`}>
            <div className="avatar" aria-hidden="true">
              {message.role === 'user' ? 'You' : 'व'}
            </div>
            <div className="bubble-wrap">
              <div className="bubble">{message.content}</div>
              <div className="meta">
                <span>{formatTime(message.at)}</span>
                {message.role === 'assistant' && (
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => speak(message.content, message.locale || language.locale)}
                    title="Replay this answer"
                  >
                    🔊 Replay
                  </button>
                )}
              </div>
            </div>
          </article>
        ))}

        {busy && (
          <article className="msg assistant">
            <div className="avatar" aria-hidden="true">
              व
            </div>
            <div className="bubble-wrap">
              <div className="bubble typing" aria-label="VAANI is thinking">
                <span />
                <span />
                <span />
              </div>
              <div className="meta">
                <span>{recording ? 'Processing your voice…' : 'Thinking…'}</span>
              </div>
            </div>
          </article>
        )}
      </main>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            ✕
          </button>
        </div>
      )}

      <footer className="composer">
        {recording && (
          <div className="recording-bar" role="status">
            <span className="pulse" aria-hidden="true" />
            Recording… tap the microphone again to send (auto-stops after {MAX_RECORD_SECONDS}s)
          </div>
        )}
        <div className="composer-row">
          <textarea
            ref={textareaRef}
            value={input}
            rows={1}
            placeholder={`Message VAANI in any language… (reply in ${language.label})`}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={onKeyDown}
            disabled={busy}
            aria-label="Message"
          />
          <button
            type="button"
            className={`mic-btn ${recording ? 'active' : ''}`}
            onClick={recording ? stopRecording : startRecording}
            disabled={busy && !recording}
            title={recording ? 'Stop and send' : 'Record a voice message'}
            aria-label={recording ? 'Stop recording' : 'Start recording'}
          >
            {recording ? '⏹' : '🎤'}
          </button>
          <button
            type="button"
            className="send-btn"
            onClick={() => sendText(input)}
            disabled={busy || !input.trim()}
            aria-label="Send message"
          >
            Send
          </button>
        </div>
        <p className="disclaimer">
          Answers are generated live by Google Gemini. Spoken replies use your browser&apos;s text-to-speech voices.
        </p>
      </footer>
    </div>
  )
}