import { useEffect, useRef, useState } from "react";
import type { BackendState } from "../../../shared/contract";
import { speakableSegments } from "../../../shared/spoken-text";
import type { TtsResult } from "../../../shared/tts";
import {
  defaultTtsPreferences,
  TTS_PREVIEW,
  ttsVoice,
  type PlaybackMode,
  type TtsPreferences,
  type TtsVoiceId,
} from "../../../shared/tts-preferences";
import type { PanelPhase } from "../hooks/useConversation";
import type { ConversationMessage } from "../../../shared/contract";
import { bindPlaybackActions } from "./audio-device-actions";
import { audioRouteReady, playbackAllowed, whenAudioRouteReady } from "./audio-route";
import { createSpeechPlayer, type SpeechPlayer } from "./playback";
import { SpeechPipeline } from "./speech-pipeline";

export type VoicePhase = "idle" | "preparing" | "speaking" | "error";

export interface VoiceView {
  phase: VoicePhase;
  notice: string;
  timingTitle: string;
  level: number;
  voice: TtsVoiceId;
  speed: number;
  volume: number;
  playback: PlaybackMode;
  activeIndex: number | null;
  setVoice: (voice: TtsVoiceId) => void;
  setSpeed: (speed: number) => void;
  setVolume: (volume: number) => void;
  setPlayback: (playback: PlaybackMode) => void;
  speak: (text: string, index: number | null) => void;
  preview: () => void;
  stop: () => void;
}

let playerFactory: () => SpeechPlayer = createSpeechPlayer;

export function setSpeechPlayer(factory: () => SpeechPlayer): void {
  playerFactory = factory;
}

