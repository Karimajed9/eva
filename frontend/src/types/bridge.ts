import type {
  AppInfo,
  BackendStatus,
  CatalogResult,
  ConversationUpdate,
  ConversationRequest,
  ConversationResult,
  SpeechResult,
  SpeechStatusResult,
} from "../../../shared/contract";
import type { SpeechAudioRequest, SpeechPreferences } from "../../../shared/speech-preferences";
import type { TtsRequest, TtsResult, TtsStatus } from "../../../shared/tts";
import type { AudioDevicePreferences } from "../../../shared/audio-device-preferences";
import type { TtsPreferences } from "../../../shared/tts-preferences";
import type { ReasoningPreferences } from "../../../shared/reasoning-preferences";

export interface EvaBridge {
  getBackendStatus(): Promise<BackendStatus>;
  subscribeBackendStatus(listener: (status: BackendStatus) => void): () => void;
  getAppInfo(): Promise<AppInfo>;
  getConversation(): Promise<CatalogResult>;
  sendConversation(request: ConversationRequest): Promise<ConversationResult>;
  resetConversation(): Promise<CatalogResult>;
  cancelConversation(): Promise<void>;
  getSpeechStatus(): Promise<SpeechStatusResult>;
  getSpeechPreferences(): Promise<SpeechPreferences>;
  saveSpeechPreferences(preferences: SpeechPreferences): Promise<SpeechPreferences>;
  transcribeSpeech(request: SpeechAudioRequest): Promise<SpeechResult>;
  cancelSpeech(): Promise<void>;
  getTtsStatus(): Promise<TtsStatus | TtsResult>;
  getTtsPreferences(): Promise<TtsPreferences>;
  saveTtsPreferences(preferences: TtsPreferences): Promise<TtsPreferences>;
  synthesizeSpeech(request: TtsRequest): Promise<TtsResult>;
  cancelTts(): Promise<void>;
  warmTts?(): Promise<void>;
  getAudioDevicePreferences(): Promise<AudioDevicePreferences>;
  saveAudioDevicePreferences(preferences: AudioDevicePreferences): Promise<AudioDevicePreferences>;
  getReasoningPreferences(): Promise<ReasoningPreferences>;
  saveReasoningPreferences(preferences: ReasoningPreferences): Promise<ReasoningPreferences>;
  subscribeConversation(listener: (event: ConversationUpdate) => void): () => void;
}

declare global {
  interface Window {
    eva?: EvaBridge;
  }
}

export {};
