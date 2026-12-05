import { describe, expect, it } from "vitest";
import type { TtsResult } from "../../../shared/tts";
import { SpeechPipeline, type SpeechPipelineDeps } from "./speech-pipeline";
import type { SpeechSegment } from "../../../shared/speech-segmenter";

function ok(): TtsResult {
  return { ok: true, audio: new Uint8Array([1, 2, 3, 4]), elapsedMs: 5, loadMs: 0, audioMs: 400, sampleRate: 24000 };
}

function sentences(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `Item ${index + 1} is ready for local speech playback today.`);
}

function rig(options: { playEnds?: boolean; generation?: number } = {}) {
  const synthesized: SpeechSegment[] = [];
  const played: number[] = [];
  const enders: Array<() => void> = [];
  let open = 0;
  let peak = 0;
  const deps: SpeechPipelineDeps = {
    now: () => 1_000,
    origin: 0,
    generation: options.generation ?? 7,
    live: () => true,
    async synthesize(segment) {
      synthesized.push(segment);
      return ok();
    },
    async play(_audio, onStart, onEnded) {
      open += 1;
      peak = Math.max(peak, open);
      played.push(synthesized.length);
      onStart();
      if (options.playEnds === false) {
        enders.push(() => {
          open -= 1;
          onEnded?.();
        });
        return;
      }
      open -= 1;
      onEnded?.();
    },
    stopPlayback() {
      while (enders.length > 0) {
        enders.shift()?.();
      }
    },
    cancelSynthesis() {},
    onPhase() {},
    onTimings() {},
  };
  return {
    pipeline: new SpeechPipeline(deps),
    synthesized,
    played,
    enders,
    peak: () => peak,
  };
}

async function settle(turns = 30): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

async function until(done: () => boolean, limit = 2_000): Promise<void> {
  for (let index = 0; index < limit && !done(); index += 1) {
    await Promise.resolve();
  }
}

