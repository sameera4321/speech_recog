# VAANI — Multilingual AI Voice Assistant

VAANI lets you **type or speak in any language** and **choose a completely independent language for the reply**.
It is a real AI application: answers are generated live by Google Gemini, conversations keep their context, and every
answer is read aloud with the browser's text-to-speech engine.

```
You (Telugu, typed or spoken)  ──►  Gemini understands Telugu
                                        │
                                        ▼
                              Answer generated in English (or Telugu, Hindi, …)
                                        │
                                        ▼
                              Displayed in chat + spoken aloud
```

Input language and output language are never coupled. The dropdown only controls the **response** language.

---

## 1. Features

| Area | What is implemented |
| --- | --- |
| Text chat | Free-form text in any language, live Gemini answers, multi-turn context |
| Voice input | Microphone recording via `MediaRecorder`, converted to WAV in the browser, understood by Gemini's audio input |
| Output language | 13 languages, independent of the input language, changeable at any time without losing context |
| Text to speech | Automatic playback of every answer, per-message replay button, mute/unmute, voice picked by locale with fallback |
| Context | Last `MAX_HISTORY_MESSAGES` messages are sent to Gemini with correct `user` / `model` roles |
| Errors | API key, quota, overload, model, network, empty input, bad audio, mic permission, unsupported browsers |
| Reliability | Exponential backoff with retry limit for 429/5xx/network failures |
| Security | API key only in the backend `.env`, never shipped to the browser |
| UX | Responsive dark/light UI, recording + thinking indicators, welcome screen, clear-chat |

---

## 2. Project structure

```
VAANI/
├─ backend/
│  ├─ main.py            # FastAPI app: /api/health, /api/chat, /api/voice
│  ├─ requirements.txt
│  ├─ .env.example       # copy to .env and add your key
│  ├─ .gitignore
│  └─ .venv/             # created by the install step (not committed)
├─ frontend/
│  ├─ package.json
│  ├─ index.html
│  ├─ vite.config.js
│  ├─ node_modules/      # created by npm install (not committed)
│  └─ src/
│     ├─ main.jsx
│     ├─ App.jsx         # chat, voice, TTS, language selection
│     ├─ App.css
│     ├─ languages.js    # add a language here → it appears in the dropdown
│     └─ lib/audio.js    # MediaRecorder → WAV conversion
├─ .gitignore
└─ README.md
```

---

## 3. Prerequisites (Windows 11)

1. **Python 3.12** — <https://www.python.org/downloads/windows/>. During install tick *Add python.exe to PATH*.
   Verify in PowerShell:
   ```powershell
   py --version        # Python 3.12.x
   ```
2. **Node.js 18+ (20 LTS recommended)** — <https://nodejs.org/>. Verify:
   ```powershell
   node --version
   npm.cmd --version
   ```
   If PowerShell blocks `npm.ps1`, always use `npm.cmd` (as shown below) or run
   `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
3. **A Gemini API key** — <https://aistudio.google.com/apikey>.
4. **Chrome or Edge** for voice input and speech voices (Firefox/Safari work for text; voice support varies).

---

## 4. Installation

Open PowerShell and run:

```powershell
cd C:\Users\<you>\VAANI

# ---------- backend ----------
cd backend
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
notepad .env            # set GEMINI_API_KEY=... and optionally GEMINI_MODEL=...

# ---------- frontend ----------
cd ..\frontend
npm.cmd install
```

### `.env` (backend)

```ini
GEMINI_API_KEY=your_private_api_key_here
GEMINI_MODEL=gemini-2.5-flash
MAX_HISTORY_MESSAGES=24
FRONTEND_ORIGIN=http://localhost:5173
HOST=127.0.0.1
PORT=8000
```

`GEMINI_MODEL` must be a model id your account can access. `gemini-2.5-flash` is a safe default; if you get a
404/400 "model not found" error, change it to another currently supported multimodal model (for example
`gemini-2.5-pro` or `gemini-2.0-flash`) and restart the backend. The configured name is always reported by
`/api/health`.

---

## 5. Running

Two terminals.

**Terminal 1 — backend (http://127.0.0.1:8000)**

```powershell
cd C:\Users\<you>\VAANI\backend
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000
```

**Terminal 2 — frontend (http://127.0.0.1:5173)**

```powershell
cd C:\Users\<you>\VAANI\frontend
npm.cmd run dev
```

Open **http://127.0.0.1:5173** in Chrome/Edge and allow microphone access when asked.

Production build of the frontend:

```powershell
cd C:\Users\<you>\VAANI\frontend
npm.cmd run build      # outputs dist/
npm.cmd run preview    # serves dist/ on http://127.0.0.1:5173
```

The frontend reads `VITE_API_BASE_URL` (default `http://127.0.0.1:8000`). Set it before `npm run build` if the
backend runs elsewhere:

```powershell
$env:VITE_API_BASE_URL = "http://127.0.0.1:8000"
npm.cmd run build
```

---

## 6. API reference

Base URL: `http://127.0.0.1:8000`

### `GET /api/health`

```json
{
  "status": "ok",
  "service": "vaani-backend",
  "ai_configured": true,
  "model": "gemini-2.5-flash",
  "max_history_messages": 24
}
```

`ai_configured` is `false` when `GEMINI_API_KEY` is missing. The key itself is never returned.

### `POST /api/chat`

Request:

```json
{
  "message": "What is artificial intelligence?",
  "history": [
    { "role": "user", "content": "What is Wi-Fi?" },
    { "role": "assistant", "content": "Wi-Fi is a wireless networking technology..." }
  ],
  "output_language": "Telugu",
  "output_locale": "te-IN"
}
```

