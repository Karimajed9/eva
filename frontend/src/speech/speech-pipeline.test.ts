import { describe, expect, it } from "vitest";
import type { TtsResult } from "../../../shared/tts";
import { SPEECH_LOOKAHEAD, SpeechPipeline, type SpeechPipelineDeps } from "./speech-pipeline";

const first = "The weather today is bright and clear across the whole valley.";
const second = "The river stays quiet until the evening wind arrives.";

function ok(elapsedMs = 15): TtsResult {
  return { ok: true, audio: new Uint8Array([1, 2]), elapsedMs, loadMs: 0, audioMs: 400, sampleRate: 24000 };
}

function harness(overrides: Partial<SpeechPipelineDeps> = {}) {
  const synthesized: string[] = [];
  const played: Uint8Array[] = [];
  const phases: string[] = [];
  let live = true;
  let releasePlay: () => void = () => {};
  const deps: SpeechPipelineDeps = {
    now: () => 1_000,
    origin: 0,
    generation: 1,
    live: () => live,
    async synthesize(segment) {
      synthesized.push(segment.text);
      return ok();
    },
    async play(audio, onStart, onEnded) {
      played.push(audio);
      onStart();
      await new Promise<void>((resolve) => {
        releasePlay = resolve;
      });
      onEnded?.();
    },
    stopPlayback() {
      releasePlay();
    },
    cancelSynthesis() {},
    onPhase(phase, notice) {
      phases.push(`${phase}:${notice}`);
    },
    onTimings() {},
    ...overrides,
  };
  const pipeline = new SpeechPipeline(deps);
  return {
    pipeline,
    synthesized,
    played,
    phases,
    stopLive: () => {
      live = false;
    },
    releasePlay: () => releasePlay(),
    peakBuffered: () => pipeline.peakBuffered(),
  };
}

