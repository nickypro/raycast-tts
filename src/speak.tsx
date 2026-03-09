import { ActionPanel, Action, Form, showToast, Toast, Icon, environment } from "@raycast/api";
import { useRef, useState, useCallback, useEffect } from "react";
import { appendFileSync, mkdirSync, existsSync, readFileSync } from "fs";
import path from "path";
import WS from "ws";

const WS_URL = "ws://127.0.0.1:7860/ws";
const DEBOUNCE_MS = 50;
const LOG_DIR = path.join(environment.supportPath, "logs");
const LOG_FILE = path.join(LOG_DIR, "speech-log.txt");
const MAX_VISIBLE_LOG = 20;
const SHORTHANDS_FILE = path.join(__dirname, "..", "shorthands.json");

function loadShorthands(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(SHORTHANDS_FILE, "utf-8"));
  } catch {
    return {};
  }
}

const shorthands = loadShorthands();

function expandWord(word: string): string {
  const lower = word.toLowerCase();
  return shorthands[lower] ?? word;
}

function expandWords(words: string[]): string[] {
  return words.map(expandWord);
}

const VOICE_LABELS: Record<string, string> = {
  "en_US-lessac-high": "Lessac (US, high)",
  "en_US-ljspeech-high": "LJ Speech (US, high)",
  "en_GB-cori-high": "Cori (GB, high)",
  "en_US-glados-high": "GLaDOS (US, high)",
  "en_US-kristin-medium": "Kristin (US, med)",
  "en_US-hfc_female-medium": "HFC Female (US, med)",
  "en_GB-alba-medium": "Alba (GB, med)",
  "en_GB-jenny_dioco-medium": "Jenny (GB, med)",
  "en_US-pda-medium": "Subnautica PDA (US, med)",
};

interface LogEntry {
  timestamp: string;
  text: string;
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function formatTimeFull(date: Date): string {
  return date.toISOString().replace("T", " ").substring(0, 19);
}

function appendToLogFile(text: string) {
  if (!existsSync(LOG_DIR)) {
    mkdirSync(LOG_DIR, { recursive: true });
  }
  const line = `[${formatTimeFull(new Date())}] ${text}\n`;
  appendFileSync(LOG_FILE, line);
}

function loadRecentLog(): LogEntry[] {
  if (!existsSync(LOG_FILE)) return [];
  try {
    const content = readFileSync(LOG_FILE, "utf-8");
    const lines = content.trim().split("\n").filter(Boolean);
    return lines.slice(-MAX_VISIBLE_LOG).map((line) => {
      const match = line.match(/^\[(.+?)\] (.+)$/);
      if (match) {
        return { timestamp: match[1], text: match[2] };
      }
      return { timestamp: "", text: line };
    });
  } catch {
    return [];
  }
}

export default function SpeakCommand() {
  const [text, setText] = useState("");
  const [voice, setVoice] = useState("en_US-lessac-high");
  const [availableVoices, setAvailableVoices] = useState<string[]>([]);
  const [log, setLog] = useState<LogEntry[]>(() => loadRecentLog());
  const spokenWords = useRef<string[]>([]);
  const pendingWords = useRef<string[]>([]);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsRef = useRef<WS | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textRef = useRef("");
  const [connected, setConnected] = useState(false);
  const [mode, setMode] = useState<"realtime" | "sentence">("realtime");

  const commitLine = useCallback((line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    appendToLogFile(trimmed);
    const entry: LogEntry = { timestamp: formatTimeFull(new Date()), text: trimmed };
    setLog((prev) => [...prev.slice(-(MAX_VISIBLE_LOG - 1)), entry]);
  }, []);

  // Save remaining text on unmount
  useEffect(() => {
    return () => {
      const remaining = textRef.current.trim();
      if (remaining) {
        appendToLogFile(remaining);
      }
    };
  }, []);

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WS.OPEN) return;

