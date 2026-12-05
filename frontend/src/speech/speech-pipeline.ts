import type { TtsResult } from "../../../shared/tts";
import { SpeechSegmenter } from "../../../shared/speech-segmenter";

/**
 * Text segments pulled ahead of playback.
 * One synthesis stays in flight, and at most one more segment waits as text.
 * The rest stays in the segmenter until playback makes room.
 */
export const SPEECH_LOOKAHEAD = 2;

export const SPEECH_TRUNCATED = "Automatic speech was truncated. This reply is too long to speak in full.";

export interface SpeechTimings {
  submitMs: number;
  firstContentMs: number | null;
  firstSegmentMs: number | null;
  synthesisMs: number;
  audioMs: number;
  playbackStartMs: number | null;
  gapMs: number;
  underruns: number;
  loadMs: number | null;
  firstSynthSubmitMs: number | null;
  maxPending: number;
}

export interface SpeechPipelineDeps {
  now(): number;
  origin: number;
  synthesize(text: string): Promise<TtsResult>;
  play(audio: Uint8Array, onStart: (underrunMs?: number) => void): Promise<void>;
  drained?: () => Promise<void>;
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
  private truncated = false;
  private pauseNotice: string | null = null;
  private finishedInput = false;
  private pumping = false;
  private sawContent = false;

  constructor(private readonly deps: SpeechPipelineDeps) {
    this.timings = {
      submitMs: deps.origin,
      firstContentMs: null,
      firstSegmentMs: null,
      synthesisMs: 0,
      audioMs: 0,
      playbackStartMs: null,
      gapMs: 0,
      underruns: 0,
      loadMs: null,
      firstSynthSubmitMs: null,
      maxPending: 0,
    };
  }

  push(delta: string): void {
    if (this.stopped || delta.length === 0) {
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
    this.drain(true);
    this.pump();
  }

  stop(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.pending.length = 0;
    this.segmenter.reset();
    this.deps.stopPlayback();
    this.deps.cancelSynthesis();
  }

  private drain(flush: boolean): void {
    if (this.stopped) {
      return;
    }
    const release = flush || this.segmenter.overLimit();
    while (this.pending.length < SPEECH_LOOKAHEAD && this.segmenter.ready(release)) {
      const next = this.segmenter.pull(release);
      if (!next) {
        break;
      }
      if (this.timings.firstSegmentMs === null) {
        this.timings.firstSegmentMs = Math.round(this.deps.now() - this.deps.origin);
      }
      this.pending.push(next);
      this.timings.maxPending = Math.max(this.timings.maxPending, this.pending.length);
    }
    if (!this.truncated && this.segmenter.overLimit()) {
      this.truncated = true;
      this.pauseNotice = SPEECH_TRUNCATED;
    }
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
            if (this.deps.drained) {
              await this.deps.drained();
            }
            if (this.stopped || !this.deps.live()) {
              return;
            }
            this.deps.onPhase("idle", this.pauseNotice ?? spokenNotice(this.timings));
            this.publish();
          } else if (this.timings.playbackStartMs !== null) {
            this.deps.onPhase("preparing", this.pauseNotice ?? "Preparing speech on this machine.");
          }
          return;
        }
        this.deps.onPhase("preparing", this.pauseNotice ?? "Preparing speech on this machine.");
        if (this.timings.firstSynthSubmitMs === null) {
          this.timings.firstSynthSubmitMs = Math.round(this.deps.now() - this.deps.origin);
        }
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
      this.deps.onPhase("speaking", this.pauseNotice ?? "Speaking.");
      try {
        await this.deps.play(result.audio, (underrunMs = 0) => {
          if (underrunMs > 15) {
            this.timings.gapMs += underrunMs;
            this.timings.underruns += 1;
          }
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
  if (timings.firstSynthSubmitMs !== null) {
    parts.push(`synth queued ${(timings.firstSynthSubmitMs / 1000).toFixed(1)} s`);
  }
  if (timings.playbackStartMs !== null) {
    parts.push(`playback ${(timings.playbackStartMs / 1000).toFixed(1)} s`);
  }
  if (timings.synthesisMs > 0) {
    parts.push(`synthesis ${(timings.synthesisMs / 1000).toFixed(1)} s`);
  }
  if (timings.audioMs > 0) {
    parts.push(`audio ${(timings.audioMs / 1000).toFixed(1)} s`);
    parts.push(`rtf ${(timings.synthesisMs / timings.audioMs).toFixed(2)}`);
  }
  if (timings.gapMs > 0) {
    parts.push(`gap ${(timings.gapMs / 1000).toFixed(1)} s`);
  }
  if (timings.underruns > 0) {
    parts.push(`underruns ${timings.underruns}`);
  }
  return parts.join(" · ");
}

function spokenNotice(timings: SpeechTimings): string {
  return `Spoke in ${(timings.synthesisMs / 1000).toFixed(1)} s · audio ${(timings.audioMs / 1000).toFixed(1)} s.`;
}
