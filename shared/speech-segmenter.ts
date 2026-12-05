import {
  MAX_SPOKEN_CHARS,
  segmentsOfSpoken,
  spokenText,
  spokenTextExceedsLimit,
  stableSpokenSegments,
} from "./spoken-text";

/** Raw buffer cap. Spoken text is already capped; this bounds markdown and unfinished constructs. */
const MAX_RAW_CHARS = MAX_SPOKEN_CHARS * 2;

/**
 * Opening sentences at or under this length are introductory.
 * "Absolutely." is 11 characters and waits. "I think that's a great idea." is 27 and does not.
 */
export const OPENING_SHORT_CHARS = 16;

/**
 * How long those opening sentences may wait for the next one.
 * Measured Kokoro clips of about 50 characters are 2.4–4.9 s of audio and take 0.7–1.1 s to synthesize.
 * An 11-character opener is about 0.7 s of audio after edge trimming, so it ends before the next clip can be ready.
 * The wait stays inside that opener instead of holding for a full extra synthesis.
 */
export const OPENING_HOLD_MS = 700;

/**
 * Turns a growing assistant reply into ordered speech segments.
 * Incomplete markdown and links stay buffered.
 * A normal finished sentence is available immediately.
 * A very short opening sentence waits for the next sentence, releaseOpening, or a flush.
 */
export interface SpeechSegment {
  id: number;
  text: string;
  start: number;
  end: number;
}

export class SpeechSegmenter {
  private raw = "";
  private cursor = 0;
  private consumed = "";
  private nextId = 1;
  private blocked = false;
  private openingReleased = false;

  append(chunk: string): void {
    if (chunk.length === 0 || this.blocked) {
      return;
    }
    const room = MAX_RAW_CHARS - this.raw.length;
    if (room <= 0) {
      this.blocked = true;
      return;
    }
    this.raw += chunk.slice(0, room);
    const closed = this.raw.slice(0, closedEnd(this.raw));
    if (this.raw.length >= MAX_RAW_CHARS || spokenTextExceedsLimit(closed)) {
      this.blocked = true;
      if (spokenTextExceedsLimit(closed)) {
        this.raw = closed;
      }
    }
  }

  /** One segment. Pass true after generation completes so a held fragment is included. */
  pull(flush = false): string | null {
    return this.claim(flush)?.text ?? null;
  }

  /**
   * Claims the next unspoken span. The id increases by one each claim.
   * The cursor only moves forward, so a span cannot be claimed twice.
   */
  claim(flush = false): SpeechSegment | null {
    const spoken = this.spoken(flush);
    this.resync(spoken);
    const next = this.preview(spoken, flush);
    if (!next) {
      return null;
    }
    this.cursor = next.end;
    if (spoken[this.cursor] === " ") {
      this.cursor += 1;
    }
    this.consumed = spoken.slice(0, this.cursor);
    const id = this.nextId;
    this.nextId += 1;
    return { id, text: next.text, start: next.start, end: next.end };
  }

  ready(flush = false): boolean {
    const spoken = this.spoken(flush);
    this.resync(spoken);
    return this.preview(spoken, flush) !== null;
  }

  /** Accepted speech hit the spoken-text cap. Further appends are ignored. */
  overLimit(): boolean {
    return this.blocked;
  }

  /** A short opening sentence is buffered and the next sentence is not ready. */
  holdingOpening(): boolean {
    if (this.openingReleased || this.blocked) {
      return false;
    }
    const spoken = this.spoken(false);
    this.resync(spoken);
    return this.openingDecision(spoken, false) === "hold";
  }

  /** Stop waiting. The buffered opening sentences can be claimed on the next pull. */
  releaseOpening(): void {
    this.openingReleased = true;
  }

  reset(): void {
    this.raw = "";
    this.cursor = 0;
    this.consumed = "";
    this.nextId = 1;
    this.blocked = false;
    this.openingReleased = false;
  }

  private spoken(flush: boolean): string {
    const closed = this.raw.slice(0, closedEnd(this.raw));
    if (!this.blocked && spokenTextExceedsLimit(closed)) {
      this.blocked = true;
      this.raw = closed;
    }
    const source = flush || this.blocked ? closeMarkdown(this.raw) : closed;
    return spokenText(source);
  }

  /** If earlier characters change, keep only the still-matching prefix. Never rewind to replay a finished span. */
  private resync(spoken: string): void {
    const limit = Math.min(this.cursor, spoken.length, this.consumed.length);
    let index = 0;
    while (index < limit && spoken[index] === this.consumed[index]) {
      index += 1;
    }
    if (index === this.cursor) {
      return;
    }
    this.cursor = index;
    this.consumed = spoken.slice(0, index);
  }

