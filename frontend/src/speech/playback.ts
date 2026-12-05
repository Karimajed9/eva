import { trimEdgeSilence } from "../../../shared/speech-silence";
import { playbackAllowed, playbackSink, whenAudioRouteReady } from "./audio-route";

const GAIN_RAMP_SECONDS = 0.03;

export type SinkResult = "applied" | "unsupported" | "failed";

export interface SpeechPlayer {
  /** Decode and schedule. Resolves when the buffer is on the timeline, not when it ends. */
  play(
    wav: Uint8Array,
    volume: number,
    onLevel: (level: number) => void,
    onStart: (underrunMs?: number) => void,
    onEnded?: () => void,
  ): Promise<void>;
  /** Resolves when every scheduled buffer has ended. */
  whenDrained(): Promise<void>;
  setVolume(volume: number): void;
  setSink(sinkId: string): Promise<SinkResult>;
  stop(): void;
  close(): void;
}

const VOLUME_RANGE_DB = 30;

/** Slider position to amplitude. Equal slider steps are equal loudness steps across 30 dB. 0 is silent and 1 is unity gain. */
export function playbackGain(volume: number): number {
  if (!Number.isFinite(volume) || volume <= 0) {
    return 0;
  }
  const position = Math.min(1, volume);
  if (position >= 1) {
    return 1;
  }
  return 10 ** ((-VOLUME_RANGE_DB * (1 - position)) / 20);
}

type SinkContext = AudioContext & { setSinkId?: (sinkId: string) => Promise<void> };

/** Routes the existing context. An empty sink id is the OS default. Unsupported builds can still play that default. */
export async function applyContextSink(context: AudioContext, sinkId: string): Promise<SinkResult> {
  const target = context as SinkContext;
  if (typeof target.setSinkId !== "function") {
    return sinkId === "" ? "applied" : "unsupported";
  }
  try {
    await target.setSinkId(sinkId);
    return "applied";
  } catch {
    return "failed";
  }
}

function rampGain(param: AudioParam, context: BaseAudioContext, volume: number): void {
  const now = context.currentTime;
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(playbackGain(volume), now + GAIN_RAMP_SECONDS);
}

