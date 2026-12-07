import { ipcMain, type IpcMainInvokeEvent } from "electron";
import {
  IpcChannel,
  parseConversationCatalog,
  parseConversationRequest,
  parseSpeechStatusResult,
  SHELL_NAME,
  type AppInfo,
  type ConversationFailure,
  type SpeechFailure,
} from "../../shared/contract";
import { parseSpeechAudioRequest, parseSpeechPreferences } from "../../shared/speech-preferences";
import { parseTtsRequest, parseTtsStatus } from "../../shared/tts";
import { parseAudioDevicePreferences } from "../../shared/audio-device-preferences";
import { parseTtsPreferences } from "../../shared/tts-preferences";
import type { BackendManager } from "./backend-manager";
import { readAudioDevicePreferences, writeAudioDevicePreferences } from "./audio-device-preferences";
import { readReasoningPreferences, writeReasoningPreferences } from "./reasoning-preferences";
import { parseReasoningPreferences } from "../../shared/reasoning-preferences";
import { readSpeechPreferences, writeSpeechPreferences } from "./speech-preferences";
import { readTtsPreferences, writeTtsPreferences } from "./tts-preferences";
import { isTrustedRendererUrl, type RendererTrustOptions } from "./trusted-renderer";

export interface IpcOptions extends RendererTrustOptions {
  version: string;
  platform: NodeJS.Platform;
  preferencesPath: string;
  ttsPreferencesPath: string;
  audioDevicePreferencesPath: string;
  reasoningPreferencesPath: string;
}