    try {
      const ws = new WS(WS_URL);

      ws.on("open", () => {
        setConnected(true);
        showToast({ style: Toast.Style.Success, title: "TTS Server Connected" });
      });

      ws.on("message", (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === "voices") {
            setAvailableVoices(msg.voices);
            setVoice(msg.current);
          }
        } catch {
          // ignore
        }
      });

      ws.on("close", () => {
        setConnected(false);
        wsRef.current = null;
        reconnectTimer.current = setTimeout(connect, 2000);
      });

      ws.on("error", () => {});

      wsRef.current = ws;
    } catch {
      reconnectTimer.current = setTimeout(connect, 2000);
    }
  }, []);

  useEffect(() => {
    connect();
    return () => {
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
      wsRef.current?.close();
    };
  }, [connect]);

  const sendWords = useCallback((words: string[]) => {
    if (!words.length) return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WS.OPEN) {
      showToast({
        style: Toast.Style.Failure,
        title: "TTS Server Unavailable",
        message: "Start: cd server && python main.py",
      });
      return;
    }
    ws.send(JSON.stringify({ action: "speak", words: expandWords(words) }));
  }, []);

  const flushPending = useCallback(() => {
    if (pendingWords.current.length > 0) {
      sendWords(pendingWords.current);
      pendingWords.current = [];
    }
  }, [sendWords]);

  const handleChange = useCallback(
    (value: string) => {
      // Detect newlines: if the new value contains a newline, split and commit completed lines
      if (value.includes("\n")) {
        const lines = value.split("\n");
        for (let i = 0; i < lines.length - 1; i++) {
          const line = lines[i].trim();
          if (line) {
            if (mode === "sentence") {
              // Sentence mode: speak the whole line on Enter
              const expanded = expandWords(line.split(/\s+/)).join(" ");
              const ws = wsRef.current;
              if (ws?.readyState === WS.OPEN) {
                ws.send(JSON.stringify({ action: "speak_full", text: expanded }));
              }
            } else {
              // Realtime mode: speak any remaining unspoken words
              const lineWords = line.split(/\s+/).filter(Boolean);
              const alreadySpoken = spokenWords.current.length;
              const unspoken = lineWords.slice(alreadySpoken);
              if (unspoken.length > 0) {
                sendWords(unspoken);
              }
            }
            commitLine(line);
          }
        }
        const remainder = lines[lines.length - 1];
        setText(remainder);
        textRef.current = remainder;
        spokenWords.current = [];
        pendingWords.current = [];
        if (debounceTimer.current) clearTimeout(debounceTimer.current);
        return;
      }

      setText(value);
      textRef.current = value;

      // Word-by-word speech only in realtime mode
      if (mode === "realtime") {
        const allWords = value.split(/\s+/).filter(Boolean);
        const endsWithSpace = /\s$/.test(value);
        const completedWords = endsWithSpace ? allWords : allWords.slice(0, -1);
        const prev = spokenWords.current;

        const toSpeak: string[] = [];
        for (let i = 0; i < completedWords.length; i++) {
          if (i >= prev.length || completedWords[i] !== prev[i]) {
            toSpeak.push(completedWords[i]);
          }
        }

        if (toSpeak.length > 0) {
          pendingWords.current.push(...toSpeak);
          spokenWords.current = [...completedWords];

          if (debounceTimer.current) clearTimeout(debounceTimer.current);
          debounceTimer.current = setTimeout(flushPending, DEBOUNCE_MS);
        }

        if (completedWords.length < prev.length) {
          spokenWords.current = [...completedWords];
        }
      }
    },
    [flushPending, sendWords, commitLine, mode],
  );

  const cycleVoice = useCallback(
    (direction: 1 | -1) => {
      if (availableVoices.length === 0) return;
      const idx = availableVoices.indexOf(voice);
      const next = (idx + direction + availableVoices.length) % availableVoices.length;
      const newVoice = availableVoices[next];
      setVoice(newVoice);
      const ws = wsRef.current;
      if (ws?.readyState === WS.OPEN) {
        ws.send(JSON.stringify({ action: "set_voice", voice: newVoice }));
      }
      showToast({ style: Toast.Style.Success, title: VOICE_LABELS[newVoice] ?? newVoice });
    },
    [voice, availableVoices],
  );

  const logMarkdown = log
    .slice()
    .reverse()
    .map((e) => {
      const time = e.timestamp.substring(11, 16); // HH:MM
      return `\`${time}\`  ${e.text}`;
    })
    .join("\n\n");

  return (
    <Form
      actions={
        <ActionPanel>
          <Action
            title="Speak Full Text"
            icon={Icon.SpeechBubbleActive}
            shortcut={{ modifiers: ["cmd"], key: "r" }}
            onAction={() => {
              const trimmed = text.trim();
              if (!trimmed) return;
              const expanded = expandWords(trimmed.split(/\s+/)).join(" ");
              const ws = wsRef.current;
              if (ws?.readyState === WS.OPEN) {
                ws.send(JSON.stringify({ action: "speak_full", text: expanded }));
              }
            }}
          />
          <Action
            title="Stop & Clear"
            icon={Icon.Trash}
            shortcut={{ modifiers: ["cmd", "shift"], key: "x" }}
            onAction={() => {
              setText("");
              textRef.current = "";
              spokenWords.current = [];
              pendingWords.current = [];
              if (debounceTimer.current) clearTimeout(debounceTimer.current);
              const ws = wsRef.current;
              if (ws?.readyState === WS.OPEN) {
                ws.send(JSON.stringify({ action: "stop" }));
              }
            }}
          />
          <Action
            title={mode === "realtime" ? "Switch to Sentence Mode" : "Switch to Realtime Mode"}
            icon={Icon.Switch}
            shortcut={{ modifiers: ["cmd"], key: "m" }}
            onAction={() => {
              const next = mode === "realtime" ? "sentence" : "realtime";
              setMode(next);
              spokenWords.current = [];
              showToast({ style: Toast.Style.Success, title: next === "realtime" ? "Realtime mode" : "Sentence mode" });
            }}
          />
          <Action
            title="Next Voice"
            icon={Icon.ChevronRight}
            shortcut={{ modifiers: ["cmd"], key: "]" }}
            onAction={() => cycleVoice(1)}
          />
          <Action
            title="Previous Voice"
            icon={Icon.ChevronLeft}
            shortcut={{ modifiers: ["cmd"], key: "[" }}
            onAction={() => cycleVoice(-1)}
          />
        </ActionPanel>
      }
    >
      <Form.Description
        title=""
        text={`${mode === "realtime" ? "Live" : "Sentence"} · ${VOICE_LABELS[voice] ?? voice} (${availableVoices.indexOf(voice) + 1}/${availableVoices.length})  ⌘M mode  ⌘R repeat  ⌘]/[ voice  ⌘⇧X stop`}
      />
      <Form.TextArea
        id="text"
        title=""
        placeholder={connected ? "Type here — words spoken on space, Enter to log …" : "Connecting to TTS server …"}
        value={text}
        onChange={handleChange}
        enableMarkdown={false}
      />
      {log.length > 0 && <Form.Separator />}
      {log.length > 0 && (
        <Form.Description title="Log" text={logMarkdown} />
      )}
    </Form>
  );
}
