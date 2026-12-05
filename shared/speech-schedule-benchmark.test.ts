import { describe, expect, it } from "vitest";
import { OPENING_HOLD_MS, OPENING_SHORT_CHARS, SpeechSegmenter } from "./speech-segmenter";

const PARAGRAPH = [
  "Dr. Eva lives in the U.S. and the total is 3.14 today.",
  "The weather is bright and clear across the valley.",
  "Please continue with this longer explanation today.",
].join(" ");

/** Simulated. Real Kokoro timings come from speech/kokoro/benchmark.py. */
const MS_PER_CHAR = 50;
const REALTIME_FACTOR = 0.25;

interface Scheduled {
  gaps: number;
  underruns: number;
  startupMs: number;
}

function segmentsFrom(tokens: string[]): string[] {
  const segmenter = new SpeechSegmenter();
  const spoken: string[] = [];
  for (const token of tokens) {
    segmenter.append(token);
    let next = segmenter.pull();
    while (next) {
      spoken.push(next);
      next = segmenter.pull();
    }
  }
  let next = segmenter.pull(true);
  while (next) {
    spoken.push(next);
    next = segmenter.pull(true);
  }
  return spoken;
}

function schedule(readyAt: number[], mode: "ended" | "timeline"): Scheduled {
  let synthFree = 0;
  let timeline = 0;
  let gaps = 0;
  let underruns = 0;
  let startupMs = 0;
  for (const [index, ready] of readyAt.entries()) {
    const audioMs = MS_PER_CHAR * 40;
    const synthMs = audioMs * REALTIME_FACTOR;
    const synthStart = Math.max(ready, synthFree);
    const synthDone = synthStart + synthMs;
    synthFree = synthDone;
    const start = Math.max(timeline, synthDone);
    if (index === 0) {
      startupMs = start;
    } else if (start > timeline) {
      gaps += start - timeline;
      underruns += 1;
    }
    timeline = start + audioMs;
    if (mode === "ended") {
      synthFree = timeline;
    }
  }
  return { gaps, underruns, startupMs };
}

describe("simulated speech schedule", () => {
  it("keeps the paragraph as complete sentences for a fast and a slow token stream", () => {
    const fast = segmentsFrom([PARAGRAPH]);
    const slow = segmentsFrom(PARAGRAPH.split(/(\s+)/u).filter((part) => part.length > 0));
    expect(fast).toEqual(slow);
    expect(fast.every((part) => /[.!?]"?$/u.test(part))).toBe(true);
    expect(fast.join(" ")).toBe(PARAGRAPH);
  });

  it("records a gap when the next buffer waits for the previous one to end", () => {
    const ready = [0, 0, 0];
    const waiting = schedule(ready, "ended");
    const clock = schedule(ready, "timeline");
    expect(waiting.underruns).toBeGreaterThan(0);
    expect(waiting.gaps).toBeGreaterThan(0);
    expect(clock.underruns).toBe(0);
    expect(clock.gaps).toBe(0);
    expect(clock.startupMs).toBe(waiting.startupMs);
  });

  it("explains a short opening pause as a late buffer, not as edge silence", () => {
    const measured = [
      { chars: 54, synthMs: 1109, audioMs: 4933, leadMs: 93, tailMs: 140 },
      { chars: 50, synthMs: 687, audioMs: 2691, leadMs: 86, tailMs: 281 },
      { chars: 53, synthMs: 831, audioMs: 3170, leadMs: 41, tailMs: 284 },
    ];
    const played = measured.map((row) => {
      const leadCut = row.leadMs > 80 ? row.leadMs - 40 : 0;
      const tailCut = row.tailMs > 200 ? row.tailMs - 80 : 0;
      return row.audioMs - leadCut - tailCut;
    });
    const msPerChar = played.reduce((sum, audio, index) => sum + audio / measured[index]!.chars, 0) / measured.length;
    const openerAudioMs = Math.round(msPerChar * "Absolutely.".length);
    const openerSynthMs = Math.round(openerAudioMs * 0.25);
    const followSynthMs = Math.round(measured.reduce((sum, row) => sum + row.synthMs, 0) / measured.length);
    const openerEndsMs = openerSynthMs + openerAudioMs;
    const followArrivesMs = openerEndsMs;
    const separateGapMs = followArrivesMs + followSynthMs - openerEndsMs;
    const keptEdgeMs = 140 + 40;
    expect(openerAudioMs).toBeGreaterThan(600);
    expect(openerAudioMs).toBeLessThan(1_000);
    expect(separateGapMs).toBeGreaterThan(keptEdgeMs);
    expect(separateGapMs).toBe(followSynthMs);
    const joinedAtMs = 400;
    const joinedChars = "Absolutely. I think that's a great idea.".length;
    const joinedSynthMs = Math.round(msPerChar * joinedChars * 0.25);
    expect(joinedAtMs + joinedSynthMs).toBeGreaterThan(openerSynthMs);
    expect(OPENING_HOLD_MS).toBeLessThanOrEqual(openerAudioMs);
    expect(OPENING_HOLD_MS).toBeGreaterThan(joinedAtMs);
    expect("Absolutely.".length).toBeLessThanOrEqual(OPENING_SHORT_CHARS);
    expect("I think that's a great idea.".length).toBeGreaterThan(OPENING_SHORT_CHARS);
    expect("Yes.".length).toBeLessThanOrEqual(OPENING_SHORT_CHARS);
  });
});
