# Raycast TTS

Real-time on-device text-to-speech Raycast extension powered by [Piper](https://github.com/rhasspy/piper). Words are spoken as you type them.

## How it works

- Type in the text area — each word is spoken aloud when you press space
- Fast typing batches words into phrases for better prosody
- Press **Enter** to log the current line (saved with timestamp) and clear the input
- Press **⏎** (submit) to speak the full text as one utterance
- Press **⌘⇧X** to stop playback and clear
- Closing the extension saves any remaining text to the log

Architecture: a Python server synthesizes speech and plays it directly via `sounddevice`. The Raycast extension communicates over WebSocket, sending only text — no audio transfer, no file I/O, no process spawning.

## Setup

### Prerequisites

- Python 3.10+
- Node.js 22+ (`brew install node@22`)
- Raycast

### Install

```bash
# Clone
git clone <this-repo> && cd RaycastTTS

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

## Voices

Four voices are available out of the box (downloaded on first use):

| Voice | Quality | Accent | Style |
|-------|---------|--------|-------|
| Lessac | High | US | Clear, neutral |
| LJ Speech | High | US | Polished, audiobook |
| Cori | High | British | Soft, warm |
| Kristin | Medium | US | Conversational |

Switch voices from the dropdown in the extension. Additional voices can be added by downloading `.onnx` + `.onnx.json` files from [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices) to `~/.local/share/piper/voices/` and adding the name to `AVAILABLE_VOICES` in `server/main.py`.

## Testing

Core logic (word detection, shorthand expansion, formatting) is extracted into `src/logic.ts` and tested with [vitest](https://vitest.dev/).

```bash
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
npm test
```

## Speech log

Lines are saved to a log file at Raycast's extension support path when you press Enter or close the extension. The log persists across sessions and shows recent entries below the text input with timestamps.
