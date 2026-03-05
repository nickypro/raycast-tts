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

const VOICE_LABELS: Record<string, string> = {
  "en_US-lessac-high": "Lessac (US, high)",
  "en_US-ljspeech-high": "LJ Speech (US, high)",
  "en_GB-cori-high": "Cori (British, high)",
  "en_US-kristin-medium": "Kristin (US, medium)",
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
    ws.send(JSON.stringify({ action: "speak", words }));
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
        // All lines except the last are "committed" (user pressed Enter)
        for (let i = 0; i < lines.length - 1; i++) {
          const line = lines[i].trim();
          if (line) {
            // Flush any pending speech for the committed line
            const lineWords = line.split(/\s+/).filter(Boolean);
            const alreadySpoken = spokenWords.current.length;
            const unspoken = lineWords.slice(alreadySpoken);
            if (unspoken.length > 0) {
              sendWords(unspoken);
            }
            commitLine(line);
          }
        }
        // Keep only the text after the last newline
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

      const allWords = value.split(/\s+/).filter(Boolean);
      const endsWithSpace = /\s$/.test(value);
      const completedWords = endsWithSpace ? allWords : allWords.slice(0, -1);
      const prev = spokenWords.current;

      // Find words to speak: new words at the end, or edited words that changed
      const toSpeak: string[] = [];
      for (let i = 0; i < completedWords.length; i++) {
        if (i >= prev.length || completedWords[i] !== prev[i]) {
          // New word or word changed (typo fix) — speak it
          toSpeak.push(completedWords[i]);
        }
      }

      if (toSpeak.length > 0) {
        pendingWords.current.push(...toSpeak);
        spokenWords.current = [...completedWords];

        if (debounceTimer.current) clearTimeout(debounceTimer.current);
        debounceTimer.current = setTimeout(flushPending, DEBOUNCE_MS);
      }

      // Handle backspace into an earlier word — trim spoken list so the
      // word gets re-spoken once completed again
      if (completedWords.length < prev.length) {
        spokenWords.current = [...completedWords];
      }
    },
    [flushPending, sendWords, commitLine],
  );

  const handleVoiceChange = useCallback((newVoice: string) => {
    setVoice(newVoice);
    const ws = wsRef.current;
    if (ws?.readyState === WS.OPEN) {
      ws.send(JSON.stringify({ action: "set_voice", voice: newVoice }));
    }
  }, []);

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
            onAction={() => {
              const trimmed = text.trim();
              if (!trimmed) return;
              const ws = wsRef.current;
              if (ws?.readyState === WS.OPEN) {
                ws.send(JSON.stringify({ action: "speak_full", text: trimmed }));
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
        </ActionPanel>
      }
    >
      <Form.Dropdown id="voice" title="Voice" value={voice} onChange={handleVoiceChange}>
        {availableVoices.map((v) => (
          <Form.Dropdown.Item key={v} value={v} title={VOICE_LABELS[v] ?? v} />
        ))}
      </Form.Dropdown>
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
