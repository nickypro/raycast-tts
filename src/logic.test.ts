import { describe, it, expect } from "vitest";
import {
  expandWord,
  expandWords,
  formatTime,
  formatTimeFull,
  detectWordsToSpeak,
} from "./logic";

const shorthands: Record<string, string> = {
  brb: "be right back",
  ty: "thank you",
  idk: "I don't know",
};

describe("expandWord", () => {
  it("expands a known shorthand", () => {
    expect(expandWord("brb", shorthands)).toBe("be right back");
  });

  it("returns unknown word unchanged", () => {
    expect(expandWord("hello", shorthands)).toBe("hello");
  });

  it("is case insensitive", () => {
    expect(expandWord("BRB", shorthands)).toBe("be right back");
    expect(expandWord("Ty", shorthands)).toBe("thank you");
  });
});

describe("expandWords", () => {
  it("expands mixed array", () => {
    expect(expandWords(["hello", "brb", "world", "ty"], shorthands)).toEqual([
      "hello",
      "be right back",
      "world",
      "thank you",
    ]);
  });

  it("returns empty array for empty input", () => {
    expect(expandWords([], shorthands)).toEqual([]);
  });
});

describe("formatTime", () => {
  it("formats time as HH:MM", () => {
    const d = new Date("2025-06-15T14:30:00Z");
    const result = formatTime(d);
    // Contains hour and minute (exact output depends on locale/timezone)
    expect(result).toMatch(/\d{2}:\d{2}/);
  });
});

describe("formatTimeFull", () => {
  it("formats as YYYY-MM-DD HH:MM:SS", () => {
    const d = new Date("2025-06-15T14:30:45Z");
    expect(formatTimeFull(d)).toBe("2025-06-15 14:30:45");
  });
});

describe("detectWordsToSpeak", () => {
  it("detects first word with trailing space as new", () => {
    const result = detectWordsToSpeak("hello ", []);
    expect(result.newWords).toEqual(["hello"]);
    expect(result.editedWords).toEqual([]);
  });

  it("detects multiple new words", () => {
    const result = detectWordsToSpeak("hello world ", []);
    expect(result.newWords).toEqual(["hello", "world"]);
    expect(result.editedWords).toEqual([]);
  });

  it("detects appended words after previously spoken", () => {
    const result = detectWordsToSpeak("hello world ", ["hello"]);
    expect(result.newWords).toEqual(["world"]);
    expect(result.editedWords).toEqual([]);
  });

  it("detects edited word at existing position", () => {
    const result = detectWordsToSpeak("I want to go ", [
      "I",
      "wnat",
      "to",
      "go",
    ]);
    expect(result.editedWords).toEqual(["want"]);
    expect(result.newWords).toEqual([]);
  });

  it("does not speak incomplete word (no trailing space)", () => {
    const result = detectWordsToSpeak("hell", []);
    expect(result.newWords).toEqual([]);
    expect(result.editedWords).toEqual([]);
    expect(result.completedWords).toEqual([]);
  });

  it("handles backspace shortening prev", () => {
    const result = detectWordsToSpeak("hello ", ["hello", "world"]);
    expect(result.newWords).toEqual([]);
    expect(result.editedWords).toEqual([]);
    expect(result.completedWords).toEqual(["hello"]);
  });

  it("returns nothing for empty input", () => {
    const result = detectWordsToSpeak("", []);
    expect(result.newWords).toEqual([]);
    expect(result.editedWords).toEqual([]);
    expect(result.completedWords).toEqual([]);
  });

  it("handles word with trailing space after incomplete word", () => {
    const result = detectWordsToSpeak("hello wor", []);
    expect(result.newWords).toEqual(["hello"]);
    expect(result.completedWords).toEqual(["hello"]);
  });
});
