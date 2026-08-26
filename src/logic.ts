export function expandWord(
  word: string,
  shorthands: Record<string, string>,
): string {
  const lower = word.toLowerCase();
  return shorthands[lower] ?? word;
}

export function expandWords(
  words: string[],
  shorthands: Record<string, string>,
): string[] {
  return words.map((w) => expandWord(w, shorthands));
}

export function formatTime(date: Date): string {
  return date.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatTimeFull(date: Date): string {
  return date.toISOString().replace("T", " ").substring(0, 19);
}

export interface DetectResult {
  newWords: string[];
  editedWords: string[];
  completedWords: string[];
}

export function detectWordsToSpeak(
  value: string,
  prev: string[],
): DetectResult {
  const allWords = value.split(/\s+/).filter(Boolean);
  const endsWithSpace = /\s$/.test(value);
  const completedWords = endsWithSpace ? allWords : allWords.slice(0, -1);

  const newWords: string[] = [];
  const editedWords: string[] = [];
  for (let i = 0; i < completedWords.length; i++) {
    if (i >= prev.length) {
      newWords.push(completedWords[i]);
    } else if (completedWords[i] !== prev[i]) {
      editedWords.push(completedWords[i]);
    }
  }

  return { newWords, editedWords, completedWords };
}