Response:

```json
{
  "response": "కృత్రిమ మేధస్సు అనేది గణనల ద్వారా నేర్చుకునే సామర్థ్యం...",
  "output_language": "Telugu",
  "output_locale": "te-IN",
  "model": "gemini-2.5-flash"
}
```

Rules: `message` must be non-empty (max 8000 chars); `history` is optional, trimmed to `MAX_HISTORY_MESSAGES`,
and a trailing assistant turn is dropped so the user turn is always last.

### `POST /api/voice` (multipart/form-data)

| Field | Type | Notes |
| --- | --- | --- |
| `audio` | file | WAV/MP3/AAC/OGG/FLAC/AIFF/WebM, max 20 MB |
| `history` | string | JSON array of `{role, content}` (same rules as chat) |
| `output_language` | string | e.g. `Telugu` |
| `output_locale` | string | e.g. `te-IN` |

Response is identical to `/api/chat`. The audio is sent to Gemini as an inline part; the spoken language is detected
by the model, and the answer is produced in `output_language`.

### Error format

```json
{ "detail": "Gemini quota exceeded or rate limited (429). Wait a moment and try again." }
```

| Status | Meaning |
| --- | --- |
| 400 | Empty message, invalid history JSON, unsupported request |
| 401 | Invalid / unauthorised API key |
| 413 | Audio larger than 20 MB |
| 429 | Quota exceeded or rate limited |
| 502 | Network failure or unreadable AI response |
| 503 | Missing API key, model unavailable, Gemini overloaded after retries |

---

## 7. Testing

Start both servers, then:

| # | Scenario | Steps | Expected |
| --- | --- | --- | --- |
| 1 | English → English | Select **English**, type `What is photosynthesis?` | Meaningful English answer, spoken in English |
| 2 | Telugu → English | Select **English**, type `భారతదేశ రాజధాని ఏది?` | English answer about New Delhi |
| 3 | English → Telugu | Select **Telugu**, type `What is artificial intelligence?` | Answer in Telugu script |
| 4 | Telugu voice → English | Select **English**, tap 🎤, speak Telugu, tap ⏹ | English answer |
| 5 | English voice → Telugu | Select **Telugu**, tap 🎤, speak English, tap ⏹ | Telugu answer |
| 6 | Multi-turn | `What is Wi-Fi?` → `How does it work?` → `Explain it with an example.` | Answers build on earlier turns |
| 7 | Language switch | Ask in English, switch dropdown to Telugu, ask again | New answer in Telugu, earlier context kept |
| 8 | TTS | Any answer | Auto-spoken; 🔊 Replay repeats it; 🔊/🔇 toggles mute |
| 9 | Errors | Wrong API key / bad model / stop backend | Clear message in the red banner, conversation stays visible |

Backend-only smoke tests (no key required):

```powershell
curl.exe http://127.0.0.1:8000/api/health
curl.exe -X POST -H "Content-Type: application/json" --data-binary "{\"message\":\"hi\"}" http://127.0.0.1:8000/api/chat
```

With a valid key, add `"output_language": "Hindi"` and confirm the reply is in Hindi.

---

## 8. Troubleshooting

| Symptom | Fix |
| --- | --- |
| `The AI service is not configured` | Create `backend/.env` from `.env.example` and set `GEMINI_API_KEY`, then restart uvicorn. |
| `Gemini rejected the API key (401/403)` | Key is wrong/revoked, or the Generative Language API is not enabled for the project. |
| `Gemini rejected the request (400) … model` | `GEMINI_MODEL` is not available to your account — change it in `.env`. |
| `quota exceeded (429)` | Wait, or upgrade the API plan at <https://aistudio.google.com/apikey>. |
| `temporarily overloaded (503)` | The backend already retried with backoff; try again in a few seconds. |
| `Could not reach the Gemini API` | No internet / proxy / firewall blocking `generativelanguage.googleapis.com`. |
| `Microphone permission was denied` | Click the padlock in the address bar → allow Microphone → reload. |
| `Audio recording is not supported` | Use Chrome/Edge on `localhost` (secure context required). |
| No sound on answers | The mute button is on, or no voice matches the language — VAANI falls back to any English voice; install the language's speech pack in Windows *Settings → Time & Language → Speech*. |
| `This browser does not support text-to-speech` | Switch to Chrome/Edge. Text answers still work. |
| Port 8000/5173 already in use | Change `PORT` in `.env` (and `VITE_API_BASE_URL`) or run `npx kill-port 8000`. |
| CORS error | Keep `FRONTEND_ORIGIN` in `.env` in sync with the URL the frontend is opened from. |

---

## 9. Adding a language

Edit `frontend/src/languages.js` and add one entry:

```js
{ code: 'fr', label: 'French', locale: 'fr-FR' },
```

The dropdown, the Gemini system instruction, and the speech-voice selection all update automatically. The model can
already *understand* any language it supports — the list only controls what the user can pick as the **reply** language.

---

## 10. Security & honest limitations

- The Gemini key lives only in `backend/.env`, which is git-ignored; the browser only ever talks to your backend.
- Voice input is **not** real-time streaming: the microphone records, you stop it, the clip is uploaded once and
  transcribed/understood by Gemini.
- Spoken replies are **browser text-to-speech**, not AI-generated audio.
- Conversation history is held in React state (memory only) and in the request payload; nothing is persisted to disk.
- Gemini audio understanding requires a model with audio input support — keep `GEMINI_MODEL` on a multimodal model.
- `/api/health`, `/api/chat` and `/api/voice` are unauthenticated by design for local use. Put the backend behind
  authentication (and tighten CORS) before exposing it to a network.