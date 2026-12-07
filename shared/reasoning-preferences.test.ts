import { describe, expect, it } from "vitest";
import { effectiveReasoning, parseReasoningPreferences, reasoningPreferenceNotice } from "./reasoning-preferences";

describe("reasoning preferences", () => {
  it("defaults optional models to off and required models to the model default", () => {
    expect(effectiveReasoning(undefined, "optional")).toBe("off");
    expect(effectiveReasoning(undefined, "unknown")).toBe("off");
    expect(effectiveReasoning(undefined, "required")).toBe("default");
    expect(effectiveReasoning("on", "unsupported")).toBe("off");
    expect(effectiveReasoning("on", "optional")).toBe("on");
    expect(effectiveReasoning("off", "required")).toBe("off");
  });

  it("migrates a missing version and a flat per-model map", () => {
    expect(parseReasoningPreferences({ byModel: { "qwen3.5:9b": "on" } })).toEqual({
      version: 1,
      byModel: { "qwen3.5:9b": "on" },
    });
    expect(parseReasoningPreferences({ "qwen3:14b": "off", "gemma4:26b": "default" })).toEqual({
      version: 1,
      byModel: { "qwen3:14b": "off", "gemma4:26b": "default" },
    });
    expect(parseReasoningPreferences({ version: 1, byModel: { "llama3.2:3b": "default" } })?.byModel["llama3.2:3b"]).toBe("default");
  });

  it("rejects other settings files, future versions, and unknown modes", () => {
    expect(parseReasoningPreferences({ language: "auto", vocabulary: [] })).toBeNull();
    expect(parseReasoningPreferences({ version: 2, byModel: {} })).toBeNull();
    expect(parseReasoningPreferences({ byModel: { "qwen3.5:9b": "max" } })).toBeNull();
    expect(parseReasoningPreferences({ "qwen3.5:9b": "off", secret: "hidden-trace" })).toBeNull();
    expect(parseReasoningPreferences({ version: 1, byModel: {}, extra: true })).toBeNull();
  });

  it("explains controls a model cannot honor", () => {
    expect(reasoningPreferenceNotice("optional")).toBeNull();
    expect(reasoningPreferenceNotice("required")).toMatch(/cannot turn reasoning off/i);
    expect(reasoningPreferenceNotice("unsupported")).toMatch(/does not reason/i);
    expect(reasoningPreferenceNotice("unknown")).toMatch(/could not read/i);
  });
});