describe("exactly once speech segments", () => {
  for (const count of [10, 50, 100]) {
    it(`speaks ${count} sentences once when tokens arrive together`, async () => {
      const source = sentences(count);
      const run = rig();
      run.pipeline.push(`${source.join(" ")} `);
      run.pipeline.finish();
      await until(() => {
        const trace = run.pipeline.trace();
        return trace.length > 0 && trace.every((item) => item.stage === "completed");
      }, 8_000);
      const ids = run.synthesized.map((segment) => segment.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(ids.map((_, index) => index + 1));
      if (count < 100) {
        expect(run.synthesized.map((segment) => segment.text)).toEqual(source);
      } else {
        expect(run.synthesized.length).toBeLessThan(source.length);
        expect(run.synthesized.join(" ").length).toBeLessThanOrEqual(4_000);
      }
      expect(run.played).toHaveLength(run.synthesized.length);
      const trace = run.pipeline.trace();
      expect(trace.every((item) => item.stage === "completed")).toBe(true);
      expect(trace.some((item) => "text" in item)).toBe(false);
      expect(new Set(trace.map((item) => item.id)).size).toBe(ids.length);
    });
  }

  it("keeps the same order when tokens arrive one word at a time", async () => {
    const source = sentences(12);
    const run = rig();
    for (const word of source.join(" ").split(" ")) {
      run.pipeline.push(`${word} `);
      await Promise.resolve();
    }
    run.pipeline.finish();
    await until(() => run.synthesized.length === source.length);
    expect(run.synthesized.map((segment) => segment.text)).toEqual(source);
    expect(run.played.length).toBe(source.length);
  });

  it("accepts more text while a synthesis is still running", async () => {
    const source = sentences(6);
    let release: (result: TtsResult) => void = () => {};
    const synthesized: string[] = [];
    const deps: SpeechPipelineDeps = {
      now: () => 1_000,
      origin: 0,
      generation: 3,
      live: () => true,
      synthesize: (segment) => {
        synthesized.push(segment.text);
        if (synthesized.length === 1) {
          return new Promise((resolve) => {
            release = resolve;
          });
        }
        return Promise.resolve(ok());
      },
      async play(_audio, onStart, onEnded) {
        onStart();
        onEnded?.();
      },
      stopPlayback() {},
      cancelSynthesis() {},
      onPhase() {},
      onTimings() {},
    };
    const pipeline = new SpeechPipeline(deps);
    pipeline.push(`${source[0]} `);
    await Promise.resolve();
    pipeline.push(source.slice(1).join(" "));
    release(ok());
    pipeline.finish();
    await settle(40);
    expect(synthesized).toEqual(source);
  });

  it("does not schedule more than two buffers before one ends", async () => {
    const source = sentences(8);
    const run = rig({ playEnds: false });
    run.pipeline.push(source.join(" "));
    run.pipeline.finish();
    await settle(30);
    expect(run.enders.length).toBeLessThanOrEqual(2);
    expect(run.peak()).toBeLessThanOrEqual(2);
    for (let guard = 0; guard < 40 && !run.pipeline.trace().every((item) => item.stage === "completed"); guard += 1) {
      expect(run.enders.length).toBeLessThanOrEqual(2);
      const end = run.enders.shift();
      if (!end) {
        await settle(8);
        continue;
      }
      end();
      await settle(16);
    }
    expect(run.synthesized.map((segment) => segment.text)).toEqual(source);
    expect(run.pipeline.trace().every((item) => item.stage === "completed")).toBe(true);
  });

  it("finishes the tail when synthesis and generation complete together", async () => {
    const source = sentences(3);
    let release: (result: TtsResult) => void = () => {};
    const synthesized: string[] = [];
    const pipeline = new SpeechPipeline({
      now: () => 1_000,
      origin: 0,
      generation: 4,
      live: () => true,
      synthesize: (segment) => {
        synthesized.push(segment.text);
        if (synthesized.length === 1) {
          return new Promise((resolve) => {
            release = resolve;
          });
        }
        return Promise.resolve(ok());
      },
      async play(_audio, onStart, onEnded) {
        onStart();
        onEnded?.();
      },
      stopPlayback() {},
      cancelSynthesis() {},
      onPhase() {},
      onTimings() {},
    });
    pipeline.push(source[0] ?? "");
    await Promise.resolve();
    pipeline.push(` ${source[1]} ${source[2]} and a trailing fragment`);
    pipeline.finish();
    release(ok());
    await settle(30);
    expect(synthesized.slice(0, 3)).toEqual(source);
    expect(synthesized.at(-1)).toContain("trailing fragment");
    expect(new Set(pipeline.trace().map((item) => item.id)).size).toBe(synthesized.length);
  });

  it("speaks a repeated sentence at two source positions once each", async () => {
    const line = "Yes that answer is complete.";
    const run = rig();
    run.pipeline.push(`${line} ${line}`);
    run.pipeline.finish();
    await settle(10);
    expect(run.synthesized.map((segment) => segment.text)).toEqual([line, line]);
    expect(run.synthesized.map((segment) => segment.id)).toEqual([1, 2]);
    expect(run.synthesized[1]?.start).toBeGreaterThan(run.synthesized[0]?.end ?? 0);
  });

  it("stops during synthesis and does not schedule that buffer", async () => {
    let release: (result: TtsResult) => void = () => {};
    const played: number[] = [];
    const pipeline = new SpeechPipeline({
      now: () => 1_000,
      origin: 0,
      generation: 9,
      live: () => true,
      synthesize: () => new Promise((resolve) => {
        release = resolve;
      }),
      async play(_audio, onStart) {
        played.push(1);
        onStart();
      },
      stopPlayback() {},
      cancelSynthesis() {},
      onPhase() {},
      onTimings() {},
    });
    pipeline.push("The weather today is bright and clear across the whole valley.");
    await Promise.resolve();
    pipeline.stop();
    release(ok());
    await settle(8);
    expect(played).toEqual([]);
    expect(pipeline.trace().every((item) => item.stage === "cancelled" || item.stage === "completed")).toBe(true);
  });

  it("cancels scheduled audio without speaking the rest", async () => {
    const source = sentences(5);
    const run = rig({ playEnds: false });
    run.pipeline.push(source.join(" "));
    await settle(12);
    expect(run.enders.length).toBeGreaterThan(0);
    run.pipeline.stop();
    await settle(8);
    expect(run.synthesized.length).toBeLessThan(source.length);
    expect(run.pipeline.trace().some((item) => item.stage === "cancelled")).toBe(true);
  });

  it("keeps two conversations on separate generation cursors", async () => {
    const first = rig({ generation: 1 });
    const second = rig({ generation: 2 });
    first.pipeline.push("The weather today is bright and clear across the whole valley.");
    await settle(4);
    first.pipeline.stop();
    second.pipeline.push("The river stays quiet until the evening wind arrives.");
    second.pipeline.finish();
    await settle(8);
    expect(second.synthesized.map((segment) => segment.id)).toEqual([1]);
    expect(second.pipeline.trace()[0]?.generation).toBe(2);
    expect(first.pipeline.trace()[0]?.generation).toBe(1);
  });

  it("does not repeat the sentence at the spoken limit", async () => {
    const sentence = "This sentence is long enough to be spoken on its own today.";
    const run = rig();
    let built = "";
    while (built.length <= 4_000) {
      built += `${sentence} `;
      run.pipeline.push(`${sentence} `);
    }
    run.pipeline.push(" This trailing sentence should not be spoken after the limit today.");
    run.pipeline.finish();
    await until(() => {
      const trace = run.pipeline.trace();
      return trace.length > 10 && trace.every((item) => item.stage === "completed");
    }, 8_000);
    const ids = run.synthesized.map((segment) => segment.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(run.synthesized.map((segment) => segment.text).join(" ")).not.toContain("trailing sentence");
    expect(run.played.length).toBe(ids.length);
  });
});
