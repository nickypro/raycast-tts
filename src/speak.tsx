import {
  ActionPanel,
  Action,
  Form,
  showToast,
  Toast,
  Icon,
  environment,
  getPreferenceValues,
  Keyboard,
} from "@raycast/api";
import { useRef, useState, useCallback, useEffect } from "react";
import { appendFileSync, mkdirSync, existsSync, readFileSync } from "fs";
import path from "path";
import WS from "ws";
import { expandWords, formatTimeFull, detectWordsToSpeak } from "./logic";
import shorthands from "../shorthands.json";

const WS_URL = "ws://127.0.0.1:7860/ws";
const DEBOUNCE_MS = 50;
const EDIT_DEBOUNCE_MS = 400;
const REALTIME_WORD_SPEED = 0.7;
const LOG_DIR = path.join(environment.supportPath, "logs");
const LOG_FILE = path.join(LOG_DIR, "speech-log.txt");
const MAX_VISIBLE_LOG = 20;

const VOICE_LABELS: Record<string, string> = {
  "en_US-lessac-high": "Lessac (US, high)",
  "en_US-ljspeech-high": "LJ Speech (US, high)",
  "en_GB-cori-high": "Cori (GB, high)",
  "en_US-kristin-medium": "Kristin (US, med)",
  "en_US-hfc_female-medium": "HFC Female (US, med)",
  "en_GB-alba-medium": "Alba (GB, med)",
  "en_GB-jenny_dioco-medium": "Jenny (GB, med)",
};

interface Preferences {
  enableLogging: boolean;
}

interface LogEntry {
  timestamp: string;
  text: string;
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
  const { enableLogging = true } = getPreferenceValues<Preferences>();
  const [text, setText] = useState("");
  const [voice, setVoice] = useState("en_US-lessac-high");
  const [availableVoices, setAvailableVoices] = useState<string[]>([]);
  const [log, setLog] = useState<LogEntry[]>(() =>
    enableLogging ? loadRecentLog() : [],
  );
  const spokenWords = useRef<string[]>([]);
  const pendingWords = useRef<string[]>([]);
  const preConnectQueue = useRef<Array<{ words: string[]; speed?: number }>>(
    [],
  ); // Queue of word arrays to send once connected
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsRef = useRef<WS | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const textRef = useRef("");
  const [connected, setConnected] = useState(false);
  const [mode, setMode] = useState<"realtime" | "sentence">("realtime");
  const [loggingEnabled, setLoggingEnabled] = useState(enableLogging);
  const loggingEnabledRef = useRef(enableLogging);

  const commitLine = useCallback(
    (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (loggingEnabled) {
        appendToLogFile(trimmed);
        const entry: LogEntry = {
          timestamp: formatTimeFull(new Date()),
          text: trimmed,
        };
        setLog((prev) => [...prev.slice(-(MAX_VISIBLE_LOG - 1)), entry]);
      }
    },
    [loggingEnabled],
  );

  // Keep logging ref in sync
  useEffect(() => {
    loggingEnabledRef.current = loggingEnabled;
  }, [loggingEnabled]);