export function createSpeechPlayer(): SpeechPlayer {
  let context: AudioContext | null = null;
  let gain: GainNode | null = null;
  let analyser: AnalyserNode | null = null;
  let level = 1;
  let frame = 0;
  let stopped = false;
  let timeline = 0;
  let metering = false;
  let appliedSink: string | null = null;
  const sources = new Set<AudioBufferSourceNode>();
  const drainWaiters: Array<() => void> = [];
  let sinkChain: Promise<void> = Promise.resolve();

  function notifyDrain(): void {
    if (sources.size > 0) {
      return;
    }
    const waiters = drainWaiters.splice(0);
    for (const waiter of waiters) {
      waiter();
    }
  }

  function stopSources(): void {
    cancelAnimationFrame(frame);
    frame = 0;
    metering = false;
    timeline = 0;
    const active = [...sources];
    sources.clear();
    for (const node of active) {
      try {
        node.stop();
      } catch {
        // The buffer already finished.
      }
      node.disconnect();
    }
    gain?.disconnect();
    analyser?.disconnect();
    gain = null;
    analyser = null;
    notifyDrain();
  }

  function enqueueSink(sinkId: string): Promise<SinkResult> {
    let result: SinkResult = "applied";
    const job = sinkChain.then(async () => {
      if (!context) {
        result = sinkId === "" ? "applied" : "unsupported";
        const browser = window as Window & { AudioContext?: { prototype?: { setSinkId?: unknown } } };
        if (sinkId !== "" && typeof browser.AudioContext?.prototype?.setSinkId === "function") {
          result = "applied";
        }
        return;
      }
      result = await applyContextSink(context, sinkId);
    });
    sinkChain = job.then(() => undefined, () => undefined);
    return job.then(() => result);
  }

  function ensureGraph(active: AudioContext): void {
    if (gain && analyser) {
      return;
    }
    const gainNode = active.createGain();
    gainNode.gain.value = playbackGain(level);
    const meter = active.createAnalyser();
    meter.fftSize = 256;
    gainNode.connect(meter);
    meter.connect(active.destination);
    gain = gainNode;
    analyser = meter;
  }

  return {
    setVolume(volume) {
      level = volume;
      if (context && gain) {
        rampGain(gain.gain, context, volume);
      }
    },
    async setSink(sinkId) {
      stopped = true;
      appliedSink = null;
      stopSources();
      return enqueueSink(sinkId);
    },
    whenDrained() {
      if (sources.size === 0) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        drainWaiters.push(resolve);
      });
    },
    async play(wav, volume, onLevel, onStart, onEnded) {
      level = volume;
      stopped = false;
      const settled = await whenAudioRouteReady();
      if (stopped) {
        onLevel(0);
        return;
      }
      if (!settled) {
        throw new Error("Audio devices could not be listed.");
      }
      if (!playbackAllowed()) {
        throw new Error("The selected speaker is disconnected. Choose a device or system default before EVA speaks.");
      }
      await sinkChain;
      if (stopped) {
        onLevel(0);
        return;
      }
      const browser = window as Window & { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
      const AudioCtor = browser.AudioContext ?? browser.webkitAudioContext;
      if (!AudioCtor) {
        throw new Error("Audio playback is unavailable.");
      }
      context ??= new AudioCtor();
      const active = context;
      if (active.state === "suspended") {
        await active.resume();
      }
      const sink = playbackSink();
      if (appliedSink !== sink) {
        const routed = await applyContextSink(active, sink);
        if (stopped) {
          onLevel(0);
          return;
        }
        if (routed === "failed") {
          throw new Error("EVA could not use the selected speaker.");
        }
        if (routed === "unsupported") {
          throw new Error("This EVA build cannot route audio to a chosen speaker. Sound stays on the system default.");
        }
        appliedSink = sink;
      }
      const trimmed = trimEdgeSilence(wav);
      const copy = new ArrayBuffer(trimmed.byteLength);
      new Uint8Array(copy).set(trimmed);
      const buffer = await active.decodeAudioData(copy);
      if (stopped) {
        onLevel(0);
        return;
      }
      ensureGraph(active);
      const node = active.createBufferSource();
      node.buffer = buffer;
      node.connect(gain!);
      const now = active.currentTime;
      const lead = 0.03;
      let startAt = now + lead;
      let underrunMs = 0;
      if (timeline > now + 0.005) {
        startAt = timeline;
      } else if (timeline > 0 && now - timeline < 1) {
        underrunMs = Math.round((startAt - timeline) * 1000);
      }
      const duration = typeof buffer.duration === "number" && Number.isFinite(buffer.duration) ? buffer.duration : 0;
      node.start(startAt);
      timeline = startAt + duration;
      sources.add(node);
      let ended = false;
      node.onended = () => {
        if (ended) {
          return;
        }
        ended = true;
        node.disconnect();
        sources.delete(node);
        if (sources.size === 0) {
          cancelAnimationFrame(frame);
          onLevel(0);
          notifyDrain();
        }
        onEnded?.();
      };
      if (!metering) {
        metering = true;
        const meter = analyser!;
        const samples = new Uint8Array(meter.fftSize);
        const pump = () => {
          if (stopped || sources.size === 0) {
            metering = false;
            frame = 0;
            return;
          }
          meter.getByteTimeDomainData(samples);
          let sum = 0;
          for (const value of samples) {
            const centered = (value - 128) / 128;
            sum += centered * centered;
          }
          onLevel(Math.min(1, Math.sqrt(sum / samples.length) * 4));
          frame = requestAnimationFrame(pump);
        };
        frame = requestAnimationFrame(pump);
      }
      onStart(underrunMs);
    },
    stop() {
      stopped = true;
      appliedSink = null;
      stopSources();
    },
    close() {
      stopped = true;
      appliedSink = null;
      stopSources();
      const current = context;
      context = null;
      if (current && current.state !== "closed") {
        void current.close();
      }
    },
  };
}
