const ABBREVIATIONS = new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "vs",
  "etc",
  "e.g",
  "i.e",
  "u.s",
  "u.k",
]);

/** One Kokoro request stays at or under this length. */
export const MAX_SEGMENT_CHARS = 500;
/**
 * The first spoken segment may end at a confirmed clause once it reaches this length.
 * Later segments stay on sentence boundaries.
 */
export const FIRST_CLAUSE_CHARS = 80;
/** Fragments shorter than this stay held so they can join a neighbor. */
export const SHORT_FRAGMENT_CHARS = 40;

export function spokenText(source: string): string {
  return normalizeSpoken(source);
}

function normalizeSpoken(source: string): string {
  let text = source.replace(/\r\n/g, "\n");
  text = text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, " ");
  text = text.replace(/<\|[^|>]{1,40}\|>/g, " ");
  text = text.replace(/```[\w-]*\n?[\s\S]*?```/g, " code block omitted. ");
  text = text.replace(/`[^`\n]{1,80}`/g, (token) => ` ${token.slice(1, -1)} `);
  text = text.replace(/`[^`]*`/g, " code omitted. ");
  text = text.replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:)[^)\s]+\)/gi, " $1 ");
  text = text.replace(/https?:\/\/\S+/gi, " a link ");
  text = text.replace(/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/gm, " ");
  text = text.replace(/\|/g, ", ");
  text = text.replace(/^#{1,6}\s+/gm, "");
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/^\s*[-*+]\s+/gm, "");
  text = text.replace(/^\s*(\d+)[.)]\s+/gm, "$1, ");
  text = text.replace(/[*_~]+/g, "");
  text = text.replace(/[ \t]+\n/g, "\n");
  text = joinParagraphs(text);
  return dropUnspeakable(text.replace(/\s{2,}/g, " ").trim());
}

