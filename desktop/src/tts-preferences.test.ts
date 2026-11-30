import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readTtsPreferences, writeTtsPreferences } from "./tts-preferences";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("speech playback preferences", () => {
  it("defaults to Heart at normal speed with automatic playback off", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "eva-tts-prefs-"));
    directories.push(directory);
    const file = path.join(directory, "tts-preferences.json");
    expect(await readTtsPreferences(file)).toEqual({
      voice: "af_heart",
      speed: 1,
      volume: 1,
      playback: "off",
    });
    await writeTtsPreferences(file, { voice: "bf_emma", speed: 0.9, volume: 0.4, playback: "streaming" });
    expect(await readTtsPreferences(file)).toEqual({ voice: "bf_emma", speed: 0.9, volume: 0.4, playback: "streaming" });
  });

  it("falls back when the file is corrupt and refuses an unknown voice", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "eva-tts-prefs-"));
    directories.push(directory);
    const file = path.join(directory, "tts-preferences.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(file, "{not json", "utf8");
    expect(await readTtsPreferences(file)).toMatchObject({ voice: "af_heart", playback: "off" });
    await expect(writeTtsPreferences(file, {
      voice: "af_heart",
      speed: 4,
      volume: 1,
      playback: "off",
    })).rejects.toThrow(/invalid speech settings/i);
  });

  it("keeps completed playback when an older automatic setting is read", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "eva-tts-prefs-"));
    directories.push(directory);
    const file = path.join(directory, "tts-preferences.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(file, JSON.stringify({ voice: "af_heart", speed: 1, volume: 0.8, autoPlay: true }), "utf8");
    expect(await readTtsPreferences(file)).toEqual({ voice: "af_heart", speed: 1, volume: 0.8, playback: "complete" });
    await writeFile(file, JSON.stringify({ voice: "af_heart", speed: 1, volume: 1, autoPlay: false }), "utf8");
    expect(await readTtsPreferences(file)).toMatchObject({ playback: "off" });
  });
});
