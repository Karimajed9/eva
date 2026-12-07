import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readReasoningPreferences, writeReasoningPreferences } from "./reasoning-preferences";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("reasoning preference file", () => {
  it("starts empty and keeps each model's mode", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "eva-reasoning-"));
    directories.push(directory);
    const file = path.join(directory, "reasoning-preferences.json");
    expect(await readReasoningPreferences(file)).toEqual({ version: 1, byModel: {} });
    await writeReasoningPreferences(file, { version: 1, byModel: { "qwen3.5:9b": "off", "qwen3:14b": "on" } });
    expect(await readReasoningPreferences(file)).toEqual({
      version: 1,
      byModel: { "qwen3.5:9b": "off", "qwen3:14b": "on" },
    });
    const raw = await readFile(file, "utf8");
    expect(raw).not.toContain("EVA_SESSION_TOKEN");
    expect(raw).not.toContain("system");
  });

  it("migrates a file without a version and ignores a corrupt file", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "eva-reasoning-"));
    directories.push(directory);
    const file = path.join(directory, "reasoning-preferences.json");
    await writeFile(file, JSON.stringify({ byModel: { "gemma4:26b": "default" } }), "utf8");
    expect((await readReasoningPreferences(file)).byModel["gemma4:26b"]).toBe("default");
    await writeFile(file, "{not json", "utf8");
    expect(await readReasoningPreferences(file)).toEqual({ version: 1, byModel: {} });
    await expect(writeReasoningPreferences(file, { version: 1, byModel: { "../secret": "off" } })).rejects.toThrow(/invalid reasoning settings/i);
  });
});