/** A segment Kokoro can speak. Punctuation alone is not speech in any language. */
export function hasSpeakableContent(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/**
 * A newline after . ! or ? is the same sentence break, so it must not add another mark.
 * A newline after any other character starts a sentence. A run is consumed together.
 */
function joinParagraphs(text: string): string {
  return text.replace(/\n+/g, (_run, offset: number) => {
    const previous = previousGraphic(text, offset);
    if (previous === undefined || previous === "." || previous === "!" || previous === "?") {
      return " ";
    }
    return ". ";
  });
}

function previousGraphic(text: string, offset: number): string | undefined {
  let index = offset - 1;
  while (index >= 0 && (text[index] === " " || text[index] === "\t")) {
    index -= 1;
  }
  return index >= 0 ? text[index] : undefined;
}

function dropUnspeakable(spoken: string): string {
  if (!hasSpeakableContent(spoken)) {
    return "";
  }
  const { complete, tail } = splitSentences(spoken);
  const kept = complete.filter(hasSpeakableContent);
  if (hasSpeakableContent(tail)) {
    kept.push(tail);
  }
  return kept.join(" ");
}

export function speakableSegments(source: string): string[] {
  return segmentsOfSpoken(spokenText(source));
}

/** Sentence splits of text that has already been normalized for speech. */
export function segmentsOfSpoken(spoken: string): string[] {
  if (spoken.length === 0) {
    return [];
  }
  const parts: string[] = [];
  let start = 0;
  for (let index = 0; index < spoken.length; index += 1) {
    const mark = spoken[index];
    if ((mark === "." || mark === "!" || mark === "?") && boundary(spoken, index)) {
      while (index + 1 < spoken.length && spoken[index + 1] === ".") {
        index += 1;
      }
      const piece = spoken.slice(start, index + 1).trim();
      if (piece.length > 0) {
        parts.push(piece);
      }
      start = index + 1;
    }
  }
  const tail = spoken.slice(start).trim();
  if (tail.length > 0) {
    parts.push(tail);
  }
  return boundSegments(mergeShort(parts.flatMap(splitLong)));
}

/**
 * Prefix of the first sentence that can be spoken early.
 * The clause mark must already be followed by the start of the next word, so a comma
 * still arriving in the next delta, a thousands separator, or a time cannot split the phrase.
 * Returns null when the first sentence has no safe clause at or after FIRST_CLAUSE_CHARS.
 */
export function firstClausePrefix(trimmed: string): string | null {
  const limit = firstSentenceLimit(trimmed);
  for (let index = 0; index < limit; index += 1) {
    const mark = trimmed[index];
    if (mark !== "," && mark !== ";" && mark !== ":") {
      continue;
    }
    if (!clauseReady(trimmed, index)) {
      continue;
    }
    const left = trimmed.slice(0, index + 1).trim();
    if (left.length >= FIRST_CLAUSE_CHARS && left.length <= MAX_SEGMENT_CHARS) {
      return left;
    }
  }
  return null;
}

/**
 * Complete sentences that can be spoken now.
 * A sentence is released when its closing punctuation arrives, including a short one.
 * The unfinished tail stays held. A sentence is split only after MAX_SEGMENT_CHARS,
 * and then on a phrase boundary.
 */
export function stableSpokenSegments(spoken: string): string[] {
  const { complete, tail } = splitSentences(spoken);
  const pieces = complete.flatMap(splitLong);
  if (tail.length > MAX_SEGMENT_CHARS) {
    const extra = splitLong(tail);
    pieces.push(...extra.slice(0, -1));
  }
  return pieces.filter((part) => part.length > 0);
}

function splitSentences(spoken: string): { complete: string[]; tail: string } {
  const complete: string[] = [];
  let start = 0;
  for (let index = 0; index < spoken.length; index += 1) {
    const mark = spoken[index];
    if ((mark === "." || mark === "!" || mark === "?") && boundary(spoken, index)) {
      while (index + 1 < spoken.length && spoken[index + 1] === ".") {
        index += 1;
      }
      const piece = spoken.slice(start, index + 1).trim();
      if (piece.length > 0) {
        complete.push(piece);
      }
      start = index + 1;
    }
  }
  return { complete, tail: spoken.slice(start).trim() };
}

function firstSentenceLimit(spoken: string): number {
  for (let index = 0; index < spoken.length; index += 1) {
    const mark = spoken[index];
    if ((mark === "." || mark === "!" || mark === "?") && boundary(spoken, index)) {
      return index;
    }
  }
  return spoken.length;
}

function clauseReady(text: string, index: number): boolean {
  const mark = text[index];
  const token = followingToken(text, index);
  if (token === null) {
    return false;
  }
  const previous = text[index - 1];
  if (digit(previous) && (mark === ":" || digit(token[0]))) {
    return false;
  }
  if (mark === ":" && urlSchemeBefore(text, index)) {
    return false;
  }
  if (mark === "," && abbreviationBefore(text, index)) {
    return false;
  }
  return true;
}

function followingToken(text: string, index: number): string | null {
  let cursor = index + 1;
  if (cursor >= text.length || !/\s/u.test(text[cursor] ?? "")) {
    return null;
  }
  while (cursor < text.length && /\s/u.test(text[cursor] ?? "")) {
    cursor += 1;
  }
  if (cursor >= text.length) {
    return null;
  }
  return text.slice(cursor);
}

function abbreviationBefore(text: string, index: number): boolean {
  let start = index - 1;
  while (start >= 0 && /[A-Za-z.]/u.test(text[start] ?? "")) {
    start -= 1;
  }
  const word = text.slice(start + 1, index).toLowerCase();
  return ABBREVIATIONS.has(word) || ABBREVIATIONS.has(word.replace(/\.$/u, ""));
}

function urlSchemeBefore(text: string, index: number): boolean {
  const window = text.slice(Math.max(0, index - 8), index).toLowerCase();
  return window.endsWith("http") || window.endsWith("https") || window.endsWith("mailto");
}

function boundary(text: string, index: number): boolean {
  const mark = text[index];
  if ((mark === "." || mark === ",") && digit(text[index - 1]) && (digit(text[index + 1]) || (mark === "." && index === text.length - 1))) {
    return false;
  }
  const next = text[index + 1];
  if (next !== undefined && !/\s/u.test(next) && next !== "." && next !== "\"" && next !== "'") {
    return false;
  }
  if (mark === "." && abbreviation(text, index)) {
    return false;
  }
  return true;
}

function abbreviation(text: string, dotIndex: number): boolean {
  let start = dotIndex - 1;
  while (start >= 0 && /[A-Za-z.]/u.test(text[start] ?? "")) {
    start -= 1;
  }
  return ABBREVIATIONS.has(text.slice(start + 1, dotIndex).toLowerCase());
}

function digit(value: string | undefined): boolean {
  return value !== undefined && value >= "0" && value <= "9";
}

function splitLong(part: string): string[] {
  if (part.length <= MAX_SEGMENT_CHARS) {
    return [part];
  }
  const pieces: string[] = [];
  let rest = part;
  while (rest.length > MAX_SEGMENT_CHARS) {
    const window = rest.slice(0, MAX_SEGMENT_CHARS);
    const comma = window.lastIndexOf(", ");
    const space = window.lastIndexOf(" ");
    const cut = comma > 80 ? comma + 1 : space > 80 ? space : MAX_SEGMENT_CHARS;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) {
    pieces.push(rest);
  }
  return pieces;
}

function mergeShort(parts: string[]): string[] {
  const merged: string[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (last && (last.length < SHORT_FRAGMENT_CHARS || part.length < SHORT_FRAGMENT_CHARS) && last.length + 1 + part.length <= MAX_SEGMENT_CHARS) {
      merged[merged.length - 1] = `${last} ${part}`;
      continue;
    }
    merged.push(part);
  }
  return merged;
}

function boundSegments(parts: string[]): string[] {
  return parts
    .map((part) => (part.length > MAX_SEGMENT_CHARS ? part.slice(0, MAX_SEGMENT_CHARS).trim() : part))
    .filter((part) => part.length > 0);
}
