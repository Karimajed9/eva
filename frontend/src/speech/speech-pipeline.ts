import type { TtsResult } from "../../../shared/tts";
import { OPENING_HOLD_MS, SpeechSegmenter, type SpeechSegment } from "../../../shared/speech-segmenter";

/**
 * At most two spoken segments wait as text, one synthesis is in flight,
 * and at most two audio buffers are scheduled ahead of the one the clock is playing.
 */
export const SPEECH_LOOKAHEAD = 2;

export type SegmentStage = "pending" | "synthesizing" | "ready" | "scheduled" | "completed" | "cancelled" | "failed";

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
  generation: number;
  segments: number;
  synthesized: number;
  scheduled: number;
  completed: number;
  maxScheduled: number;
}

/** Metadata only. The spoken text is not included. */
export interface SegmentTrace {
  generation: number;
  id: number;
  start: number;
  end: number;
  chars: number;
  stage: SegmentStage;
}

export interface SpeechPipelineDeps {
  now(): number;
  origin: number;
  generation: number;
  synthesize(segment: SpeechSegment): Promise<TtsResult>;
  play(audio: Uint8Array, onStart: (underrunMs?: number) => void, onEnded?: () => void): Promise<void>;
  drained?: () => Promise<void>;
  stopPlayback(): void;
  cancelSynthesis(): void;
  live(): boolean;
  onPhase(phase: "preparing" | "speaking" | "idle" | "error", notice: string): void;
  onTimings(title: string): void;
  /** Optional test clock. Production uses a timer of OPENING_HOLD_MS. */
  schedule?(delayMs: number, run: () => void): () => void;
}

interface Tracked extends SpeechSegment {
  stage: SegmentStage;
  chars: number;
}

