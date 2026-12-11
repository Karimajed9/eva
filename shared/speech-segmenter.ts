import { firstClausePrefix, hasSpeakableContent, segmentsOfSpoken, spokenText, stableSpokenSegments } from "./spoken-text";

/**
 * Working copy of text that is not yet spoken.
 * The assistant message itself is not copied. A code fence or link body past this window is skipped, not stored.
 */
export const SPEECH_WORK_LIMIT = 8_000;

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
 * The first segment may instead end at a confirmed clause once it is long enough.
 * A very short opening sentence waits for the next sentence, releaseOpening, or a flush.
 */
export interface SpeechSegment {
  id: number;
  text: string;
  start: number;
  end: number;
}

export class SpeechSegmenter {
  /** Caller-owned reply, or the unprocessed tail when this segmenter appended the text itself. */
  private source = "";
  private owns = true;
  private readAt = 0;
  /** Raw prefix held while a huge construct after it is skipped. Bounded by SPEECH_WORK_LIMIT. */
  private held = "";
  private spokenAt = 0;
  private nextId = 1;
  private openingReleased = false;

  /** Read the assistant message in place. Does not copy it. */
  observe(source: string): void {
    if (!this.owns && source === this.source) {
      return;
    }
    if (this.nextId === 1 && this.readAt === 0 && this.held.length === 0) {
      this.owns = false;
      this.source = source;
      return;
    }
    if (!this.owns && (source.startsWith(this.source) || this.matchesReadPrefix(source))) {
      this.source = source;
      return;
    }
    if (this.owns && this.nextId === 1 && this.readAt === 0 && this.held.length === 0) {
      this.owns = false;
      this.source = source;
    }
  }

  append(chunk: string): void {
    if (chunk.length === 0) {
      return;
    }
    if (!this.owns) {
      this.source = this.held + this.source.slice(this.readAt);
      this.held = "";
      this.readAt = 0;
      this.owns = true;
    }
    this.source += chunk;
  }

  /** Extra characters kept by the segmenter, not counting a message passed to observe. */
  working(): number {
    const owned = this.owns ? Math.max(0, this.source.length - this.readAt) : 0;
    return this.held.length + owned;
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
    for (let guard = 0; guard < 8 && this.absorb(flush); guard += 1) {
      // A huge fence, think block, or link was dropped from the working text.
    }
    for (let guard = 0; guard < 32; guard += 1) {
      this.skipSilent(flush);
      const view = this.view(flush);
      if (!view) {
        return null;
      }
      const next = this.preview(view.spoken, flush);
      if (!next) {
        return null;
      }
      const before = this.cursorMark();
      const cut = cutForClaim(this.held, this.source, this.readAt, view.limit, next.text);
      if (!cut) {
        return null;
      }
      this.held = cut.held;
      this.readAt = cut.readAt;
      this.compact();
      this.consumeNewlineRun();
      if (!hasSpeakableContent(next.text)) {
        if (this.cursorMark() === before) {
          return null;
        }
        continue;
      }
      const id = this.nextId;
      this.nextId += 1;
      const start = this.spokenAt + next.start;
      const end = this.spokenAt + next.end;
      this.spokenAt = end + 1;
      return { id, text: next.text, start, end };
    }
    return null;
  }

  ready(flush = false): boolean {
    for (let guard = 0; guard < 8 && this.absorb(flush); guard += 1) {
      // Same skip as claim, so a following sentence is visible to the caller.
    }
    this.skipSilent(flush);
    const view = this.view(flush);
    return view !== null && this.preview(view.spoken, flush) !== null;
  }

  /** A short opening sentence is buffered and the next sentence is not ready. */
  holdingOpening(): boolean {
    if (this.openingReleased || this.nextId !== 1) {
      return false;
    }
    const view = this.view(false);
    return view !== null && this.openingDecision(view.spoken, false) === "hold";
  }

