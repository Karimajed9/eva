import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  emptyReasoningPreferences,
  parseReasoningPreferences,
  type ReasoningPreferences,
} from "../../shared/reasoning-preferences";

export async function readReasoningPreferences(filePath: string): Promise<ReasoningPreferences> {
  try {
    const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
    return parseReasoningPreferences(parsed) ?? { ...emptyReasoningPreferences, byModel: {} };
  } catch {
    return { ...emptyReasoningPreferences, byModel: {} };
  }
}

export async function writeReasoningPreferences(filePath: string, preferences: ReasoningPreferences): Promise<void> {
  const accepted = parseReasoningPreferences(preferences);
  if (!accepted) {
    throw new Error("Invalid reasoning settings.");
  }
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(accepted)}\n`, { encoding: "utf8", mode: 0o600 });
}