export class SpeechPipeline {
  private readonly segmenter = new SpeechSegmenter();
  private readonly pending: Tracked[] = [];
  private readonly tracked: Tracked[] = [];
  private readonly claimed = new Set<number>();
  private readonly slotWaiters: Array<() => void> = [];
  private readonly timings: SpeechTimings;
  private stopped = false;
  private finishedInput = false;
  private pumping = false;
  private sawContent = false;
  private activeScheduled = 0;
  private openingCancel: (() => void) | null = null;
  private peakWorking = 0;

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
      generation: deps.generation,
      segments: 0,
      synthesized: 0,
      scheduled: 0,
      completed: 0,
      maxScheduled: 0,
    };
  }

  trace(): SegmentTrace[] {
    return this.tracked.map((segment) => ({
      generation: this.deps.generation,
      id: segment.id,
      start: segment.start,
      end: segment.end,
      chars: segment.chars,
      stage: segment.stage,
    }));
  }

  /** Speak a finished message, including Listen and completed-reply playback. */
  speakAll(source: string): void {
    if (this.stopped || source.length === 0) {
      return;
    }
    this.noteContent();
    this.segmenter.observe(source);
    this.finish();
  }

  /** Speak from the assistant message already stored by the conversation. */
  sync(source: string): void {
    if (this.stopped || source.length === 0) {
      return;
    }
    this.noteContent();
    this.segmenter.observe(source);
    this.drain(false);
    this.pump();
  }

  push(delta: string): void {
    if (this.stopped || delta.length === 0) {
      return;
    }
    this.noteContent();
    this.segmenter.append(delta);
    this.drain(false);
    this.pump();
  }

  /** Characters retained by the speech queue beyond the conversation text. */
  peakBuffered(): number {
    return this.peakWorking;
  }

  finish(): void {
    if (this.stopped) {
      return;
    }
    this.clearOpeningHold();
    this.finishedInput = true;
    this.drain(true);
    this.pump();
  }

  stop(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.clearOpeningHold();
    for (const segment of this.tracked) {
      if (segment.stage === "scheduled") {
        this.activeScheduled = Math.max(0, this.activeScheduled - 1);
      }
      if (segment.stage !== "completed" && segment.stage !== "failed") {
        segment.stage = "cancelled";
      }
    }
    this.pending.length = 0;
    this.wakeSlots();
    this.segmenter.reset();
    this.deps.stopPlayback();
    this.deps.cancelSynthesis();
  }

  private drain(flush: boolean): void {
    if (this.stopped) {
      return;
    }
    const release = flush;
    while (this.pending.length < SPEECH_LOOKAHEAD && this.segmenter.ready(release)) {
      const next = this.segmenter.claim(release);
      if (!next || this.claimed.has(next.id)) {
        break;
      }
      this.claimed.add(next.id);
      const tracked: Tracked = { ...next, chars: next.text.length, stage: "pending" };
      this.tracked.push(tracked);
      this.pending.push(tracked);
      this.timings.segments += 1;
      this.timings.maxPending = Math.max(this.timings.maxPending, this.pending.length);
      if (this.timings.firstSegmentMs === null) {
        this.timings.firstSegmentMs = Math.round(this.deps.now() - this.deps.origin);
      }
    }
    this.noteWorking();
    if (this.segmenter.holdingOpening()) {
      this.armOpeningHold();
    } else {
      this.clearOpeningHold();
    }
  }

  private armOpeningHold(): void {
    if (this.openingCancel || this.stopped || this.finishedInput) {
      return;
    }
    const schedule = this.deps.schedule ?? defaultSchedule;
    this.openingCancel = schedule(OPENING_HOLD_MS, () => {
      this.openingCancel = null;
      if (this.stopped || this.finishedInput) {
        return;
      }
      this.segmenter.releaseOpening();
      this.drain(false);
      this.pump();
    });
  }

  private clearOpeningHold(): void {
    this.openingCancel?.();
    this.openingCancel = null;
  }

  private pump(): void {
    if (this.pumping) {
      return;
    }
    this.pumping = true;
    void this.run().finally(() => {
      this.pumping = false;
      if (!this.stopped && this.deps.live() && this.pending.length > 0) {
        this.pump();
      }
    });
  }

  private async run(): Promise<void> {
    let ahead: { segment: Tracked; result: Promise<TtsResult> } | null = null;
    while (!this.stopped && this.deps.live()) {
      if (!ahead) {
        const segment = this.pending.shift();
        if (!segment) {
          if (this.finishedInput) {
            if (this.deps.drained) {
              await this.deps.drained();
            }
            if (this.stopped || !this.deps.live()) {
              return;
            }
            this.deps.onPhase("idle", spokenNotice(this.timings));
            this.publish();
          } else if (this.timings.playbackStartMs !== null) {
            this.deps.onPhase("preparing", "Preparing speech on this machine.");
          }
          return;
        }
        if (segment.stage !== "pending") {
          continue;
        }
        segment.stage = "synthesizing";
        this.timings.synthesized += 1;
        this.deps.onPhase("preparing", "Preparing speech on this machine.");
        if (this.timings.firstSynthSubmitMs === null) {
          this.timings.firstSynthSubmitMs = Math.round(this.deps.now() - this.deps.origin);
        }
        ahead = { segment, result: this.deps.synthesize(segment) };
      }
      const current = ahead;
      ahead = null;
      const result = await current.result;
      if (this.stopped || !this.deps.live() || current.segment.stage !== "synthesizing") {
        this.finishSegment(current.segment, "cancelled");
        return;
      }
      current.segment.text = "";
      this.noteWorking();
      if (!result.ok) {
        this.finishSegment(current.segment, result.code === "cancelled" ? "cancelled" : "failed");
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
      current.segment.stage = "ready";
      const next = this.pending.shift();
      if (next && next.stage === "pending") {
        next.stage = "synthesizing";
        this.timings.synthesized += 1;
        ahead = { segment: next, result: this.deps.synthesize(next) };
      }
      this.drain(this.finishedInput);
      if (!(await this.acquireSlot())) {
        this.finishSegment(current.segment, "cancelled");
        return;
      }
      if (this.stopped || !this.deps.live() || current.segment.stage !== "ready") {
        return;
      }
      this.deps.onPhase("speaking", "Speaking.");
      try {
        await this.schedule(current.segment, result.audio);
      } catch (error) {
        if (this.stopped || !this.deps.live()) {
          return;
        }
        this.finishSegment(current.segment, "failed");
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

  private async acquireSlot(): Promise<boolean> {
    while (this.activeScheduled >= SPEECH_LOOKAHEAD) {
      if (this.stopped || !this.deps.live()) {
        return false;
      }
      await new Promise<void>((resolve) => {
        this.slotWaiters.push(resolve);
      });
    }
    return !this.stopped && this.deps.live();
  }

  private async schedule(segment: Tracked, audio: Uint8Array): Promise<void> {
    segment.stage = "scheduled";
    this.activeScheduled += 1;
    this.timings.scheduled += 1;
    this.timings.maxScheduled = Math.max(this.timings.maxScheduled, this.activeScheduled);
    this.publish();
    let ended = false;
    const finish = () => {
      if (ended) {
        return;
      }
      ended = true;
      this.noteEnded(segment);
    };
    try {
      await this.deps.play(audio, (underrunMs = 0) => {
        if (underrunMs > 15) {
          this.timings.gapMs += underrunMs;
          this.timings.underruns += 1;
        }
        if (this.timings.playbackStartMs === null) {
          this.timings.playbackStartMs = Math.round(this.deps.now() - this.deps.origin);
          this.publish();
        }
      }, finish);
    } catch (error) {
      if (!ended) {
        ended = true;
        if (segment.stage === "scheduled") {
          this.activeScheduled = Math.max(0, this.activeScheduled - 1);
          segment.stage = "failed";
          this.wakeSlots();
        }
      }
      throw error;
    }
  }

  private noteEnded(segment: Tracked): void {
    if (segment.stage !== "scheduled") {
      return;
    }
    segment.stage = "completed";
    this.timings.completed += 1;
    this.activeScheduled = Math.max(0, this.activeScheduled - 1);
    this.publish();
    this.wakeSlots();
  }

  private finishSegment(segment: Tracked, stage: "cancelled" | "failed"): void {
    if (segment.stage === "completed" || segment.stage === "cancelled" || segment.stage === "failed") {
      return;
    }
    if (segment.stage === "scheduled") {
      this.activeScheduled = Math.max(0, this.activeScheduled - 1);
      this.wakeSlots();
    }
    segment.stage = stage;
  }

  private wakeSlots(): void {
    const waiters = this.slotWaiters.splice(0);
    for (const waiter of waiters) {
      waiter();
    }
  }

  private noteContent(): void {
    if (this.sawContent) {
      return;
    }
    this.sawContent = true;
    this.timings.firstContentMs = Math.round(this.deps.now() - this.deps.origin);
  }

  private noteWorking(): void {
    let chars = this.segmenter.working();
    for (const segment of this.tracked) {
      chars += segment.text.length;
    }
    this.peakWorking = Math.max(this.peakWorking, chars);
  }

  private publish(): void {
    this.deps.onTimings(speechTimingTitle(this.timings));
  }
}

export function speechTimingTitle(timings: SpeechTimings): string {
  const load = timings.loadMs === null || timings.loadMs === 0
    ? "model already loaded"
    : `model load ${(timings.loadMs / 1000).toFixed(1)} s`;
  const parts = [load, `gen ${timings.generation}`];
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
  parts.push(`segments ${timings.segments}`);
  parts.push(`synth ${timings.synthesized}`);
  parts.push(`scheduled ${timings.scheduled}`);
  parts.push(`done ${timings.completed}`);
  return parts.join(" · ");
}

function spokenNotice(timings: SpeechTimings): string {
  return `Spoke in ${(timings.synthesisMs / 1000).toFixed(1)} s · audio ${(timings.audioMs / 1000).toFixed(1)} s.`;
}

function defaultSchedule(delayMs: number, run: () => void): () => void {
  const handle = setTimeout(run, delayMs);
  return () => clearTimeout(handle);
}