  /** Stop waiting. The buffered opening sentences can be claimed on the next pull. */
  releaseOpening(): void {
    this.openingReleased = true;
  }

  reset(): void {
    this.source = "";
    this.owns = true;
    this.readAt = 0;
    this.held = "";
    this.spokenAt = 0;
    this.nextId = 1;
    this.openingReleased = false;
  }

  private matchesReadPrefix(source: string): boolean {
    if (source.length < this.readAt) {
      return false;
    }
    for (let index = 0; index < this.readAt; index += 1) {
      if (source[index] !== this.source[index]) {
        return false;
      }
    }
    return true;
  }

  private compact(): void {
    if (!this.owns || this.readAt === 0) {
      return;
    }
    this.source = this.source.slice(this.readAt);
    this.readAt = 0;
  }

  /** Drop newlines and punctuation-only text that normalization will not speak. */
  private skipSilent(flush: boolean): void {
    for (let guard = 0; guard < 8; guard += 1) {
      const start = this.readAt;
      if (this.held.length === 0 && start >= this.source.length) {
        return;
      }
      const end = Math.min(this.source.length, start + SPEECH_WORK_LIMIT);
      const raw = this.held + this.source.slice(start, end);
      const limit = flush ? raw.length : closedEnd(raw);
      if (limit === 0 || spokenText(raw.slice(0, limit)).length > 0) {
        return;
      }
      this.advanceRaw(limit);
    }
  }

  /** A finished sentence takes the newline run already in the buffer with it. */
  private consumeNewlineRun(): void {
    while (this.held.startsWith("\n")) {
      this.held = this.held.slice(1);
    }
    while (this.readAt < this.source.length && this.source[this.readAt] === "\n") {
      this.readAt += 1;
    }
    this.compact();
  }

  private advanceRaw(consume: number): void {
    if (consume <= 0) {
      return;
    }
    if (consume <= this.held.length) {
      this.held = this.held.slice(consume);
      return;
    }
    this.readAt += consume - this.held.length;
    this.held = "";
    this.compact();
  }

  private cursorMark(): string {
    return `${this.readAt}:${this.held.length}:${this.source.length}`;
  }

  /** Drop a construct whose body is outside the working window. Returns true when the cursor moved. */
  private absorb(flush: boolean): boolean {
    const start = this.readAt;
    if (start >= this.source.length) {
      return false;
    }
    const windowEnd = Math.min(this.source.length, start + SPEECH_WORK_LIMIT);
    const slice = this.source.slice(start, windowEnd);
    const closed = closedEnd(slice);
    if (!flush && closed >= slice.length) {
      return false;
    }
    if (!flush && windowEnd >= this.source.length) {
      return false;
    }
    const at = start + closed;
    const skipped = skipHuge(this.source, at, windowEnd, flush);
    if (!skipped) {
      return false;
    }
    const prefix = this.source.slice(start, at);
    if (this.held.length + prefix.length + skipped.raw.length > SPEECH_WORK_LIMIT) {
      return false;
    }
    this.held += prefix + skipped.raw;
    this.readAt = skipped.end;
    return this.readAt > start;
  }

  private view(flush: boolean): { spoken: string; limit: number } | null {
    if (this.readAt >= this.source.length && this.held.length === 0) {
      return null;
    }
    const start = this.readAt;
    const end = Math.min(this.source.length, start + SPEECH_WORK_LIMIT);
    const raw = this.held + this.source.slice(start, end);
    const closed = flush ? closeMarkdown(raw) : raw.slice(0, closedEnd(raw));
    const spoken = spokenText(closed);
    if (spoken.length === 0) {
      return null;
    }
    const sourceUsed = Math.max(0, Math.min(end - start, closed.length - this.held.length));
    return { spoken, limit: start + sourceUsed };
  }