export function registerIpc(manager: BackendManager, options: IpcOptions): void {
  ipcMain.handle(IpcChannel.getStatus, (event) => {
    assertTrustedSender(event, options);
    return manager.getStatus();
  });

  ipcMain.handle(IpcChannel.getAppInfo, (event) => {
    assertTrustedSender(event, options);
    const info: AppInfo = {
      name: SHELL_NAME,
      version: options.version,
      platform: options.platform,
    };
    return info;
  });

  ipcMain.handle(IpcChannel.getConversation, async (event) => {
    assertTrustedSender(event, options);
    const result = await manager.core("GET", "/api/conversation");
    if ("ok" in result) {
      return result;
    }
    return parseConversationCatalog(result.json) ?? invalidConversation();
  });

  ipcMain.handle(IpcChannel.sendConversation, async (event, payload: unknown) => {
    assertTrustedSender(event, options);
    const request = parseConversationRequest(payload);
    if (!request) {
      return invalidConversation();
    }
    const sender = event.sender;
    return manager.streamConversation(request, (delta) => {
      if (!sender.isDestroyed()) {
        sender.send(IpcChannel.conversationEvent, delta);
      }
    });
  });

  ipcMain.handle(IpcChannel.resetConversation, async (event) => {
    assertTrustedSender(event, options);
    const result = await manager.core("POST", "/api/conversation/reset");
    if ("ok" in result) {
      return result;
    }
    return parseConversationCatalog(result.json) ?? invalidConversation();
  });

  ipcMain.handle(IpcChannel.cancelConversation, async (event) => {
    assertTrustedSender(event, options);
    manager.abortActiveStream();
    const result = await manager.core("POST", "/api/conversation/cancel");
    if ("ok" in result) {
      return result;
    }
    return { ok: true as const, status: "CANCELLED" };
  });

  ipcMain.handle(IpcChannel.getSpeech, async (event) => {
    assertTrustedSender(event, options);
    const result = await manager.core("GET", "/api/speech");
    if ("ok" in result) {
      return result;
    }
    return parseSpeechStatusResult(result.json) ?? invalidSpeech();
  });

  ipcMain.handle(IpcChannel.transcribeSpeech, async (event, payload: unknown) => {
    assertTrustedSender(event, options);
    const request = parseSpeechAudioRequest(payload);
    if (!request) {
      return invalidAudio();
    }
    return manager.transcribeSpeech(request);
  });

  ipcMain.handle(IpcChannel.getSpeechPreferences, async (event) => {
    assertTrustedSender(event, options);
    return readSpeechPreferences(options.preferencesPath);
  });

  ipcMain.handle(IpcChannel.saveSpeechPreferences, async (event, payload: unknown) => {
    assertTrustedSender(event, options);
    const preferences = parseSpeechPreferences(payload);
    if (!preferences) {
      return invalidSettings();
    }
    await writeSpeechPreferences(options.preferencesPath, preferences);
    return preferences;
  });

  ipcMain.handle(IpcChannel.cancelSpeech, async (event) => {
    assertTrustedSender(event, options);
    manager.abortSpeech();
    await manager.core("POST", "/api/speech/cancel");
    return { ok: true as const, status: "CANCELLED" };
  });

  ipcMain.handle(IpcChannel.getTts, async (event) => {
    assertTrustedSender(event, options);
    const result = await manager.core("GET", "/api/tts");
    if ("ok" in result) {
      return result;
    }
    return parseTtsStatus(result.json) ?? invalidTts();
  });

  ipcMain.handle(IpcChannel.synthesizeSpeech, async (event, payload: unknown) => {
    assertTrustedSender(event, options);
    const request = parseTtsRequest(payload);
    if (!request) {
      return invalidTtsRequest();
    }
    return manager.synthesizeSpeech(request);
  });

  ipcMain.handle(IpcChannel.cancelTts, async (event) => {
    assertTrustedSender(event, options);
    manager.abortTts();
    await manager.core("POST", "/api/tts/cancel");
    return { ok: true as const, status: "CANCELLED" };
  });

  ipcMain.handle(IpcChannel.warmTts, async (event) => {
    assertTrustedSender(event, options);
    await manager.core("POST", "/api/tts/warmup");
    return { ok: true as const };
  });

  ipcMain.handle(IpcChannel.getTtsPreferences, async (event) => {
    assertTrustedSender(event, options);
    return readTtsPreferences(options.ttsPreferencesPath);
  });

  ipcMain.handle(IpcChannel.saveTtsPreferences, async (event, payload: unknown) => {
    assertTrustedSender(event, options);
    const preferences = parseTtsPreferences(payload);
    if (!preferences) {
      return invalidTtsRequest();
    }
    await writeTtsPreferences(options.ttsPreferencesPath, preferences);
    return preferences;
  });

  ipcMain.handle(IpcChannel.getAudioDevicePreferences, async (event) => {
    assertTrustedSender(event, options);
    return readAudioDevicePreferences(options.audioDevicePreferencesPath);
  });

  ipcMain.handle(IpcChannel.saveAudioDevicePreferences, async (event, payload: unknown) => {
    assertTrustedSender(event, options);
    const preferences = parseAudioDevicePreferences(payload);
    if (!preferences) {
      throw new Error("Invalid audio device settings.");
    }
    await writeAudioDevicePreferences(options.audioDevicePreferencesPath, preferences);
    return preferences;
  });

  ipcMain.handle(IpcChannel.getReasoningPreferences, async (event) => {
    assertTrustedSender(event, options);
    return readReasoningPreferences(options.reasoningPreferencesPath);
  });

  ipcMain.handle(IpcChannel.saveReasoningPreferences, async (event, payload: unknown) => {
    assertTrustedSender(event, options);
    const preferences = parseReasoningPreferences(payload);
    if (!preferences) {
      throw new Error("Invalid reasoning settings.");
    }
    await writeReasoningPreferences(options.reasoningPreferencesPath, preferences);
    return preferences;
  });
}

function invalidConversation(): ConversationFailure {
  return { ok: false, code: "invalid", detail: "The conversation response did not match the contract." };
}

function invalidSpeech(): SpeechFailure {
  return { ok: false, code: "engine-error", detail: "The speech status did not match the contract." };
}

function invalidAudio(): SpeechFailure {
  return { ok: false, code: "invalid-audio", detail: "EVA could not use that recording." };
}

function invalidSettings(): SpeechFailure {
  return { ok: false, code: "invalid-audio", detail: "The speech settings were rejected." };
}

function invalidTts(): { ok: false; code: "engine-error"; detail: string } {
  return { ok: false, code: "engine-error", detail: "Local speech failed." };
}

function invalidTtsRequest(): { ok: false; code: "invalid-speech"; detail: string } {
  return { ok: false, code: "invalid-speech", detail: "The speech request was rejected." };
}

export function assertTrustedSender(event: IpcMainInvokeEvent, options: IpcOptions): void {
  const frame = event.senderFrame;
  if (!frame || frame.parent != null || !isTrustedRendererUrl(frame.url, options)) {
    throw new Error("Untrusted renderer.");
  }
}
