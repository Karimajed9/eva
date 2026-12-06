import { describe, expect, it } from "vitest";
import type { TtsResult } from "../../../shared/tts";
import { OPENING_HOLD_MS, type SpeechSegment } from "../../../shared/speech-segmenter";
import { SpeechPipeline, speechTimingTitle, type SpeechPipelineDeps, type SpeechTimings } from "./speech-pipeline";

const longer = "I think that's a great idea.";
const normal = "The weather today is bright and clear across the whole valley.";

function ok(): TtsResult {
  return { ok: true, audio: new Uint8Array([1, 2, 3, 4]), elapsedMs: 5, loadMs: 0, audioMs: 400, sampleRate: 24000 };
}

function rig() {
  const synthesized: SpeechSegment[] = [];
  const played: number[] = [];
  const titles: string[] = [];
  const timers: Array<{ delay: number; run: () => void; cancelled: boolean }> = [];
  const deps: SpeechPipelineDeps = {
    now: () => 1_000,
    origin: 0,
    generation: 4,
    live: () => true,
    schedule(delay, run) {
      const timer = { delay, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    async synthesize(segment) {
      synthesized.push({ ...segment, text: segment.text });
      return ok();
    },
    async play(_audio, onStart, onEnded) {
      played.push(synthesized.at(-1)?.id ?? 0);
      onStart(0);
      onEnded?.();
    },
    stopPlayback() {},
    cancelSynthesis() {},
    onPhase() {},
    onTimings(title) {
      titles.push(title);
    },
  };
  return {
    pipeline: new SpeechPipeline(deps),
    synthesized,
    played,
    titles,
    timers,
    fire() {
      const timer = timers.find((item) => !item.cancelled);
      timer?.run();
    },
  };
}

async function settle(turns = 20): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

describe("short opening speech", () => {
  it("joins Yes with the following sentence and speaks that span once", async () => {
    const run = rig();
    run.pipeline.push("Yes.");
    await settle(4);
    expect(run.synthesized).toEqual([]);
    run.pipeline.push(` ${normal}`);
    await settle();
    expect(run.synthesized.map((segment) => segment.text)).toEqual([`Yes. ${normal}`]);
    expect(run.synthesized.map((segment) => segment.id)).toEqual([1]);
    expect(run.played).toEqual([1]);
    expect(run.timers.every((timer) => timer.cancelled)).toBe(true);
    expect(run.pipeline.trace().map((item) => item.stage)).toEqual(["completed"]);
  });

  it("speaks Absolutely on its own when the next sentence arrives after the hold", async () => {
    const run = rig();
    run.pipeline.push("Absolutely.");
    await settle(4);
    expect(run.synthesized).toEqual([]);
    expect(run.timers.map((timer) => timer.delay)).toEqual([OPENING_HOLD_MS]);
    run.fire();
    await settle();
    run.pipeline.push(` ${longer}`);
    await settle();
    expect(run.synthesized.map((segment) => segment.text)).toEqual(["Absolutely.", longer]);
    expect(run.synthesized.map((segment) => segment.id)).toEqual([1, 2]);
    expect(run.played).toEqual([1, 2]);
    expect(new Set(run.pipeline.trace().map((item) => item.id)).size).toBe(2);
  });

  it("speaks a standalone one-word reply as soon as generation finishes", async () => {
    const run = rig();
    run.pipeline.push("Yes.");
    run.pipeline.finish();
    await settle();
    expect(run.synthesized.map((segment) => segment.text)).toEqual(["Yes."]);
    expect(run.played).toEqual([1]);
    expect(run.timers.every((timer) => timer.cancelled)).toBe(true);
    run.fire();
    await settle();
    expect(run.synthesized).toHaveLength(1);
  });

  it("starts a normal opening sentence without arming the hold", async () => {
    const run = rig();
    run.pipeline.push(normal);
    await settle();
    expect(run.timers).toEqual([]);
    expect(run.synthesized.map((segment) => segment.text)).toEqual([normal]);
    expect(run.played).toEqual([1]);
  });

  it("joins several short openings with the first longer sentence", async () => {
    const run = rig();
    run.pipeline.push("Oh. Yes. Absolutely.");
    await settle(4);
    expect(run.synthesized).toEqual([]);
    run.pipeline.push(` ${longer}`);
    await settle();
    expect(run.synthesized.map((segment) => segment.text)).toEqual([`Oh. Yes. Absolutely. ${longer}`]);
    expect(run.synthesized.map((segment) => segment.id)).toEqual([1]);
    expect(run.played).toEqual([1]);
    expect(run.timers.every((timer) => timer.cancelled)).toBe(true);
    run.fire();
    await settle();
    expect(run.synthesized).toHaveLength(1);
  });

  it("keeps a slow second sentence with the opener when it finishes inside the hold", async () => {
    const run = rig();
    const words = `Absolutely. ${longer}`.split(" ");
    for (const [index, word] of words.entries()) {
      run.pipeline.push(index === 0 ? word : ` ${word}`);
      await Promise.resolve();
    }
    await settle();
    expect(run.synthesized.map((segment) => segment.text)).toEqual([`Absolutely. ${longer}`]);
    expect(run.played).toEqual([1]);
    expect(run.timers.every((timer) => timer.cancelled)).toBe(true);
  });

  it("releases the opener when tokens stay slow past the hold, without repeating it", async () => {
    const run = rig();
    run.pipeline.push("Absolutely. I think");
    await settle(4);
    run.fire();
    await settle();
    expect(run.synthesized.map((segment) => segment.text)).toEqual(["Absolutely."]);
    run.pipeline.push(" that's a great idea.");
    await settle();
    expect(run.synthesized.map((segment) => segment.text)).toEqual(["Absolutely.", longer]);
    expect(run.synthesized.map((segment) => segment.id)).toEqual([1, 2]);
    expect(run.played).toEqual([1, 2]);
  });

  it("drops a buffered opening when speech is cancelled", async () => {
    const run = rig();
    run.pipeline.push("Absolutely.");
    await settle(4);
    expect(run.synthesized).toEqual([]);
    run.pipeline.stop();
    run.fire();
    await settle();
    expect(run.synthesized).toEqual([]);
    expect(run.played).toEqual([]);
    expect(run.pipeline.trace()).toEqual([]);
    expect(run.timers.every((timer) => timer.cancelled)).toBe(true);
  });

  it("does not hold a short sentence that follows a normal one", async () => {
    const run = rig();
    run.pipeline.push(normal);
    await settle();
    run.pipeline.push(" Yes.");
    await settle();
    expect(run.synthesized.map((segment) => segment.text)).toEqual([normal, "Yes."]);
    expect(run.timers).toEqual([]);
    expect(run.played).toEqual([1, 2]);
  });

  it("counts a late follow-up buffer as an underrun", async () => {
    let starts = 0;
    const titles: string[] = [];
    const pipeline = new SpeechPipeline({
      now: () => 1_000,
      origin: 0,
      generation: 4,
      live: () => true,
      async synthesize() {
        return ok();
      },
      async play(_audio, onStart, onEnded) {
        starts += 1;
        onStart(starts === 1 ? 0 : 900);
        onEnded?.();
      },
      stopPlayback() {},
      cancelSynthesis() {},
      onPhase() {},
      onTimings(title) {
        titles.push(title);
      },
    });
    const second = "The river stays quiet until the evening wind arrives.";
    pipeline.push(`${normal} ${second}`);
    pipeline.finish();
    await settle();
    expect(titles.some((title) => title.includes("underruns 1") && title.includes("gap 0.9 s"))).toBe(true);
    expect(titles.some((title) => title.includes(normal) || title.includes("Absolutely"))).toBe(false);
  });

  it("records a late follow-up buffer as an underrun", () => {
    const timings: SpeechTimings = {
      submitMs: 0,
      firstContentMs: 20,
      firstSegmentMs: 40,
      synthesisMs: 900,
      audioMs: 700,
      playbackStartMs: 200,
      gapMs: 900,
      underruns: 1,
      loadMs: 0,
      firstSynthSubmitMs: 40,
      maxPending: 1,
      generation: 4,
      segments: 2,
      synthesized: 2,
      scheduled: 2,
      completed: 2,
      maxScheduled: 1,
    };
    const title = speechTimingTitle(timings);
    expect(title).toContain("underruns 1");
    expect(title).toContain("gap 0.9 s");
    expect(title).not.toContain(longer);
    expect(title).not.toContain("Absolutely");
  });
});
