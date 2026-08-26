"""Piper TTS server — WebSocket-driven, server-side audio playback via sounddevice."""

import json
import os
import queue
import threading
from contextlib import asynccontextmanager

import numpy as np
import sounddevice as sd
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from piper.config import SynthesisConfig
from piper import PiperVoice

# ── config ───────────────────────────────────────────────────────────────────
MODEL_DIR = os.path.expanduser("~/.local/share/piper/voices")
DEFAULT_VOICE = "en_US-lessac-high"
AVAILABLE_VOICES = [
    "en_US-lessac-high",
    "en_US-ljspeech-high",
    "en_GB-cori-high",
    "en_US-kristin-medium",
    "en_US-hfc_female-medium",
    "en_GB-alba-medium",
    "en_GB-jenny_dioco-medium",
]

# ── globals ──────────────────────────────────────────────────────────────────
voices: dict[str, PiperVoice] = {}
current_voice_name: str = DEFAULT_VOICE
audio_queue: queue.Queue[tuple[str, str, float | None] | None] = queue.Queue()  # (text, voice_name, speed) | None
stream: sd.OutputStream | None = None
stream_lock = threading.Lock()
worker_thread: threading.Thread | None = None
stop_event = threading.Event()


def load_voice(name: str) -> PiperVoice | None:
    """Load a Piper voice by name, caching it."""
    if name in voices:
        return voices[name]
    model_path = os.path.join(MODEL_DIR, f"{name}.onnx")
    if not os.path.exists(model_path):
        print(f"Voice not found: {model_path}")
        return None
    print(f"Loading voice: {name}")
    v = PiperVoice.load(model_path)
    voices[name] = v
    return v


def ensure_stream(sample_rate: int):
    """Ensure the audio stream matches the required sample rate."""
    global stream
    with stream_lock:
        if stream is not None:
            # Check if sample rate matches
            if stream.samplerate == sample_rate:
                return
            stream.stop()
            stream.close()
        stream = sd.OutputStream(
            samplerate=sample_rate,
            channels=1,
            dtype="float32",
        )
        stream.start()


def audio_worker():
    """Dedicated thread: pulls text from the queue, synthesizes, writes PCM to stream."""
    while True:
        item = audio_queue.get()
        if item is None:
            break  # shutdown

        if stop_event.is_set():
            stop_event.clear()
            continue

        text, voice_name, speed = item

        # Coalesce: grab any additional queued items with the same voice and speed
        parts = [text]
        while not audio_queue.empty():
            try:
                extra = audio_queue.get_nowait()
                if extra is None:
                    break
                extra_text, extra_voice, extra_speed = extra
                if extra_voice == voice_name and extra_speed == speed:
                    parts.append(extra_text)
                else:
                    # Different voice or speed: put it back and stop coalescing
                    audio_queue.put(extra)
                    break
            except queue.Empty:
                break

        phrase = " ".join(parts)
        voice = voices.get(voice_name)
        if voice is None:
            voice = load_voice(voice_name)
        if voice is None:
            continue

        ensure_stream(voice.config.sample_rate)
        syn_config = None
        if speed and speed > 0:
            syn_config = SynthesisConfig(length_scale=1.0 / speed)

        try:
            for chunk in voice.synthesize(phrase, syn_config=syn_config):
                if stop_event.is_set():
                    stop_event.clear()
                    break
                audio = chunk.audio_float_array
                with stream_lock:
                    if stream is not None:
                        stream.write(audio.reshape(-1, 1))
        except Exception as e:
            print(f"Synthesis error: {e}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    global worker_thread

    # Load default voice and pre-warm
    v = load_voice(DEFAULT_VOICE)
    if v:
        ensure_stream(v.config.sample_rate)
        for chunk in v.synthesize("ready"):
            pass
        print("Pre-warm done")

    # Start audio worker
    worker_thread = threading.Thread(target=audio_worker, daemon=True)
    worker_thread.start()
    print("Piper TTS server ready.")

    yield

    # Shutdown
    audio_queue.put(None)
    if worker_thread:
        worker_thread.join(timeout=2)
    with stream_lock:
        if stream:
            stream.stop()
            stream.close()


app = FastAPI(lifespan=lifespan)


@app.websocket("/ws")
async def ws_endpoint(websocket: WebSocket):
    global current_voice_name
    await websocket.accept()

    # Send available voices on connect
    await websocket.send_text(
        json.dumps({
            "type": "voices",
            "voices": AVAILABLE_VOICES,
            "current": current_voice_name,
        })
    )

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                await websocket.send_text(json.dumps({"error": "invalid json"}))
                continue

            action = msg.get("action", "speak")

            if action == "speak":
                words = msg.get("words", [])
                speed = msg.get("speed")
                if not isinstance(speed, (int, float)):
                    speed = None
                if words:
                    audio_queue.put((" ".join(words), current_voice_name, speed))
                    await websocket.send_text(
                        json.dumps({"status": "ok", "queued": len(words)})
                    )

            elif action == "speak_full":
                text = msg.get("text", "").strip()
                if text:
                    audio_queue.put((text, current_voice_name, None))
                    await websocket.send_text(json.dumps({"status": "ok"}))

            elif action == "set_voice":
                name = msg.get("voice", "")
                if name in AVAILABLE_VOICES:
                    # Pre-load the voice in background
                    if name not in voices:
                        load_voice(name)
                    current_voice_name = name
                    await websocket.send_text(
                        json.dumps({"status": "ok", "voice": name})
                    )
                else:
                    await websocket.send_text(
                        json.dumps({"error": f"unknown voice: {name}"})
                    )

            elif action == "stop":
                stop_event.set()
                while not audio_queue.empty():
                    try:
                        audio_queue.get_nowait()
                    except queue.Empty:
                        break
                await websocket.send_text(json.dumps({"status": "stopped"}))

            else:
                await websocket.send_text(
                    json.dumps({"error": f"unknown action: {action}"})
                )

    except WebSocketDisconnect:
        pass


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "current_voice": current_voice_name,
        "available_voices": AVAILABLE_VOICES,
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=7860)
