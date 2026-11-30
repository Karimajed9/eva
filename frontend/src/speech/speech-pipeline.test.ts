import { describe, expect, it } from "vitest";
import type { TtsResult } from "../../../shared/tts";
import { SPEECH_QUEUE_LIMIT, SpeechPipeline, type SpeechPipelineDeps } from "./speech-pipeline";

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
    live: () => live,
    async synthesize(text) {
      synthesized.push(text);
      return ok();
    },
    async play(audio, onStart) {
      played.push(audio);
      onStart();
      await new Promise<void>((resolve) => {
        releasePlay = resolve;
      });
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
  return {
    pipeline: new SpeechPipeline(deps),
    synthesized,
    played,
    phases,
    stopLive: () => {
      live = false;
    },
    releasePlay: () => releasePlay(),
  };
}

describe("streaming speech pipeline", () => {
  it("plays the first sentence before the reply is finished", async () => {
    const played: Uint8Array[] = [];
    const rig = harness({
      async play(audio, onStart) {
        played.push(audio);
        onStart();
      },
    });
    rig.pipeline.push(`${first} ${second}`);
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.synthesized).toEqual([first]);
    expect(played).toHaveLength(1);
    rig.pipeline.finish();
    await Promise.resolve();
    await Promise.resolve();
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

  it("pauses instead of queueing an unbounded reply", async () => {
    const rig = harness({
      async play(audio, onStart) {
        rig.played.push(audio);
        onStart();
      },
    });
    const many = Array.from({ length: SPEECH_QUEUE_LIMIT + 3 }, (_, index) => (
      `Sentence number ${index} is long enough to stand alone in the queue today.`
    )).join(" ");
    rig.pipeline.push(many);
    await Promise.resolve();
    await Promise.resolve();
    expect(rig.synthesized.length).toBeLessThanOrEqual(SPEECH_QUEUE_LIMIT);
    expect(rig.phases.some((phase) => /could not keep up/i.test(phase))).toBe(true);
  });
});
