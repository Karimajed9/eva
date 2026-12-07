import type { ConversationTimings, ConversationUsage } from "../../shared/contract";

export function replyTimingTitle(timings: ConversationTimings | null): string {
  if (!timings) {
    return "";
  }
  const parts: string[] = [];
  if (timings.loadMs !== null) {
    parts.push(`Load ${formatMs(timings.loadMs)}`);
  }
  if (timings.promptTokens !== null || timings.promptEvalMs !== null) {
    const tokens = timings.promptTokens === null ? "prompt" : `${timings.promptTokens} prompt tokens`;
    parts.push(timings.promptEvalMs === null ? tokens : `${tokens} in ${formatMs(timings.promptEvalMs)}`);
  }
  if (timings.firstVisibleMs !== null) {
    parts.push(`first word ${formatMs(timings.firstVisibleMs)}`);
  }
  if (timings.generatedTokens !== null || timings.generationMs !== null) {
    const tokens = timings.generatedTokens === null ? "generated" : `${timings.generatedTokens} generated tokens`;
    parts.push(timings.generationMs === null ? tokens : `${tokens} in ${formatMs(timings.generationMs)}`);
  }
  if (timings.tokensPerSecond !== null) {
    parts.push(`${timings.tokensPerSecond.toFixed(1)} tok/s`);
  }
  if (timings.totalMs !== null) {
    parts.push(`total ${formatMs(timings.totalMs)}`);
  }
  if (timings.reasoned) {
    parts.push("includes reasoning");
  }
  return parts.join(" · ");
}

export function usageLine(usage: ConversationUsage, timings: ConversationTimings | null, provider: "ollama" | "openai"): string {
  const generated = timings?.generatedTokens ?? usage.completionTokens;
  let label = "completion tokens";
  if (provider === "ollama" || timings?.reasoned) {
    label = timings?.reasoned ? "generated tokens, including reasoning" : "generated tokens";
  }
  const cost = usage.estimatedUsd === null ? "" : ` · about $${usage.estimatedUsd.toFixed(4)}`;
  return `${usage.promptTokens} prompt tokens · ${generated} ${label}${cost}`;
}

function formatMs(value: number): string {
  if (value < 1000) {
    return `${value} ms`;
  }
  return `${(value / 1000).toFixed(1)} s`;
}