  private preview(spoken: string, flush: boolean): { text: string; start: number; end: number } | null {
    const opening = this.openingDecision(spoken, flush);
    if (opening === "hold") {
      return null;
    }
    if (opening) {
      return opening;
    }
    if (this.nextId === 1) {
      const trimmed = spoken.trimStart();
      const clause = firstClausePrefix(trimmed);
      if (clause && trimmed.startsWith(clause)) {
        const lead = spoken.length - trimmed.length;
        return { text: clause, start: lead, end: lead + clause.length };
      }
    }
    const planned = flush ? segmentsOfSpoken(spoken) : stableSpokenSegments(spoken);
    const text = planned.find((part) => part.length > 0);
    if (!text) {
      return null;
    }
    const trimmed = spoken.trimStart();
    const lead = spoken.length - trimmed.length;
    if (!trimmed.startsWith(text)) {
      return null;
    }
    return { text, start: lead, end: lead + text.length };
  }

  /**
   * At the start of a reply, keep a run of very short sentences until a longer one arrives.
   * Returns the combined span, "hold" while that longer sentence is still missing, or null
   * when the opening sentence is already long enough to speak.
   */
  private openingDecision(spoken: string, flush: boolean): { text: string; start: number; end: number } | "hold" | null {
    if (flush || this.nextId !== 1) {
      return null;
    }
    const trimmed = spoken.trimStart();
    const lead = spoken.length - trimmed.length;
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
    return { text, start: lead, end: lead + text.length };
  }
}

function cutForClaim(
  held: string,
  source: string,
  readAt: number,
  limit: number,
  claimed: string,
): { held: string; readAt: number } | null {
  const span = Math.max(0, limit - readAt);
  const total = held.length + span;
  let low = 1;
  let high = total;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const spoken = spokenText(piece(held, source, readAt, mid));
    if (spoken.startsWith(claimed)) {
      found = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  if (found < 0) {
    return null;
  }
  if (found <= held.length) {
    return { held: held.slice(found), readAt };
  }
  return { held: "", readAt: readAt + (found - held.length) };
}

function piece(held: string, source: string, readAt: number, cut: number): string {
  if (cut <= held.length) {
    return held.slice(0, cut);
  }
  return held + source.slice(readAt, readAt + (cut - held.length));
}

function skipHuge(
  source: string,
  at: number,
  windowEnd: number,
  flush: boolean,
): { raw: string; end: number } | null {
  if (source.startsWith("```", at)) {
    const close = source.indexOf("```", at + 3);
    if (close < 0) {
      return flush ? { raw: "```\n```", end: source.length } : null;
    }
    if (close + 3 <= windowEnd) {
      return null;
    }
    return { raw: "```\n```", end: close + 3 };
  }
  const think = thinkAt(source, at);
  if (think > 0) {
    const rest = source.slice(at);
    const close = rest.search(/<\/think(?:ing)?>/i);
    if (close < 0) {
      return flush ? { raw: "<think></think>", end: source.length } : null;
    }
    const end = at + close + (rest.slice(close).match(/^<\/think(?:ing)?>/i)?.[0].length ?? 0);
    if (end <= windowEnd) {
      return null;
    }
    return { raw: "<think></think>", end };
  }
  if (source[at] === "`") {
    const close = source.indexOf("`", at + 1);
    if (close < 0) {
      return flush ? { raw: "`code omitted`", end: source.length } : null;
    }
    if (close <= windowEnd) {
      return null;
    }
    return { raw: "`code omitted`", end: close + 1 };
  }
  if (source[at] === "[") {
    const labelEnd = source.indexOf("]", at + 1);
    if (labelEnd < 0 || source[labelEnd + 1] !== "(") {
      return null;
    }
    const close = source.indexOf(")", labelEnd + 2);
    if (close < 0) {
      return flush ? { raw: ` ${source.slice(at + 1, labelEnd)} `, end: source.length } : null;
    }
    if (close <= windowEnd) {
      return null;
    }
    return { raw: ` ${source.slice(at + 1, labelEnd)} `, end: close + 1 };
  }
  return null;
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
