import { describe, expect, it } from "vitest";
import { speakableSegments } from "./spoken-text";
import { OPENING_SHORT_CHARS, SpeechSegmenter } from "./speech-segmenter";

const first = "The weather today is bright and clear across the whole valley.";
const second = "The river stays quiet until the evening wind arrives.";

describe("incremental speech segments", () => {
  it("speaks a finished sentence before the next one arrives", () => {
    const segmenter = new SpeechSegmenter();
    segmenter.append(first);
    expect(segmenter.pull()).toBe(first);
    expect(segmenter.pull()).toBeNull();
    segmenter.append(` ${second}`);
    expect(segmenter.pull()).toBe(second);
  });

  it("does not cut a sentence before its period", () => {
    const words = "The weather today is bright and clear and the valley stays quiet while the reply is still being written".split(" ");
    const segmenter = new SpeechSegmenter();
    for (let index = 0; index < words.length; index += 1) {
      segmenter.append(index === 0 ? words[index]! : ` ${words[index]}`);
      expect(segmenter.pull()).toBeNull();
    }
    segmenter.append(".");
    expect(segmenter.pull()).toBe(`${words.join(" ")}.`);
  });

  it("holds a one-word reply until generation finishes", () => {
    const segmenter = new SpeechSegmenter();
    segmenter.append("Yes.");
    expect(segmenter.holdingOpening()).toBe(true);
    expect(segmenter.pull()).toBeNull();
    expect(segmenter.pull(true)).toBe("Yes.");
    expect(segmenter.pull(true)).toBeNull();
  });

  it("does not let a bracket hold the rest of the reply", () => {
    const segmenter = new SpeechSegmenter();
    segmenter.append(`See [1] for the note. ${first}`);
    expect(segmenter.pull()).toBe("See [1] for the note.");
    expect(segmenter.pull()).toBe(first);
    expect(segmenter.pull()).toBeNull();
  });

  it("joins a short opening with the following sentence before either is claimed", () => {
    const segmenter = new SpeechSegmenter();
    segmenter.append("Yes.");
    expect(segmenter.pull()).toBeNull();
    segmenter.append(` ${first}`);
    const claim = segmenter.claim();
    expect(claim?.text).toBe(`Yes. ${first}`);
    expect(claim?.id).toBe(1);
    expect(claim?.start).toBe(0);
    expect(claim?.end).toBe(`Yes. ${first}`.length);
    expect(segmenter.claim()).toBeNull();
    expect(segmenter.holdingOpening()).toBe(false);
  });

  it("releases a short opening once, then speaks the later sentence", () => {
    const segmenter = new SpeechSegmenter();
    expect("Absolutely.".length).toBeLessThanOrEqual(OPENING_SHORT_CHARS);
    segmenter.append("Absolutely.");
    expect(segmenter.claim()).toBeNull();
    segmenter.releaseOpening();
    const opening = segmenter.claim();
    expect(opening?.text).toBe("Absolutely.");
    expect(opening?.id).toBe(1);
    segmenter.append(" I think that's a great idea.");
    const next = segmenter.claim();
    expect(next?.text).toBe("I think that's a great idea.");
    expect(next?.id).toBe(2);
    if (opening && next) {
      expect(next.start).toBeGreaterThan(opening.end);
    }
    expect(segmenter.claim()).toBeNull();
  });

  it("speaks a normal opening sentence without waiting", () => {
    const idea = "I think that's a great idea.";
    expect(idea.length).toBeGreaterThan(OPENING_SHORT_CHARS);
    const segmenter = new SpeechSegmenter();
    segmenter.append(idea);
    expect(segmenter.holdingOpening()).toBe(false);
    expect(segmenter.pull()).toBe(idea);
  });

  it("joins several short openings with the first longer sentence", () => {
    const segmenter = new SpeechSegmenter();
    const text = `Oh. Yes. Absolutely. ${first}`;
    segmenter.append(text);
    const claim = segmenter.claim();
    expect(claim?.text).toBe(text);
    expect(claim?.id).toBe(1);
    expect(segmenter.claim()).toBeNull();
  });

  it("keeps abbreviations, decimals, and chunk boundaries in order", () => {
    const full = "Dr. Eva lives in the U.S. and the total is 3.14 today. Please continue with this longer explanation today.";
    const segmenter = new SpeechSegmenter();
    const spoken: string[] = [];
    const take = (flush = false) => {
      let next = segmenter.pull(flush);
      while (next) {
        spoken.push(next);
        next = segmenter.pull(flush);
      }
    };
    segmenter.append("Dr");
    segmenter.append(". Eva lives in the U.S. and the total is ");
    take();
    segmenter.append("3.");
    take();
    expect(spoken.some((part) => /is 3\.$/.test(part))).toBe(false);
    segmenter.append("14 today. ");
    take();
    segmenter.append("Please continue with this longer explanation today.");
    take(true);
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
    const split = new SpeechSegmenter();
    split.append(`${first} <thi`);
    expect(split.pull()).toBe(first);
    split.append(`nk>secret plan</think> ${second}`);
    const across = [split.pull(), split.pull(true)].filter((part) => part !== null).join(" ");
    expect(across).toContain("river");
    expect(across).not.toContain("secret");
    expect(across).not.toContain("<thi");
    expect(across).not.toContain("nk>");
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

  it("claims each span once, including a sentence that is legitimately repeated", () => {
    const segmenter = new SpeechSegmenter();
    const sentence = "Yes that answer is complete.";
    segmenter.append(`${sentence} ${sentence}`);
    const firstClaim = segmenter.claim();
    const secondClaim = segmenter.claim();
    expect(firstClaim?.text).toBe(sentence);
    expect(secondClaim?.text).toBe(sentence);
    expect(firstClaim?.id).toBe(1);
    expect(secondClaim?.id).toBe(2);
    expect(firstClaim).not.toBeNull();
    expect(secondClaim).not.toBeNull();
    if (firstClaim && secondClaim) {
      expect(secondClaim.start).toBeGreaterThan(firstClaim.end);
    }
    expect(segmenter.claim()).toBeNull();
  });

  it("does not claim a finished sentence again while the next sentence is growing", () => {
    const segmenter = new SpeechSegmenter();
    const done = "The weather today is bright and clear across the whole valley.";
    segmenter.append(`${done} `);
    expect(segmenter.claim()?.id).toBe(1);
    for (const word of "The river stays quiet until evening".split(" ")) {
      segmenter.append(`${word} `);
      expect(segmenter.claim()).toBeNull();
    }
    segmenter.append("now.");
    const next = segmenter.claim();
    expect(next?.id).toBe(2);
    expect(next?.text).toBe("The river stays quiet until evening now.");
  });

  it("keeps the accepted prefix when the reply passes the spoken limit", () => {
    const sentence = "This sentence is long enough to be spoken on its own today.";
    const segmenter = new SpeechSegmenter();
    let built = "";
    while (built.length <= 4_000) {
      built += `${sentence} `;
      segmenter.append(`${sentence} `);
    }
    expect(segmenter.overLimit()).toBe(true);
    const spoken: string[] = [];
    let next = segmenter.pull(true);
    while (next) {
      spoken.push(next);
      next = segmenter.pull(true);
    }
    const joined = spoken.join(" ");
    expect(joined.length).toBeGreaterThan(500);
    expect(joined.length).toBeLessThanOrEqual(4_000);
    expect(joined).toContain("spoken on its own");
    segmenter.append("This trailing sentence should not be spoken after the limit today.");
    expect(segmenter.pull(true)).toBeNull();
  });
});
