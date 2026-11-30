import {
  MAX_SPOKEN_CHARS,
  segmentsOfSpoken,
  spokenText,
  stableSpokenSegments,
} from "./spoken-text";

/**
 * Turns a growing assistant reply into ordered speech segments.
 * Incomplete markdown, links, and the latest sentence stay buffered.
 */
export class SpeechSegmenter {
  private raw = "";
  private spokenEmitted = "";
  private blocked = false;

  append(chunk: string): void {
    if (chunk.length === 0 || this.blocked) {
      return;
    }
    this.raw += chunk;
  }

  /** One segment. Pass true after generation completes so the held sentence is included. */
  pull(flush = false): string | null {
    return this.take(flush);
  }

  ready(flush = false): boolean {
    return this.fresh(flush).length > 0;
  }

  /** The reply is too long to keep speaking without cutting words. */
  overLimit(): boolean {
    return this.blocked;
  }

  reset(): void {
    this.raw = "";
    this.spokenEmitted = "";
    this.blocked = false;
  }

  private take(flush: boolean): string | null {
    const next = this.fresh(flush)[0];
    if (!next) {
      return null;
    }
    this.spokenEmitted = this.spokenEmitted.length === 0 ? next : `${this.spokenEmitted} ${next}`;
    return next;
  }

  private fresh(flush: boolean): string[] {
    if (this.blocked) {
      return [];
    }
    const source = flush ? closeMarkdown(this.raw) : this.raw.slice(0, closedEnd(this.raw));
    const spoken = spokenText(source);
    if (spoken.length >= MAX_SPOKEN_CHARS && source.trim().length > spoken.length) {
      this.blocked = true;
      return [];
    }
    const planned = flush ? segmentsOfSpoken(spoken) : stableSpokenSegments(spoken);
    return unsounded(planned, this.spokenEmitted);
  }
}

function unsounded(planned: string[], emitted: string): string[] {
  if (emitted.length === 0) {
    return planned;
  }
  let consumed = emitted;
  const fresh: string[] = [];
  for (const segment of planned) {
    if (consumed.length === 0) {
      fresh.push(segment);
      continue;
    }
    if (consumed === segment || consumed.startsWith(`${segment} `)) {
      consumed = consumed.slice(segment.length).replace(/^ /, "");
      continue;
    }
    if (segment.startsWith(consumed)) {
      const extra = segment.slice(consumed.length).trim();
      consumed = "";
      if (extra.length > 0) {
        fresh.push(extra);
      }
      continue;
    }
    fresh.push(segment);
    consumed = "";
  }
  return fresh;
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
    if (raw[index] === "[") {
      const close = linkEnd(raw, index);
      if (close < 0) {
        return index;
      }
      index = close;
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

function thinkAt(raw: string, index: number): number {
  const slice = raw.slice(index);
  const match = /^<think(?:ing)?>/i.exec(slice);
  return match ? match[0].length : 0;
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