  // Save remaining text on unmount
  useEffect(() => {
    return () => {
      if (loggingEnabledRef.current) {
        const remaining = textRef.current.trim();
        if (remaining) {
          appendToLogFile(remaining);
        }
      }
    };
  }, []);

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WS.OPEN) return;

    try {
      const ws = new WS(WS_URL);

      ws.on("open", () => {
        setConnected(true);
        showToast({
          style: Toast.Style.Success,
          title: "TTS Server Connected",
        });
        // Flush any words that were queued before connection
        if (preConnectQueue.current.length > 0) {
          const queuedItems = preConnectQueue.current;
          preConnectQueue.current = [];
          for (const item of queuedItems) {
            if (item.words.length > 0) {
              ws.send(
                JSON.stringify({
                  action: "speak",
                  words: expandWords(item.words, shorthands),
                  speed: item.speed,
                }),
              );
            }
          }
        }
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

  const sendWords = useCallback((words: string[], speed?: number) => {
    if (!words.length) return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WS.OPEN) {
      // Queue words to be sent once connected
      preConnectQueue.current.push({ words, speed });
      return;
    }
    ws.send(
      JSON.stringify({
        action: "speak",
        words: expandWords(words, shorthands),
        speed,
      }),
    );
  }, []);

  const flushPending = useCallback(() => {
    if (pendingWords.current.length > 0) {
      sendWords(pendingWords.current, REALTIME_WORD_SPEED);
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
              const expanded = expandWords(line.split(/\s+/), shorthands).join(
                " ",
              );
              const ws = wsRef.current;
              if (ws?.readyState === WS.OPEN) {
                ws.send(
                  JSON.stringify({ action: "speak_full", text: expanded }),
                );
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
        const { newWords, editedWords, completedWords } = detectWordsToSpeak(
          value,
          spokenWords.current,
        );

        if (debounceTimer.current) clearTimeout(debounceTimer.current);

        if (editedWords.length > 0) {
          // Editing: clear pending queue and stop server audio, then wait longer before speaking
          pendingWords.current = [...editedWords];
          const ws = wsRef.current;
          if (ws?.readyState === WS.OPEN) {
            ws.send(JSON.stringify({ action: "stop" }));
          }
          spokenWords.current = [...completedWords];
          debounceTimer.current = setTimeout(flushPending, EDIT_DEBOUNCE_MS);
        } else if (newWords.length > 0) {
          // New words appended: use normal fast debounce
          pendingWords.current.push(...newWords);
          spokenWords.current = [...completedWords];
          debounceTimer.current = setTimeout(flushPending, DEBOUNCE_MS);
        }

        if (completedWords.length < spokenWords.current.length) {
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
      const next =
        (idx + direction + availableVoices.length) % availableVoices.length;
      const newVoice = availableVoices[next];
      setVoice(newVoice);
      const ws = wsRef.current;
      if (ws?.readyState === WS.OPEN) {
        ws.send(JSON.stringify({ action: "set_voice", voice: newVoice }));
      }
      showToast({
        style: Toast.Style.Success,
        title: VOICE_LABELS[newVoice] ?? newVoice,
      });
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
            shortcut={Keyboard.Shortcut.Common.Refresh}
            onAction={() => {
              const trimmed = text.trim();
              if (!trimmed) return;
              const expanded = expandWords(
                trimmed.split(/\s+/),
                shorthands,
              ).join(" ");
              const ws = wsRef.current;
              if (ws?.readyState === WS.OPEN) {
                ws.send(
                  JSON.stringify({ action: "speak_full", text: expanded }),
                );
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
            title={
              mode === "realtime"
                ? "Switch to Sentence Mode"
                : "Switch to Realtime Mode"
            }
            icon={Icon.Switch}
            shortcut={{ modifiers: ["cmd"], key: "m" }}
            onAction={() => {
              const next = mode === "realtime" ? "sentence" : "realtime";
              setMode(next);
              spokenWords.current = [];
              showToast({
                style: Toast.Style.Success,
                title: next === "realtime" ? "Realtime mode" : "Sentence mode",
              });
            }}
          />
          <Action
            title={loggingEnabled ? "Disable Logging" : "Enable Logging"}
            icon={loggingEnabled ? Icon.EyeDisabled : Icon.Eye}
            shortcut={{ modifiers: ["cmd", "shift"], key: "l" }}
            onAction={() => {
              setLoggingEnabled((prev) => !prev);
              showToast({
                style: Toast.Style.Success,
                title: loggingEnabled ? "Logging off" : "Logging on",
              });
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
          {log.length > 0 && (
            <ActionPanel.Submenu
              title="Replay Log"
              icon={Icon.Clock}
              shortcut={{ modifiers: ["cmd"], key: "l" }}
            >
              {log
                .slice()
                .reverse()
                .map((entry, i) => {
                  const time = entry.timestamp.substring(11, 16);
                  return (
                    <Action
                      key={i}
                      title={`${time}  ${entry.text.length > 60 ? entry.text.substring(0, 57) + "…" : entry.text}`}
                      icon={Icon.Play}
                      onAction={() => {
                        const expanded = expandWords(
                          entry.text.split(/\s+/),
                          shorthands,
                        ).join(" ");
                        const ws = wsRef.current;
                        if (ws?.readyState === WS.OPEN) {
                          ws.send(
                            JSON.stringify({
                              action: "speak_full",
                              text: expanded,
                            }),
                          );
                        }
                      }}
                    />
                  );
                })}
            </ActionPanel.Submenu>
          )}
        </ActionPanel>
      }
    >
      <Form.Description
        title=""
        text={`${mode === "realtime" ? "Live" : "Sentence"} · ${VOICE_LABELS[voice] ?? voice} (${availableVoices.indexOf(voice) + 1}/${availableVoices.length}) · Log ${loggingEnabled ? "on" : "off"}  ⌘M mode  ⌘⇧L log  ⌘]/[ voice`}
      />
      <Form.TextArea
        id="text"
        title=""
        placeholder={
          connected
            ? "Type here — words spoken on space, Enter to log …"
            : "Connecting to TTS server …"
        }
        value={text}
        onChange={handleChange}
        enableMarkdown={false}
      />
      {log.length > 0 && <Form.Separator />}
      {log.length > 0 && <Form.Description title="Log" text={logMarkdown} />}
    </Form>
  );
}
