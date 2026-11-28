"""VAANI backend - FastAPI + Google Gemini (google-genai SDK).

Endpoints:
    GET  /api/health  -> service + AI configuration status
    POST /api/chat    -> text in any language, answer in the selected language
    POST /api/voice   -> recorded audio in any language, answer in selected language

The Gemini API key never leaves this process.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
from typing import Any, List, Literal, Optional

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

load_dotenv()

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("vaani")

# --------------------------------------------------------------------------- #
# Configuration
# --------------------------------------------------------------------------- #

GEMINI_API_KEY: str = (os.getenv("GEMINI_API_KEY") or "").strip()
GEMINI_MODEL: str = (os.getenv("GEMINI_MODEL") or "gemini-2.5-flash").strip()

try:
    MAX_HISTORY_MESSAGES: int = int(os.getenv("MAX_HISTORY_MESSAGES", "24"))
except ValueError:
    MAX_HISTORY_MESSAGES = 24
MAX_HISTORY_MESSAGES = max(2, min(MAX_HISTORY_MESSAGES, 200))

MAX_AUDIO_BYTES: int = 20 * 1024 * 1024  # 20 MB
MAX_MESSAGE_CHARS: int = 8000
MAX_HISTORY_CHARS: int = 60000

FRONTEND_ORIGIN = (os.getenv("FRONTEND_ORIGIN") or "http://localhost:5173").strip()

# Retry policy for transient Gemini failures (overload / rate limit / network).
MAX_RETRIES = 3
RETRY_BASE_DELAY = 1.0
RETRYABLE_STATUS = {429, 500, 502, 503, 504}

SUPPORTED_AUDIO_MIME = {
    "audio/wav",
    "audio/x-wav",
    "audio/wave",
    "audio/mp3",
    "audio/mpeg",
    "audio/aiff",
    "audio/aif",
    "audio/aac",
    "audio/ogg",
    "audio/flac",
    "audio/webm",
    "video/webm",
}

EXTENSION_MIME = {
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/aac",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".flac": "audio/flac",
    ".aiff": "audio/aiff",
    ".aif": "audio/aiff",
    ".webm": "audio/webm",
}

SYSTEM_INSTRUCTION_TEMPLATE = """You are VAANI, an intelligent multilingual conversational AI assistant.

You can understand user messages in different languages, whether they are typed or spoken.

Automatically identify and understand the language of the user's input.

The user has selected a preferred response language. You must generate every response in that selected language, regardless of the language used in the user's input.

Never assume that the input language and output language are the same.

Provide accurate, natural, relevant, and helpful answers.

Maintain conversation context and understand follow-up questions.

Do not give hardcoded greetings or fixed template answers in place of genuine AI responses.

Do not simply repeat the user's message.

If the user asks a technical question, explain it clearly.

Always respect the selected output language unless the user explicitly changes it.

