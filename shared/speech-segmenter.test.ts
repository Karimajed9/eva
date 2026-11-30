import { describe, expect, it } from "vitest";
import { speakableSegments } from "./spoken-text";
import { SpeechSegmenter } from "./speech-segmenter";

const first = "The weather today is bright and clear across the whole valley.";
const second = "The river stays quiet until the evening wind arrives.";

describe("incremental speech segments", () => {
  it("holds a sentence until the next one proves it will not be rewritten", () => {
    const segmenter = new SpeechSegmenter();
    segmenter.append(first);
    expect(segmenter.pull()).toBeNull();
    segmenter.append(` ${second}`);
    expect(segmenter.pull()).toBe(first);
    expect(segmenter.pull()).toBeNull();
    expect(segmenter.pull(true)).toBe(second);
  });

  it("keeps abbreviations, decimals, and chunk boundaries in order", () => {
    const full = "Dr. Eva lives in the U.S. and the total is 3.14 today. Please continue with this longer explanation today.";
    const segmenter = new SpeechSegmenter();
    segmenter.append("Dr");
    segmenter.append(". Eva lives in the U.S. and the total is ");
    expect(segmenter.pull()).toBeNull();
    segmenter.append("3.14 today. ");
    expect(segmenter.pull()).toBeNull();
    segmenter.append("Please continue with this longer explanation today.");
    const spoken: string[] = [];
    let next = segmenter.pull(true);
    while (next) {
      spoken.push(next);
      next = segmenter.pull(true);
    }
    expect(spoken.join(" ")).toBe(speakableSegments(full).join(" "));
    expect(spoken.join(" ")).toContain("Dr. Eva");
    expect(spoken.join(" ")).toContain("3.14");
    expect(spoken.some((part) => /is 3\.$/.test(part))).toBe(false);
  });

  it("does not speak an open code fence or a thinking block", () => {
    const segmenter = new SpeechSegmenter();
    segmenter.append("```\nsecret command\n");
    expect(segmenter.pull()).toBeNull();
    segmenter.append("```\nThe weather today is bright and clear across the whole valley. ");
    segmenter.append(second);
    const spoken = [segmenter.pull(), segmenter.pull(true)].filter((part) => part !== null).join(" ");
    expect(spoken).toContain("code block omitted");
    expect(spoken).not.toContain("secret");
    const hidden = new SpeechSegmenter();
    hidden.append(`<think>hidden plan</think> ${first} ${second}`);
    const aloud = [hidden.pull(), hidden.pull(true)].filter((part) => part !== null).join(" ");
    expect(aloud).not.toContain("hidden plan");
    expect(aloud).toContain("weather");
  });

  it("flushes the same words as a completed reply", () => {
    const full = `${first} ${second} See [the guide](https://example.com/docs/very/long) and use \`eva\`.`;
    const segmenter = new SpeechSegmenter();
    for (let index = 0; index < full.length; index += 7) {
      segmenter.append(full.slice(index, index + 7));
    }
    const spoken: string[] = [];
    let next = segmenter.pull();
    while (next) {
      spoken.push(next);
      next = segmenter.pull();
    }
    next = segmenter.pull(true);
    while (next) {
      spoken.push(next);
      next = segmenter.pull(true);
    }
    expect(spoken.join(" ")).toBe(speakableSegments(full).join(" "));
    expect(spoken.join(" ")).not.toContain("https://");
    expect(spoken.join(" ")).toContain("eva");
  });
});
