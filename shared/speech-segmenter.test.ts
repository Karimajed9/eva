import { describe, expect, it } from "vitest";
import { speakableSegments } from "./spoken-text";
import { FIRST_CLAUSE_CHARS } from "./spoken-text";
import { OPENING_SHORT_CHARS, SPEECH_WORK_LIMIT, SpeechSegmenter } from "./speech-segmenter";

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

  it("speaks the first clause once it is confirmed and keeps the remainder", () => {
    const clause = "This opening clause is already long enough to speak on its own today without rushing,";
    expect(clause.length).toBeGreaterThanOrEqual(FIRST_CLAUSE_CHARS);
    const segmenter = new SpeechSegmenter();
    segmenter.append(clause);
    expect(segmenter.pull()).toBeNull();
    segmenter.append(" and the rest of the thought continues");
    expect(segmenter.pull()).toBe(clause);
    expect(segmenter.pull()).toBeNull();
    expect(segmenter.pull(true)).toBe("and the rest of the thought continues");
    expect(segmenter.pull(true)).toBeNull();
  });

  it("accepts a semicolon or a colon as the first clause boundary", () => {
    const stem = "This opening clause is already long enough to speak on its own today without rushing";
    expect(stem.length).toBeGreaterThanOrEqual(FIRST_CLAUSE_CHARS);
    for (const mark of [";", ":"] as const) {
      const segmenter = new SpeechSegmenter();
      segmenter.append(`${stem}${mark} the rest of the sentence follows.`);
      expect(segmenter.pull()).toBe(`${stem}${mark}`);
      expect(segmenter.pull()).toBe("the rest of the sentence follows.");
    }
  });

  it("keeps a comma that arrives before the minimum clause length", () => {
    const sentence = "Short, then the rest of this sentence has no later clause and ends at the period.";
    const comma = sentence.indexOf(",");
    expect(comma).toBeGreaterThan(0);
    expect(comma).toBeLessThan(FIRST_CLAUSE_CHARS);
    const segmenter = new SpeechSegmenter();
    segmenter.append(sentence);
    expect(segmenter.pull()).toBe(sentence);
    expect(segmenter.pull()).toBeNull();
  });

  it("does not invent a clause when the long sentence has none", () => {
    const sentence = "The weather today is bright and clear and the valley stays quiet while the reply is still being written.";
    expect(sentence.length).toBeGreaterThan(FIRST_CLAUSE_CHARS);
    expect(sentence.includes(",")).toBe(false);
    const segmenter = new SpeechSegmenter();
    segmenter.append(sentence.slice(0, FIRST_CLAUSE_CHARS));
    expect(segmenter.pull()).toBeNull();
    segmenter.append(sentence.slice(FIRST_CLAUSE_CHARS));
    expect(segmenter.pull()).toBe(sentence);
  });

  it("speaks a very short remainder after the first clause", () => {
    const clause = "This opening clause is already long enough to speak on its own today without rushing,";
    const segmenter = new SpeechSegmenter();
    segmenter.append(`${clause} ok.`);
    expect(segmenter.pull()).toBe(clause);
    expect(segmenter.pull()).toBe("ok.");
    expect(segmenter.pull()).toBeNull();
  });

  it("does not split numbers, times, abbreviations, or markdown at a clause mark", () => {
    const numbers = "The measured total before the separator is long enough to pass the minimum and shows 1,000 units today.";
    const times = "The measured total before the clock is long enough to pass the minimum and reads 12:30 today.";
    const abbreviation = "This measured note is already long enough to reach the clause minimum length today e.g., and the detail follows.";
    const link = "The measured note before the reference is long enough to pass the minimum [docs](https://example.com/a:b) today.";
    const cases = [numbers, times, abbreviation, link];
    for (const sentence of cases) {
      const segmenter = new SpeechSegmenter();
      segmenter.append(sentence);
      const spoken = [segmenter.pull(), segmenter.pull(true)].filter((part) => part !== null);
      expect(spoken).toHaveLength(1);
      expect(spoken.join(" ")).toBe(speakableSegments(sentence).join(" "));
      expect(spoken.join(" ")).not.toContain("https://");
      expect(spoken.join(" ")).not.toMatch(/1,$/);
      expect(spoken.join(" ")).not.toMatch(/12:$/);
    }
    const fence = new SpeechSegmenter();
    const inside = `\`\`\`\n${"This clause is already long enough to speak, and it stays inside the fence.".repeat(3)}\n`;
    fence.append(inside);
    expect(fence.pull()).toBeNull();
  });

  it("waits when the clause mark is split from the next word", () => {
    const clause = "This opening clause is already long enough to speak on its own today without rushing,";
    const segmenter = new SpeechSegmenter();
    segmenter.append(clause.slice(0, -1));
    segmenter.append(",");
    expect(segmenter.pull()).toBeNull();
    segmenter.append(" ");
    expect(segmenter.pull()).toBeNull();
    segmenter.append("then the sentence finishes later.");
    expect(segmenter.pull()).toBe(clause);
    expect(segmenter.pull()).toBe("then the sentence finishes later.");
  });

  it("flushes the remainder when generation ends on the clause", () => {
    const clause = "This opening clause is already long enough to speak on its own today without rushing,";
    const segmenter = new SpeechSegmenter();
    segmenter.append(`${clause} done`);
    expect(segmenter.pull()).toBe(clause);
    expect(segmenter.pull(true)).toBe("done");
    expect(segmenter.working()).toBe(0);
  });

  it("clause-splits only the first segment when the same sentence is repeated", () => {
    const clause = "This opening clause is already long enough to speak on its own today without rushing,";
    const sentence = `${clause} and then it ends.`;
    const segmenter = new SpeechSegmenter();
    segmenter.append(`${sentence} ${sentence}`);
    expect(segmenter.pull()).toBe(clause);
    expect(segmenter.pull()).toBe("and then it ends.");
    expect(segmenter.pull()).toBe(sentence);
    expect(segmenter.pull()).toBeNull();
  });

  it("does not speak a blank line or a punctuation-only line", () => {
    const head = "The valley is quiet today.";
    const tail = "The road past the ridge is clear.";
    const segmenter = new SpeechSegmenter();
    segmenter.append(`${head}\n\n.\n...\n,\n${tail}`);
    expect(segmenter.pull()).toBe(head);
    expect(segmenter.pull()).toBe(tail);
    expect(segmenter.pull(true)).toBeNull();
    expect(segmenter.working()).toBe(0);

    const across = new SpeechSegmenter();
    across.append(head);
    expect(across.pull()).toBe(head);
    across.append("\n");
    expect(across.pull()).toBeNull();
    across.append("\n");
    expect(across.pull()).toBeNull();
    across.append(".\n");
    expect(across.pull()).toBeNull();
    across.append(tail);
    expect(across.pull()).toBe(tail);
    expect(across.pull(true)).toBeNull();
    expect(across.working()).toBe(0);

    const edges = new SpeechSegmenter();
    edges.append(`...\n\n${head}\n,\n${tail}\n.\n`);
    expect([edges.pull(), edges.pull(), edges.pull(true)]).toEqual([head, tail, null]);
    expect(edges.working()).toBe(0);

    const only = new SpeechSegmenter();
    only.append(".\n...\n,");
    expect(only.pull()).toBeNull();
    expect(only.pull(true)).toBeNull();
    expect(only.working()).toBe(0);

    const ellipsis = new SpeechSegmenter();
    ellipsis.append("The valley is quiet today... The road past the ridge is clear.");
    expect(ellipsis.pull()).toBe("The valley is quiet today...");
    expect(ellipsis.pull()).toBe("The road past the ridge is clear.");

    const wrapped = new SpeechSegmenter();
    wrapped.append("The valley is quiet today\nThe road past the ridge is clear.");
    expect(wrapped.pull()).toBe(head);
    expect(wrapped.pull()).toBe(tail);

    const arabic = "القاهرة هادئة اليوم.";
    const numbered = "القيمة 42 تكفي.";
    const multilingual = new SpeechSegmenter();
    multilingual.append(`${arabic}\n\n${numbered}`);
    expect(multilingual.pull()).toBe(arabic);
    expect(multilingual.pull()).toBe(numbered);

    const shorts = new SpeechSegmenter();
    const joined = "Yes. No. The road past the ridge is clear today and tonight.";
    shorts.append("Yes.\n\nNo.\n\nThe road past the ridge is clear today and tonight.");
    expect(shorts.holdingOpening()).toBe(false);
    expect(shorts.pull()).toBe(joined);
    expect(shorts.pull(true)).toBeNull();
  });

  it("speaks the whole reply past the old character and segment caps", () => {
    const sentence = "This sentence is long enough to be spoken on its own today.";
    const parts = Array.from({ length: 120 }, (_, index) => `${sentence.slice(0, -1)} ${index}.`);
    const text = parts.join(" ");
    expect(text.length).toBeGreaterThan(4_000);
    expect(parts.length).toBeGreaterThan(80);
    const segmenter = new SpeechSegmenter();
    segmenter.observe(text);
    const spoken: string[] = [];
    const ids: number[] = [];
    let peak = 0;
    for (let guard = 0; guard < parts.length + 5; guard += 1) {
      peak = Math.max(peak, segmenter.working());
      const next = segmenter.claim(true);
      if (!next) {
        break;
      }
      spoken.push(next.text);
      ids.push(next.id);
      expect(next.start).toBeGreaterThanOrEqual(ids.length === 1 ? 0 : (spoken.length > 1 ? 0 : 0));
    }
    expect(spoken).toEqual(parts);
    expect(ids).toEqual(parts.map((_, index) => index + 1));
    expect(peak).toBeLessThan(SPEECH_WORK_LIMIT);
    expect(segmenter.working()).toBe(0);
  });
});

