# Raycast TTS

Real-time on-device text-to-speech Raycast extension powered by [Piper](https://github.com/rhasspy/piper). Words are spoken as you type them.

## How it works

A Python WebSocket server runs locally and synthesizes speech using Piper ONNX models. The Raycast extension sends text over the socket — no audio transfer, no file I/O, no process spawning. Audio plays directly via `sounddevice`.

There are two modes:

- **Realtime mode** (default) — each word is spoken as soon as you press space. Fast typing batches words into phrases for better prosody. Editing a word re-speaks only the changed word after a short debounce.
- **Sentence mode** — text is spoken all at once when you press Enter.

## Keyboard shortcuts

| Shortcut | Action |
|----------|--------|
| **Space** | Speaks the completed word (realtime mode) |
| **Enter** | Logs the line and clears input; speaks the line in sentence mode |
| **⌘R** | Speak the full text area as one utterance |
| **⌘M** | Toggle between realtime and sentence mode |
| **⌘]** / **⌘[** | Next / previous voice |
| **⌘⇧X** | Stop playback and clear |
| **⌘L** | Replay a line from the speech log |
| **⌘⇧L** | Toggle speech logging on/off |

## Setup

### Prerequisites

- macOS
- Python 3.10+
- Node.js 22+ (`brew install node@22`)
- [Raycast](https://raycast.com)

### Install

```bash
# Clone
git clone https://github.com/nickypro/raycast-tts.git && cd raycast-tts

# Python server dependencies
cd server
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# Download a voice model (lessac-high is the default)
python -c "
import urllib.request, os
d = os.path.expanduser('~/.local/share/piper/voices')
os.makedirs(d, exist_ok=True)
base = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/high'
for f in ['en_US-lessac-high.onnx', 'en_US-lessac-high.onnx.json']:
    print(f'Downloading {f}...')
    urllib.request.urlretrieve(f'{base}/{f}', os.path.join(d, f))
"

# Raycast extension
cd ..
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
npm install
```

### Run

```bash
# Terminal 1: start the TTS server
cd server && source .venv/bin/activate && python main.py

# Terminal 2: start the Raycast extension in dev mode
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
npm run dev
```

Then open Raycast and search for **"Speak As You Type"**.

## Shorthands

Common abbreviations are automatically expanded before speaking. For example, typing "idk" will be spoken as "I don't know". Edit `shorthands.json` in the project root to add or change mappings. Matching is case-insensitive.

## Voices

Seven voices are available out of the box (downloaded on first use):

| Voice | Quality | Accent | Style |
|-------|---------|--------|-------|
| Lessac | High | US | Clear, neutral |
| LJ Speech | High | US | Polished, audiobook |
| Cori | High | British | Soft, warm |
| Kristin | Medium | US | Conversational |
| HFC Female | Medium | US | Natural, expressive |
| Alba | Medium | British | Gentle, clear |
| Jenny | Medium | British | Warm, friendly |

Switch voices with **⌘]** / **⌘[**. Additional voices can be added by downloading `.onnx` + `.onnx.json` files from [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices) to `~/.local/share/piper/voices/` and adding the name to `AVAILABLE_VOICES` in `server/main.py`.

## Speech log

Lines are saved to a log file at Raycast's extension support path when you press Enter or close the extension. The log persists across sessions and shows recent entries below the text input with timestamps. Use **⌘L** to replay any logged line, or **⌘⇧L** to toggle logging on/off for the current session.

Logging is on by default. Turn it off permanently via the extension's **Enable Logging** preference in Raycast (⌘K → Configure Extension).

## Project structure

```
src/
  speak.tsx      — Raycast extension UI and WebSocket client
  logic.ts       — Pure functions (word detection, shorthand expansion)
  logic.test.ts  — Unit tests
server/
  main.py        — Python WebSocket server + Piper TTS synthesis
shorthands.json  — Abbreviation → expansion mappings
vitest.config.ts — Test runner config
```

## Testing

Core logic (word detection, shorthand expansion, formatting) is extracted into `src/logic.ts` and tested with [vitest](https://vitest.dev/).

```bash
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
npm test
```