  private preview(spoken: string, flush: boolean): { text: string; start: number; end: number } | null {
    const opening = this.openingDecision(spoken, flush);
    if (opening === "hold") {
      return null;
    }
    if (opening) {
      return opening;
    }
    const rest = spoken.slice(this.cursor);
    const planned = flush || this.blocked ? segmentsOfSpoken(rest) : stableSpokenSegments(rest);
    const text = planned.find((part) => part.length > 0);
    if (!text) {
      return null;
    }
    const trimmed = rest.trimStart();
    const lead = rest.length - trimmed.length;
    if (!trimmed.startsWith(text)) {
      return null;
    }
    const start = this.cursor + lead;
    return { text, start, end: start + text.length };
  }

  /**
   * At the start of a reply, keep a run of very short sentences until a longer one arrives.
   * Returns the combined span, "hold" while that longer sentence is still missing, or null
   * when the opening sentence is already long enough to speak.
   */
  private openingDecision(spoken: string, flush: boolean): { text: string; start: number; end: number } | "hold" | null {
    if (flush || this.blocked || this.cursor !== 0) {
      return null;
    }
    const rest = spoken.slice(this.cursor);
    const trimmed = rest.trimStart();
    const lead = rest.length - trimmed.length;
    const sentences = stableSpokenSegments(trimmed);
    if (sentences.length === 0) {
      return null;
    }
    let shorts = 0;
    while (shorts < sentences.length && (sentences[shorts]?.length ?? 0) <= OPENING_SHORT_CHARS) {
      shorts += 1;
    }
    if (shorts === 0) {
      return null;
    }
    if (shorts === sentences.length && !this.openingReleased) {
      return "hold";
    }
    const included = sentences.slice(0, shorts < sentences.length ? shorts + 1 : shorts);
    const endInTrimmed = coverEnd(trimmed, included);
    if (endInTrimmed < 0) {
      return null;
    }
    const text = trimmed.slice(0, endInTrimmed);
    const start = this.cursor + lead;
    return { text, start, end: start + text.length };
  }
}

function coverEnd(trimmed: string, parts: string[]): number {
  let cursor = 0;
  for (const part of parts) {
    const slice = trimmed.slice(cursor);
    const skip = slice.length - slice.trimStart().length;
    const at = cursor + skip;
    if (!trimmed.startsWith(part, at)) {
      return -1;
    }
    cursor = at + part.length;
  }
  return cursor;
}

/** Index before an unfinished fence, link, URL, code span, or thinking block. */
export function closedEnd(raw: string): number {
  let index = 0;
  while (index < raw.length) {
    if (raw.startsWith("```", index)) {
      const close = raw.indexOf("```", index + 3);
      if (close < 0) {
        return index;
      }
      index = close + 3;
      continue;
    }
    const think = thinkAt(raw, index);
    if (think > 0) {
      const close = raw.slice(index).search(/<\/think(?:ing)?>/i);
      if (close < 0) {
        return index;
      }
      index += close + (raw.slice(index + close).match(/^<\/think(?:ing)?>/i)?.[0].length ?? 0);
      continue;
    }
    if (raw.startsWith("https://", index) || raw.startsWith("http://", index)) {
      let end = index;
      while (end < raw.length && !/\s/u.test(raw[end] ?? "")) {
        end += 1;
      }
      if (end === raw.length) {
        return index;
      }
      index = end;
      continue;
    }
    if (raw[index] === "<" && incompleteThink(raw, index)) {
      return index;
    }
    if (raw[index] === "[") {
      const close = linkEnd(raw, index);
      if (close > 0) {
        index = close;
        continue;
      }
      if (danglingLink(raw, index)) {
        return index;
      }
      index += 1;
      continue;
    }
    if (raw[index] === "`") {
      const close = raw.indexOf("`", index + 1);
      if (close < 0) {
        return index;
      }
      index = close + 1;
      continue;
    }
    index += 1;
  }
  return raw.length;
}

function incompleteThink(raw: string, index: number): boolean {
  const rest = raw.slice(index);
  if (rest.includes(">")) {
    return false;
  }
  return /^<\/?t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?)?$/i.test(rest);
}

function thinkAt(raw: string, index: number): number {
  const slice = raw.slice(index);
  const match = /^<think(?:ing)?>/i.exec(slice);
  return match ? match[0].length : 0;
}

function danglingLink(raw: string, start: number): boolean {
  const rest = raw.slice(start);
  const labelEnd = rest.indexOf("]");
  if (labelEnd < 0) {
    return rest.length <= 80;
  }
  const after = rest[labelEnd + 1];
  return after === undefined || after === "(";
}

function linkEnd(raw: string, start: number): number {
  const label = raw.indexOf("]", start + 1);
  if (label < 0 || raw[label + 1] !== "(") {
    return -1;
  }
  const close = raw.indexOf(")", label + 2);
  return close < 0 ? -1 : close + 1;
}

function closeMarkdown(raw: string): string {
  let text = raw;
  const fences = text.match(/```/g)?.length ?? 0;
  if (fences % 2 === 1) {
    text += "\n```";
  }
  const opens = text.match(/<think(?:ing)?>/gi)?.length ?? 0;
  const closes = text.match(/<\/think(?:ing)?>/gi)?.length ?? 0;
  if (opens > closes) {
    text += "</think>";
  }
  return text;
}