function sentencesFor(target: number): string[] {
  const parts: string[] = [];
  let total = 0;
  let index = 1;
  while (total < target) {
    const sentence = `Sentence ${index} is long enough to be spoken on its own today.`;
    parts.push(sentence);
    total += sentence.length + 1;
    index += 1;
  }
  return parts;
}

describe("long replies stay complete without a second copy", () => {
  for (const size of [4_000, 8_000, 20_000, 50_000]) {
    it(`speaks ${size} characters once and keeps the working buffer bounded`, () => {
      const parts = sentencesFor(size);
      const text = parts.join(" ");
      expect(text.length).toBeGreaterThanOrEqual(size);
      if (size >= 8_000) {
        expect(parts.length).toBeGreaterThan(80);
      }
      const segmenter = new SpeechSegmenter();
      segmenter.observe(text);
      const spoken: string[] = [];
      const ids: number[] = [];
      let previousEnd = -1;
      let peak = 0;
      for (let guard = 0; guard < parts.length + 5; guard += 1) {
        peak = Math.max(peak, segmenter.working());
        const next = segmenter.claim(true);
        if (!next) {
          break;
        }
        spoken.push(next.text);
        ids.push(next.id);
        expect(next.start).toBeGreaterThan(previousEnd);
        previousEnd = next.end;
      }
      expect(spoken).toEqual(parts);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids[0]).toBe(1);
      expect(ids.at(-1)).toBe(parts.length);
      expect(peak).toBeLessThan(SPEECH_WORK_LIMIT);
      expect(segmenter.working()).toBe(0);
    });
  }

  it("skips a huge unfinished code fence without storing it", () => {
    const text = `Before the block. \`\`\`\n${"x".repeat(30_000)}\n\`\`\` After the block is spoken today.`;
    const segmenter = new SpeechSegmenter();
    segmenter.observe(text);
    const spoken: string[] = [];
    let peak = 0;
    for (let guard = 0; guard < 8; guard += 1) {
      peak = Math.max(peak, segmenter.working());
      const next = segmenter.claim(true);
      if (!next) {
        break;
      }
      spoken.push(next.text);
    }
    const joined = spoken.join(" ");
    expect(joined).toContain("Before the block");
    expect(joined).toContain("After the block");
    expect(joined).toContain("code block omitted");
    expect(joined).not.toContain("xxx");
    expect(peak).toBeLessThan(SPEECH_WORK_LIMIT);
  });
});
