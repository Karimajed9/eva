import type { TtsResult } from "../../../shared/tts";
import { SpeechSegmenter } from "../../../shared/speech-segmenter";

/** Segments waiting to be synthesized. Beyond this, automatic speech stops instead of dropping words. */
export const SPEECH_QUEUE_LIMIT = 4;

export interface SpeechTimings {
  submitMs: number;
  firstContentMs: number | null;
  firstSegmentMs: number | null;
  synthesisMs: number;
  audioMs: number;
  playbackStartMs: number | null;
  gapMs: number;
  loadMs: number | null;
}

export interface SpeechPipelineDeps {
  now(): number;
  origin: number;
  synthesize(text: string): Promise<TtsResult>;
  play(audio: Uint8Array, onStart: () => void): Promise<void>;
  stopPlayback(): void;
  cancelSynthesis(): void;
  live(): boolean;
  onPhase(phase: "preparing" | "speaking" | "idle" | "error", notice: string): void;
  onTimings(title: string): void;
}

export class SpeechPipeline {
  private readonly segmenter = new SpeechSegmenter();
  private readonly pending: string[] = [];
  private readonly timings: SpeechTimings;
  private stopped = false;
  private paused = false;
  private pauseNotice: string | null = null;
  private finishedInput = false;
  private pumping = false;
  private sawContent = false;
  private lastPlayEnded: number | null = null;

  constructor(private readonly deps: SpeechPipelineDeps) {
    this.timings = {
      submitMs: deps.origin,
      firstContentMs: null,
      firstSegmentMs: null,
      synthesisMs: 0,
      audioMs: 0,
      playbackStartMs: null,
      gapMs: 0,
      loadMs: null,
    };
  }

  push(delta: string): void {
    if (this.stopped || this.paused || delta.length === 0) {
      return;
    }
    if (!this.sawContent) {
      this.sawContent = true;
      this.timings.firstContentMs = Math.round(this.deps.now() - this.deps.origin);
    }
    this.segmenter.append(delta);
    this.drain(false);
    this.pump();
  }

  finish(): void {
    if (this.stopped) {
      return;
    }
    this.finishedInput = true;
    if (!this.paused) {
      this.drain(true);
    }
    this.pump();
  }

  stop(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.pending.length = 0;
    this.deps.stopPlayback();
    this.deps.cancelSynthesis();
  }

  private drain(flush: boolean): void {
    if (this.paused || this.stopped) {
      return;
    }
    if (this.segmenter.overLimit()) {
      this.pauseIntake("Speech paused. This reply is too long to keep speaking.");
      return;
    }
    while (this.pending.length < SPEECH_QUEUE_LIMIT && this.segmenter.ready(flush)) {
      const next = this.segmenter.pull(flush);
      if (!next) {
        break;
      }
      if (this.timings.firstSegmentMs === null) {
        this.timings.firstSegmentMs = Math.round(this.deps.now() - this.deps.origin);
      }
      this.pending.push(next);
    }
    if (this.segmenter.ready(flush)) {
      this.pauseIntake("Speech paused. Playback could not keep up with the reply.");
    }
  }

  private pauseIntake(notice: string): void {
    if (this.paused || this.stopped) {
      return;
    }
    this.paused = true;
    this.finishedInput = true;
    this.pauseNotice = notice;
    this.deps.onPhase(this.pending.length > 0 ? "preparing" : "idle", notice);
    this.publish();
  }

  private pump(): void {
    if (this.pumping) {
      return;
    }
    this.pumping = true;
    void this.run().finally(() => {
      this.pumping = false;
      if (!this.stopped && this.pending.length > 0) {
        this.pump();
      }
    });
  }

  private async run(): Promise<void> {
    let ahead: Promise<TtsResult> | null = null;
    while (!this.stopped && this.deps.live()) {
      if (!ahead) {
        const text = this.pending.shift();
        if (!text) {
          if (this.finishedInput) {
            this.deps.onPhase("idle", this.pauseNotice ?? spokenNotice(this.timings));
            this.publish();
          }
          return;
        }
        this.deps.onPhase("preparing", this.pauseNotice ?? "Preparing speech on this machine.");
        ahead = this.deps.synthesize(text);
      }
      const result = await ahead;
      ahead = null;
      if (this.stopped || !this.deps.live()) {
        return;
      }
      if (!result.ok) {
        if (result.code === "cancelled") {
          return;
        }
        this.stopped = true;
        this.deps.onPhase("error", result.detail);
        return;
      }
      this.timings.synthesisMs += result.elapsedMs;
      this.timings.audioMs += result.audioMs;
      this.timings.loadMs = result.loadMs ?? this.timings.loadMs;
      const next = this.pending.shift();
      if (next) {
        ahead = this.deps.synthesize(next);
      }
      this.drain(this.finishedInput);
      const started = this.deps.now();
      if (this.lastPlayEnded !== null) {
        this.timings.gapMs += Math.max(0, Math.round(started - this.lastPlayEnded));
      }
      this.deps.onPhase("speaking", this.pauseNotice ?? "Speaking.");
      try {
        await this.deps.play(result.audio, () => {
          if (this.timings.playbackStartMs === null) {
            this.timings.playbackStartMs = Math.round(this.deps.now() - this.deps.origin);
            this.publish();
          }
        });
      } catch (error) {
        if (this.stopped || !this.deps.live()) {
          return;
        }
        this.stopped = true;
        this.deps.onPhase("error", error instanceof Error && error.message.length > 0 ? error.message : "Local speech failed.");
        return;
      }
      this.lastPlayEnded = this.deps.now();
      if (this.stopped || !this.deps.live()) {
        return;
      }
      this.drain(this.finishedInput);
    }
  }

  private publish(): void {
    this.deps.onTimings(speechTimingTitle(this.timings));
  }
}

export function speechTimingTitle(timings: SpeechTimings): string {
  const load = timings.loadMs === null || timings.loadMs === 0
    ? "model already loaded"
    : `model load ${(timings.loadMs / 1000).toFixed(1)} s`;
  const parts = [load];
  if (timings.firstContentMs !== null && timings.firstSegmentMs !== null) {
    parts.push(`first phrase ${((timings.firstSegmentMs - timings.firstContentMs) / 1000).toFixed(1)} s`);
  }
  if (timings.playbackStartMs !== null) {
    parts.push(`playback ${(timings.playbackStartMs / 1000).toFixed(1)} s`);
  }
  if (timings.synthesisMs > 0) {
    parts.push(`synthesis ${(timings.synthesisMs / 1000).toFixed(1)} s`);
  }
  if (timings.audioMs > 0) {
    parts.push(`audio ${(timings.audioMs / 1000).toFixed(1)} s`);
  }
  if (timings.gapMs > 0) {
    parts.push(`gap ${(timings.gapMs / 1000).toFixed(1)} s`);
  }
  return parts.join(" · ");
}

function spokenNotice(timings: SpeechTimings): string {
  return `Spoke in ${(timings.synthesisMs / 1000).toFixed(1)} s · audio ${(timings.audioMs / 1000).toFixed(1)} s.`;
}