describe("streaming speech pipeline", () => {
  it("does not synthesize punctuation between paragraphs", async () => {
    const head = "The valley is quiet today.";
    const tail = "The road past the ridge is clear.";
    const finishPlay = {
      async play(_audio: Uint8Array, onStart: (underrunMs?: number) => void, onEnded?: () => void) {
        onStart();
        onEnded?.();
      },
    };
    const rig = harness(finishPlay);
    rig.pipeline.push(`${head}\n`);
    await settle();
    rig.pipeline.push("\n.\n...\n");
    await settle();
    rig.pipeline.push(tail);
    rig.pipeline.finish();
    await settle();
    expect(rig.synthesized).toEqual([head, tail]);
    expect(rig.synthesized.every((part) => /[\p{L}\p{N}]/u.test(part))).toBe(true);

    const listen = harness(finishPlay);
    listen.pipeline.speakAll(`...\n\n${head}\n\n,\n${tail}\n.`);
    await settle();
    expect(listen.synthesized).toEqual([`${head} ${tail}`]);
    expect(listen.synthesized.every((part) => /[\p{L}\p{N}]/u.test(part))).toBe(true);

    const empty = harness();
    empty.pipeline.push(".\n...\n,");
    empty.pipeline.finish();
    await settle();
    expect(empty.synthesized).toEqual([]);
  });

  it("synthesizes the first sentence before a second sentence exists", async () => {
    const played: Uint8Array[] = [];
    const rig = harness({
      async play(audio, onStart, onEnded) {
        played.push(audio);
        onStart();
        onEnded?.();
      },
    });
    rig.pipeline.push(first);
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.synthesized).toEqual([first]);
    expect(played).toHaveLength(1);
    rig.pipeline.push(` ${second}`);
    rig.pipeline.finish();
    await settle();
    expect(rig.synthesized).toEqual([first, second]);
  });

  it("drops a late synthesis after speech is stopped", async () => {
    let release: (result: TtsResult) => void = () => {};
    const rig = harness({
      synthesize: () => new Promise((resolve) => {
        release = resolve;
      }),
      async play() {
        throw new Error("played after stop");
      },
    });
    rig.pipeline.push(`${first} ${second}`);
    await Promise.resolve();
    rig.pipeline.stop();
    release(ok());
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.played).toHaveLength(0);
  });

  it("stops automatic speech when synthesis fails and keeps the failure visible", async () => {
    const rig = harness({
      async synthesize() {
        return { ok: false, code: "engine-error", detail: "Kokoro stopped." };
      },
      async play() {
        throw new Error("should not play");
      },
    });
    rig.pipeline.push(`${first} ${second}`);
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.phases.at(-1)).toBe("error:Kokoro stopped.");
    expect(rig.played).toHaveLength(0);
  });

  it("reports a playback failure without synthesizing further segments", async () => {
    const rig = harness({
      async play() {
        throw new Error("The selected speaker is disconnected. Choose a device or system default before EVA speaks.");
      },
    });
    const third = "A later sentence should stay unspoken after the speaker is gone today.";
    rig.pipeline.push(`${first} ${second} ${third}`);
    rig.pipeline.finish();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.synthesized).not.toContain(third);
    expect(rig.phases.at(-1)).toMatch(/disconnected/i);
  });

  it("keeps speaking a reply that is longer than the audio buffer", async () => {
    let releasePlay: () => void = () => {};
    const rig = harness({
      async play(audio, onStart, onEnded) {
        rig.played.push(audio);
        onStart();
        await new Promise<void>((resolve) => {
          releasePlay = resolve;
        });
        onEnded?.();
      },
    });
    const sentences = Array.from({ length: 8 }, (_, index) => (
      `Sentence number ${index} is long enough to stand alone in the queue today.`
    ));
    rig.pipeline.push(sentences.join(" "));
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.synthesized.length).toBeGreaterThan(0);
    expect(rig.synthesized.length).toBeLessThanOrEqual(SPEECH_LOOKAHEAD);
    for (let index = 0; index < sentences.length; index += 1) {
      releasePlay();
      await settle();
    }
    rig.pipeline.finish();
    await settle();
    expect(rig.synthesized).toEqual(sentences);
    expect(rig.played).toHaveLength(sentences.length);
    expect(rig.phases.some((phase) => /could not keep up/i.test(phase))).toBe(false);
  });

  it("does not start a second synthesis while the first is still running", async () => {
    const waiters: Array<(result: TtsResult) => void> = [];
    const rig = harness({
      synthesize: (segment) => {
        rig.synthesized.push(segment.text);
        return new Promise((resolve) => {
          waiters.push(resolve);
        });
      },
      async play(audio, onStart, onEnded) {
        rig.played.push(audio);
        onStart();
        onEnded?.();
      },
    });
    const sentences = Array.from({ length: 6 }, (_, index) => (
      `Sentence number ${index} is long enough to stand alone in the queue today.`
    ));
    rig.pipeline.push(sentences.join(" "));
    await Promise.resolve();
    expect(rig.synthesized).toEqual([sentences[0]]);
    waiters[0]?.(ok());
    await settle();
    expect(rig.synthesized).toEqual([sentences[0], sentences[1]]);
    for (let index = 1; index < sentences.length; index += 1) {
      waiters[index]?.(ok());
      await settle();
    }
    rig.pipeline.finish();
    await settle();
    expect(rig.synthesized).toEqual(sentences);
  });

  it("clears pending text and audio when speech is stopped", async () => {
    const waiters: Array<(result: TtsResult) => void> = [];
    const rig = harness({
      synthesize: (segment) => {
        rig.synthesized.push(segment.text);
        return new Promise((resolve) => {
          waiters.push(resolve);
        });
      },
    });
    const sentences = Array.from({ length: 6 }, (_, index) => (
      `Sentence number ${index} is long enough to stand alone in the queue today.`
    ));
    rig.pipeline.push(sentences.join(" "));
    await Promise.resolve();
    expect(rig.synthesized).toHaveLength(1);
    rig.pipeline.stop();
    waiters[0]?.(ok());
    await settle();
    rig.pipeline.finish();
    rig.pipeline.push(first);
    await settle();
    expect(rig.played).toHaveLength(0);
    expect(rig.synthesized).toEqual([sentences[0]]);
  });

  it("speaks each sentence once when playback is scheduled immediately", async () => {
    const sentences = Array.from({ length: 40 }, (_, index) => `Sentence ${index + 1} stands alone in this long reply today.`);
    let active = 0;
    let maxActive = 0;
    const rig = harness({
      async synthesize(segment) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        rig.synthesized.push(segment.text);
        await Promise.resolve();
        active -= 1;
        if (rig.synthesized.length > sentences.length + 2) {
          throw new Error("synthesis ran away");
        }
        return ok();
      },
      async play(audio, onStart, onEnded) {
        rig.played.push(audio);
        onStart();
        onEnded?.();
      },
    });
    for (const sentence of sentences) {
      rig.pipeline.push(`${sentence} `);
      await Promise.resolve();
    }
    rig.pipeline.finish();
    await settle(200);
    expect(maxActive).toBe(1);
    expect(rig.synthesized).toEqual(sentences);
    expect(rig.played).toHaveLength(sentences.length);
  });

  it("speaks a long reply through to the last sentence", async () => {
    const rig = harness({
      async play(audio, onStart, onEnded) {
        rig.played.push(audio);
        onStart();
        onEnded?.();
      },
    });
    const sentence = "This sentence is long enough to be spoken on its own today.";
    const parts = Array.from({ length: 80 }, () => sentence);
    const trailing = "This trailing sentence should be spoken after the old limit today.";
    rig.pipeline.sync(`${parts.join(" ")} ${trailing}`);
    rig.pipeline.finish();
    await settle(800);
    expect(rig.synthesized.at(-1)).toBe(trailing);
    expect(rig.synthesized).toHaveLength(parts.length + 1);
    expect(rig.peakBuffered()).toBeLessThan(8_000);
    expect(rig.phases.some((phase) => /truncated/i.test(phase))).toBe(false);
  });

  it("cancels after the first clause and does not synthesize the remainder", async () => {
    const clause = "This opening clause is already long enough to speak on its own today without rushing,";
    const rest = " and the remainder should stay unspoken after cancellation.";
    let release: (result: TtsResult) => void = () => {};
    const rig = harness({
      synthesize: (segment) => new Promise((resolve) => {
        rig.synthesized.push(segment.text);
        release = resolve;
      }),
      async play() {
        throw new Error("played after stop");
      },
    });
    rig.pipeline.push(`${clause}${rest}`);
    await Promise.resolve();
    expect(rig.synthesized).toEqual([clause]);
    rig.pipeline.stop();
    release(ok());
    await settle(8);
    expect(rig.played).toHaveLength(0);
    expect(rig.synthesized).toEqual([clause]);
    expect(rig.pipeline.trace().some((item) => item.stage === "cancelled")).toBe(true);
  });

  it("keeps a short remainder and schedules it after the first clause", async () => {
    const clause = "This opening clause is already long enough to speak on its own today without rushing,";
    const remainder = "ok.";
    const later = "The river stays quiet until the evening wind arrives.";
    const played: Uint8Array[] = [];
    const rig = harness({
      async play(audio, onStart, onEnded) {
        played.push(audio);
        onStart();
        onEnded?.();
      },
    });
    rig.pipeline.sync(`${clause} ${remainder} ${later}`);
    rig.pipeline.finish();
    await settle(20);
    expect(rig.synthesized).toEqual([clause, remainder, later]);
    expect(played).toHaveLength(3);
    const starts = rig.pipeline.trace().map((item) => item.start);
    expect(starts[1]).toBeGreaterThan(starts[0] ?? 0);
    expect(starts[2]).toBeGreaterThan(starts[1] ?? 0);
    expect(rig.peakBuffered()).toBeLessThan(8_000);
  });
});

describe("long streaming replies", () => {
  for (const size of [4_000, 8_000, 20_000, 50_000]) {
    it(`speaks ${size} characters in order without growing the queue`, async () => {
      const sentence = "Sentence N is long enough to be spoken on its own today.";
      const parts: string[] = [];
      let total = 0;
      let index = 1;
      while (total < size) {
        const line = sentence.replace("N", String(index));
        parts.push(line);
        total += line.length + 1;
        index += 1;
      }
      const rig = harness({
        async play(audio, onStart, onEnded) {
          rig.played.push(audio);
          onStart();
          onEnded?.();
        },
      });
      rig.pipeline.sync(parts.join(" "));
      rig.pipeline.finish();
      await settle(Math.max(400, parts.length * 6));
      expect(rig.synthesized).toEqual(parts);
      expect(new Set(rig.synthesized).size).toBe(parts.length);
      expect(rig.played).toHaveLength(parts.length);
      expect(rig.peakBuffered()).toBeLessThan(8_000);
    }, 20_000);
  }
});

async function settle(turns = 40): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}
