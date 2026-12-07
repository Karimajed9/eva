import { describe, expect, it } from "vitest";
import type { ConversationTimings } from "../../shared/contract";
import { replyTimingTitle, usageLine } from "./reply-timing";

const timings: ConversationTimings = {
  loadMs: 5,
  promptTokens: 499,
  promptEvalMs: 517,
  firstVisibleMs: 558,
  generatedTokens: 817,
  generationMs: 14349,
  tokensPerSecond: 56.9,
  totalMs: 14430,
  reasoned: true,
};

describe("reply timings", () => {
  it("labels generated tokens as including reasoning when the model reasoned", () => {
    expect(usageLine({ promptTokens: 499, completionTokens: 817, estimatedUsd: null }, timings, "ollama"))
      .toBe("499 prompt tokens · 817 generated tokens, including reasoning");
    expect(replyTimingTitle(timings)).toContain("includes reasoning");
    expect(replyTimingTitle(timings)).toContain("first word 558 ms");
    expect(replyTimingTitle(timings)).not.toContain("secret");
  });

  it("keeps OpenAI counts as completion tokens", () => {
    expect(usageLine({ promptTokens: 12, completionTokens: 8, estimatedUsd: 0.0002 }, null, "openai"))
      .toBe("12 prompt tokens · 8 completion tokens · about $0.0002");
  });
});