export function useVoice(
  coreState: BackendState,
  conversation: { phase: PanelPhase; messages: ConversationMessage[] },
): VoiceView {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [notice, setNotice] = useState("");
  const [timingTitle, setTimingTitle] = useState("");
  const [level, setLevel] = useState(0);
  const [preferences, setPreferences] = useState<TtsPreferences>(defaultTtsPreferences);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const generation = useRef(0);
  const saveGeneration = useRef(0);
  const preferencesRef = useRef(preferences);
  const phaseRef = useRef(phase);
  const player = useRef<SpeechPlayer | null>(null);
  const stream = useRef<SpeechPipeline | null>(null);
  const fed = useRef("");
  const suppressed = useRef(false);
  phaseRef.current = phase;
  const wasGenerating = useRef(false);
  const speakRef = useRef<(text: string, index: number | null) => void>(() => {});
  preferencesRef.current = preferences;

  function audioPlayer(): SpeechPlayer {
    player.current ??= playerFactory();
    return player.current;
  }

  useEffect(() => {
    const api = window.eva;
    if (!api || coreState !== "up" || preferences.playback === "off" || !api.warmTts) {
      return;
    }
    let live = true;
    const marked = { current: false };
    void api.warmTts().catch(() => {});
    const timer = setInterval(() => {
      void api.getTtsStatus().then((status) => {
        if (!live || !("available" in status)) {
          return;
        }
        if (!status.available || status.loadMs != null) {
          clearInterval(timer);
          if (marked.current && phaseRef.current === "idle") {
            marked.current = false;
            setNotice("");
          }
          return;
        }
        if (phaseRef.current === "idle" && !marked.current) {
          marked.current = true;
          setNotice("Speech engine is loading.");
        }
      }).catch(() => {});
    }, 400);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [coreState, preferences.playback]);

  useEffect(() => {
    const api = window.eva;
    if (!api) {
      return;
    }
    let live = true;
    void api.getTtsPreferences().then((saved) => {
      if (live && saveGeneration.current === 0) {
        setPreferences(saved);
      }
    }).catch(() => {
      if (live) {
        setNotice("Speech settings could not be read.");
      }
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => bindPlaybackActions({
    speaking: () => phaseRef.current === "preparing" || phaseRef.current === "speaking",
    stopPlayback: (notice) => {
      const busy = phaseRef.current === "preparing" || phaseRef.current === "speaking" || stream.current !== null;
      if (!busy) {
        return;
      }
      halt(notice);
    },
    applySink: (sinkId) => audioPlayer().setSink(sinkId),
  }), []);

  useEffect(() => () => {
    generation.current += 1;
    stream.current?.stop();
    stream.current = null;
    player.current?.close();
    void window.eva?.cancelTts();
  }, []);

  async function save(next: TtsPreferences): Promise<void> {
    const ticket = saveGeneration.current + 1;
    saveGeneration.current = ticket;
    preferencesRef.current = next;
    setPreferences(next);
    const api = window.eva;
    if (!api) {
      return;
    }
    try {
      const stored = await api.saveTtsPreferences(next);
      if (ticket === saveGeneration.current) {
        preferencesRef.current = stored;
        setPreferences(stored);
      }
    } catch {
      if (ticket === saveGeneration.current) {
        setNotice("Speech settings could not be saved.");
      }
    }
  }

  function halt(notice: string): void {
    generation.current += 1;
    suppressed.current = true;
    stream.current?.stop();
    stream.current = null;
    audioPlayer().stop();
    setLevel(0);
    setActiveIndex(null);
    setPhase("idle");
    setNotice(notice);
    void window.eva?.cancelTts();
  }

  function stop(): void {
    halt("Speech stopped.");
  }

  function speak(text: string, index: number | null): void {
    const segments = speakableSegments(text);
    if (segments.length === 0) {
      setPhase("error");
      setNotice("Nothing to speak.");
      return;
    }
    if (audioRouteReady() && !playbackAllowed()) {
      setPhase("error");
      setNotice("The selected speaker is disconnected. Choose a device or system default before EVA speaks.");
      return;
    }
    const epoch = generation.current + 1;
    generation.current = epoch;
    suppressed.current = true;
    stream.current?.stop();
    stream.current = null;
    audioPlayer().stop();
    void window.eva?.cancelTts();
    setLevel(0);
    setActiveIndex(index);
    setPhase("preparing");
    setNotice("Preparing speech on this machine.");
    void run(epoch, segments);
  }
  speakRef.current = speak;

  async function run(epoch: number, segments: string[]): Promise<void> {
    const api = window.eva;
    if (!api || coreState !== "up") {
      if (epoch === generation.current) {
        setPhase("error");
        setNotice("The local core is not running.");
      }
      return;
    }
    const settled = await whenAudioRouteReady();
    if (epoch !== generation.current) {
      return;
    }
    if (!settled) {
      setPhase("error");
      setNotice("Audio devices could not be listed.");
      return;
    }
    if (!playbackAllowed()) {
      setPhase("error");
      setNotice("The selected speaker is disconnected. Choose a device or system default before EVA speaks.");
      return;
    }
    const started = performance.now();
    let firstSound: number | null = null;
    let elapsed = 0;
    let audioMs = 0;
    let loadMs: number | null = null;
    try {
      let pending = request(api, segments[0] ?? "", preferencesRef.current);
      for (let index = 0; index < segments.length; index += 1) {
        const result = await pending;
        if (epoch !== generation.current) {
          return;
        }
        if (!result.ok) {
          setPhase("error");
          setNotice(result.detail);
          return;
        }
        elapsed += result.elapsedMs;
        audioMs += result.audioMs;
        loadMs = result.loadMs ?? loadMs;
        const next = segments[index + 1];
        if (next) {
          pending = request(api, next, preferencesRef.current);
        }
        if (!playbackAllowed()) {
          setPhase("error");
          setLevel(0);
          setNotice("The selected speaker is disconnected. Choose a device or system default before EVA speaks.");
          return;
        }
        setPhase("speaking");
        await audioPlayer().play(result.audio, preferencesRef.current.volume, setLevel, () => {
          if (firstSound === null) {
            firstSound = Math.round(performance.now() - started);
          }
        });
        if (epoch !== generation.current) {
          return;
        }
      }
      await audioPlayer().whenDrained();
      if (epoch !== generation.current) {
        return;
      }
      setPhase("idle");
      setActiveIndex(null);
      setLevel(0);
      setNotice(`Spoke in ${(elapsed / 1000).toFixed(1)} s · audio ${(audioMs / 1000).toFixed(1)} s.`);
      const load = loadMs === null ? "model already loaded" : `model load ${(loadMs / 1000).toFixed(1)} s`;
      const first = firstSound === null ? "" : ` · first sound ${(firstSound / 1000).toFixed(1)} s`;
      setTimingTitle(`${load} · synthesis ${(elapsed / 1000).toFixed(1)} s${first}`);
    } catch (error) {
      if (epoch === generation.current) {
        setPhase("error");
        setLevel(0);
        setNotice(error instanceof Error && error.message.length > 0 ? error.message : "Local speech failed.");
      }
    }
  }

  function feedAssistant(pipeline: SpeechPipeline): void {
    const last = conversation.messages.at(-1);
    if (!last || last.role !== "assistant" || !last.text.startsWith(fed.current)) {
      return;
    }
    const delta = last.text.slice(fed.current.length);
    if (delta.length === 0) {
      return;
    }
    fed.current = last.text;
    pipeline.push(delta);
  }

  function openStream(epoch: number): SpeechPipeline {
    const disconnected = "The selected speaker is disconnected. Choose a device or system default before EVA speaks.";
    return new SpeechPipeline({
      now: () => performance.now(),
      origin: performance.now(),
      generation: epoch,
      live: () => generation.current === epoch && !suppressed.current,
      async synthesize(segment) {
        const settled = await whenAudioRouteReady();
        if (generation.current !== epoch || suppressed.current) {
          return { ok: false, code: "cancelled", detail: "Speech stopped." };
        }
        if (!settled) {
          return { ok: false, code: "unavailable", detail: "Audio devices could not be listed." };
        }
        if (!playbackAllowed()) {
          return { ok: false, code: "unavailable", detail: disconnected };
        }
        const api = window.eva;
        if (!api || coreState !== "up") {
          return { ok: false, code: "unavailable", detail: "The local core is not running." };
        }
        return request(api, segment.text, preferencesRef.current);
      },
      async play(audio, onStart, onEnded) {
        if (generation.current !== epoch || suppressed.current) {
          return;
        }
        if (!playbackAllowed()) {
          throw new Error(disconnected);
        }
        const last = conversation.messages.length - 1;
        setActiveIndex(last >= 0 ? last : null);
        await audioPlayer().play(audio, preferencesRef.current.volume, setLevel, onStart, onEnded);
      },
      drained: () => audioPlayer().whenDrained(),
      stopPlayback: () => player.current?.stop(),
      cancelSynthesis: () => {
        void window.eva?.cancelTts();
      },
      onPhase: (phase, notice) => {
        if (generation.current !== epoch || suppressed.current) {
          return;
        }
        setPhase(phase);
        setNotice(notice);
        if (phase === "idle" || phase === "error") {
          setLevel(0);
          setActiveIndex(null);
        }
      },
      onTimings: (title) => {
        if (generation.current === epoch) {
          setTimingTitle(title);
        }
      },
    });
  }

  useEffect(() => {
    const generating = conversation.phase === "generating";
    const began = generating && !wasGenerating.current;
    if (began) {
      generation.current += 1;
      stream.current?.stop();
      stream.current = null;
      player.current?.stop();
      setLevel(0);
      setActiveIndex(null);
      void window.eva?.cancelTts();
      suppressed.current = false;
      fed.current = "";
      if (preferencesRef.current.playback === "streaming") {
        stream.current = openStream(generation.current);
        setPhase("preparing");
        setNotice("Preparing speech on this machine.");
        setTimingTitle("");
      } else {
        setPhase("idle");
      }
    }
    const playback = preferencesRef.current.playback;
    const active = stream.current;
    if (generating && playback === "streaming" && active && !suppressed.current) {
      feedAssistant(active);
    }
    const ended = wasGenerating.current && !generating;
    wasGenerating.current = generating;
    if (!ended) {
      return;
    }
    const last = conversation.messages.at(-1);
    const spokenReply = last?.role === "assistant" && last.status === "complete" && last.text.trim().length > 0;
    if (playback === "streaming" && active && !suppressed.current && spokenReply && conversation.phase === "idle") {
      feedAssistant(active);
      active.finish();
      return;
    }
    if (playback === "streaming") {
      active?.stop();
      setLevel(0);
      setActiveIndex(null);
      if (phaseRef.current !== "idle") {
        setPhase("idle");
        setNotice("Speech stopped.");
      }
      return;
    }
    if (playback === "complete" && spokenReply && conversation.phase === "idle") {
      speakRef.current(last.text, conversation.messages.length - 1);
    }
  }, [conversation.phase, conversation.messages]);

  const previousCount = useRef(conversation.messages.length);
  useEffect(() => {
    const previous = previousCount.current;
    previousCount.current = conversation.messages.length;
    if (previous > 0 && conversation.messages.length === 0) {
      generation.current += 1;
      suppressed.current = true;
      stream.current?.stop();
      stream.current = null;
      player.current?.stop();
      setLevel(0);
      setActiveIndex(null);
      if (phaseRef.current !== "idle") {
        setPhase("idle");
        setNotice("Speech stopped.");
      }
      void window.eva?.cancelTts();
    }
  }, [conversation.messages.length]);

  return {
    phase,
    notice,
    timingTitle,
    level,
    voice: preferences.voice,
    speed: preferences.speed,
    volume: preferences.volume,
    playback: preferences.playback,
    activeIndex,
    setVoice: (voice) => {
      if (ttsVoice(voice)) {
        void save({ ...preferencesRef.current, voice });
      }
    },
    setSpeed: (speed) => {
      void save({ ...preferencesRef.current, speed });
    },
    setVolume: (volume) => {
      audioPlayer().setVolume(volume);
      void save({ ...preferencesRef.current, volume });
    },
    setPlayback: (playback) => {
      if (playback !== "streaming" && stream.current) {
        suppressed.current = true;
        stream.current.stop();
        stream.current = null;
      }
      void save({ ...preferencesRef.current, playback });
    },
    speak,
    preview: () => speak(TTS_PREVIEW, null),
    stop,
  };
}

function request(api: NonNullable<Window["eva"]>, text: string, preferences: TtsPreferences): Promise<TtsResult> {
  const selected = ttsVoice(preferences.voice);
  return api.synthesizeSpeech({
    voice: preferences.voice,
    speed: preferences.speed,
    lang: selected?.lang ?? "en-us",
    text,
  });
}