The selected response language is: {language} ({locale}).
Write the entire answer in {language}. Do not mix in the input language unless it is {language}.
If the user explicitly asks you to use a different language, obey that request for that answer only."""

# --------------------------------------------------------------------------- #
# Gemini client (lazy, created on first use)
# --------------------------------------------------------------------------- #

_client: Any = None
_client_failed = False


def _get_client() -> Any:
    global _client, _client_failed
    if _client is not None:
        return _client
    if _client_failed:
        raise HTTPException(
            status_code=503,
            detail="The AI service is not configured. Set GEMINI_API_KEY in backend/.env and restart the backend.",
        )
    if not GEMINI_API_KEY:
        _client_failed = True
        raise HTTPException(
            status_code=503,
            detail="The AI service is not configured. Set GEMINI_API_KEY in backend/.env and restart the backend.",
        )
    try:
        from google import genai  # imported lazily so /api/health works without the SDK

        _client = genai.Client(api_key=GEMINI_API_KEY)
        return _client
    except Exception as exc:  # noqa: BLE001
        _client_failed = True
        logger.exception("Failed to create Gemini client")
        raise HTTPException(status_code=503, detail=f"Could not initialise the AI client: {exc}") from exc


def _system_instruction(language: str, locale: str) -> str:
    return SYSTEM_INSTRUCTION_TEMPLATE.format(language=language, locale=locale or "auto")


def _status_of(exc: Exception) -> Optional[int]:
    for attr in ("code", "status_code", "status"):
        value = getattr(exc, attr, None)
        if isinstance(value, int):
            return value
    return None


def _is_network_error(exc: Exception) -> bool:
    name = type(exc).__name__.lower()
    return "connection" in name or "timeout" in name or "network" in name


async def _run_with_retry(fn, *args, **kwargs):
    """Run a blocking Gemini call in a worker thread with exponential backoff."""
    last_exc: Optional[Exception] = None
    for attempt in range(MAX_RETRIES):
        try:
            return await asyncio.to_thread(fn, *args, **kwargs)
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            status = _status_of(exc)
            retryable = status in RETRYABLE_STATUS if status else _is_network_error(exc)
            if retryable and attempt < MAX_RETRIES - 1:
                delay = RETRY_BASE_DELAY * (2 ** attempt)
                logger.warning("Gemini call failed (%s), retrying in %.1fs", status or "network", delay)
                await asyncio.sleep(delay)
                continue
            raise
    raise last_exc if last_exc else RuntimeError("Gemini call failed")


def _to_http_error(exc: Exception) -> HTTPException:
    status = _status_of(exc)
    detail = str(exc) or exc.__class__.__name__

    if status == 400:
        return HTTPException(
            status_code=400,
            detail=(
                "Gemini rejected the request (400). This usually means the configured model name is not "
                "supported or the audio format is not accepted. Check GEMINI_MODEL in backend/.env."
            ),
        )
    if status in (401, 403):
        return HTTPException(
            status_code=401,
            detail="Gemini rejected the API key (401/403). Verify GEMINI_API_KEY in backend/.env.",
        )
    if status == 429:
        return HTTPException(
            status_code=429,
            detail="Gemini quota exceeded or rate limited (429). Wait a moment and try again.",
        )
    if status in (500, 502, 503, 504):
        return HTTPException(
            status_code=503,
            detail="Gemini is temporarily overloaded or unavailable (503). Please try again shortly.",
        )
    if _is_network_error(exc):
        return HTTPException(
            status_code=502,
            detail="Could not reach the Gemini API. Check your internet connection and try again.",
        )
    return HTTPException(status_code=502, detail=f"AI request failed: {detail}")


def _extract_text(response: Any) -> str:
    text = getattr(response, "text", None)
    if text and text.strip():
        return text.strip()
    chunks: List[str] = []
    for candidate in getattr(response, "candidates", None) or []:
        content = getattr(candidate, "content", None)
        for part in getattr(content, "parts", None) or []:
            part_text = getattr(part, "text", None)
            if part_text:
                chunks.append(part_text)
    return "".join(chunks).strip()


# --------------------------------------------------------------------------- #
# App
# --------------------------------------------------------------------------- #

app = FastAPI(title="VAANI API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[FRONTEND_ORIGIN, "http://localhost:5173", "http://127.0.0.1:5173"],
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1)(:\d+)?",
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(default="", max_length=MAX_MESSAGE_CHARS)


class ChatRequest(BaseModel):
    message: str = Field(default="", max_length=MAX_MESSAGE_CHARS)
    history: List[ChatMessage] = Field(default_factory=list)
    output_language: str = Field(default="English", max_length=60)
    output_locale: str = Field(default="en-US", max_length=40)


def _normalise_history(history: List[ChatMessage]) -> List[ChatMessage]:
    cleaned: List[ChatMessage] = []
    for item in history:
        content = (item.content or "").strip()
        if not content:
            continue
        cleaned.append(ChatMessage(role=item.role, content=content[:MAX_MESSAGE_CHARS]))
    if len(cleaned) > MAX_HISTORY_MESSAGES:
        cleaned = cleaned[-MAX_HISTORY_MESSAGES:]
    # Never let the history end with an assistant turn: Gemini expects the user turn last.
    while cleaned and cleaned[-1].role == "assistant":
        cleaned.pop()
    return cleaned


def _history_to_contents(history: List[ChatMessage]) -> List[Any]:
    from google.genai import types

    contents = []
    for item in history:
        role = "user" if item.role == "user" else "model"
        contents.append(types.Content(role=role, parts=[types.Part.from_text(text=item.content)]))
    return contents


@app.get("/api/health")
async def health() -> dict:
    return {
        "status": "ok",
        "service": "vaani-backend",
        "ai_configured": bool(GEMINI_API_KEY),
        "model": GEMINI_MODEL,
        "max_history_messages": MAX_HISTORY_MESSAGES,
    }


@app.post("/api/chat")
async def chat(payload: ChatRequest) -> dict:
    message = (payload.message or "").strip()
    if not message:
        raise HTTPException(status_code=400, detail="Message must not be empty.")

    history = _normalise_history(payload.history)
    language = payload.output_language.strip() or "English"
    locale = payload.output_locale.strip() or "en-US"

    client = _get_client()
    from google.genai import types

    config = types.GenerateContentConfig(
        system_instruction=_system_instruction(language, locale),
        temperature=0.7,
        max_output_tokens=2048,
    )

    try:
        contents = _history_to_contents(history)
        chat_session = await _run_with_retry(
            lambda: client.chats.create(model=GEMINI_MODEL, config=config, history=contents)
        )
        response = await _run_with_retry(lambda: chat_session.send_message(message))
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.exception("Chat request failed")
        raise _to_http_error(exc) from exc

    answer = _extract_text(response)
    if not answer:
        raise HTTPException(
            status_code=502,
            detail="The AI returned an empty response. Please rephrase your question and try again.",
        )

    return {
        "response": answer,
        "output_language": language,
        "output_locale": locale,
        "model": GEMINI_MODEL,
    }


def _normalise_mime(upload: UploadFile, data: bytes) -> str:
    mime = (upload.content_type or "").split(";")[0].strip().lower()
    if mime in SUPPORTED_AUDIO_MIME:
        return "audio/webm" if mime == "video/webm" else mime
    ext = os.path.splitext(upload.filename or "")[1].lower()
    if ext in EXTENSION_MIME:
        return EXTENSION_MIME[ext]
    # Unknown type: let Gemini decide, but keep it in the audio family.
    return "audio/wav" if data[:4] == b"RIFF" else "audio/webm"


@app.post("/api/voice")
async def voice(
    audio: UploadFile = File(...),
    history: str = Form(default="[]"),
    output_language: str = Form(default="English"),
    output_locale: str = Form(default="en-US"),
) -> dict:
    raw_history = (history or "[]").strip() or "[]"
    try:
        parsed_history = json.loads(raw_history)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail="Invalid conversation history payload.") from exc

    if not isinstance(parsed_history, list):
        raise HTTPException(status_code=400, detail="Conversation history must be a list.")

    typed: List[ChatMessage] = []
    for item in parsed_history[-MAX_HISTORY_MESSAGES:]:
        if not isinstance(item, dict):
            continue
        role = item.get("role")
        content = str(item.get("content", ""))[:MAX_MESSAGE_CHARS]
        if role in ("user", "assistant") and content.strip():
            typed.append(ChatMessage(role=role, content=content))
    history_items = _normalise_history(typed)

    data = await audio.read(MAX_AUDIO_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="The uploaded audio file is empty.")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Audio file is too large (limit 20 MB).")

    mime = _normalise_mime(audio, data)
    language = output_language.strip() or "English"
    locale = output_locale.strip() or "en-US"

    client = _get_client()
    from google.genai import types

    config = types.GenerateContentConfig(
        system_instruction=_system_instruction(language, locale),
        temperature=0.7,
        max_output_tokens=2048,
    )

    instruction = (
        "The user has sent a voice recording. Listen to it, identify the spoken language automatically, "
        "and answer the spoken request in the selected response language."
    )

    try:
        contents = _history_to_contents(history_items)
        contents.append(
            types.Content(
                role="user",
                parts=[
                    types.Part.from_bytes(data=data, mime_type=mime),
                    types.Part.from_text(text=instruction),
                ],
            )
        )
        response = await _run_with_retry(
            lambda: client.models.generate_content(model=GEMINI_MODEL, contents=contents, config=config)
        )
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.exception("Voice request failed")
        raise _to_http_error(exc) from exc

    answer = _extract_text(response)
    if not answer:
        raise HTTPException(
            status_code=502,
            detail="The AI could not understand the recording. Please record again and speak clearly.",
        )

    return {
        "response": answer,
        "output_language": language,
        "output_locale": locale,
        "model": GEMINI_MODEL,
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "main:app",
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "8000")),
        reload=False,
    )