import { describe, expect, it } from "vitest";
import { SpeechSegmenter } from "./speech-segmenter";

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
});
