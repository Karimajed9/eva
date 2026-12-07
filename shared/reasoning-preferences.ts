import { isRecord, reasoningModes, type ReasoningControl, type ReasoningMode } from "./contract";

const MODEL_ID = /^[A-Za-z0-9_.:-]{1,80}$/;

export interface ReasoningPreferences {
  version: 1;
  byModel: Record<string, ReasoningMode>;
}

export const emptyReasoningPreferences: ReasoningPreferences = { version: 1, byModel: {} };

export function effectiveReasoning(stored: ReasoningMode | undefined, control: ReasoningControl): ReasoningMode {
  if (control === "unsupported") {
    return "off";
  }
  if (stored === "off" || stored === "on" || stored === "default") {
    return stored;
  }
  if (control === "required") {
    return "default";
  }
  return "off";
}

export function parseReasoningPreferences(value: unknown): ReasoningPreferences | null {
  if (!isRecord(value)) {
    return null;
  }
  if ("language" in value || "vocabulary" in value || "voice" in value || "playback" in value || "inputDeviceId" in value) {
    return null;
  }
  if ("version" in value && value.version !== 1) {
    return null;
  }
  if ("byModel" in value) {
    if (!isRecord(value.byModel) || ("version" in value && Object.keys(value).some((key) => key !== "version" && key !== "byModel"))) {
      return null;
    }
    return modesFrom(value.byModel);
  }
  return modesFrom(value);
}

export function reasoningPreferenceNotice(control: ReasoningControl): string | null {
  if (control === "unsupported") {
    return "This model does not reason.";
  }
  if (control === "required") {
    return "This model cannot turn reasoning off.";
  }
  if (control === "unknown") {
    return "EVA could not read this model's reasoning support. Off still asks it not to think.";
  }
  return null;
}

function modesFrom(value: Record<string, unknown>): ReasoningPreferences | null {
  const byModel: Record<string, ReasoningMode> = {};
  const entries = Object.entries(value);
  if (entries.length > 100) {
    return null;
  }
  for (const [model, mode] of entries) {
    if (!MODEL_ID.test(model) || typeof mode !== "string" || !(reasoningModes as readonly string[]).includes(mode)) {
      return null;
    }
    byModel[model] = mode as ReasoningMode;
  }
  return { version: 1, byModel };
}
