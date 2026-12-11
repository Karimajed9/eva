import { describe, expect, it } from "vitest";
import { MAX_SEGMENT_CHARS, hasSpeakableContent, speakableSegments, spokenText } from "./spoken-text";

describe("spoken text", () => {
  it("removes markdown, code, and long urls without keeping the original markers", () => {
    const spoken = spokenText([
      "# Hello",
      "See [the guide](https://example.com/docs/very/long/path) and https://example.com/a/b/c/d/e/f.",
      "- First item",
      "2. Second item",
      "Use `eva` in a sentence.",
      "```sh",
      "Remove-Item -Recurse C:\\secret",
      "```",
      "Price is 3.14 dollars.",
    ].join("\n"));
    expect(spoken).toContain("Hello");
    expect(spoken).toContain("the guide");
    expect(spoken).toContain("a link");
    expect(spoken).toContain("First item");
    expect(spoken).toContain("2, Second item");
    expect(spoken).toContain("eva");
    expect(spoken).toContain("code block omitted");
    expect(spoken).toContain("3.14");
    expect(spoken).not.toContain("```");
    expect(spoken).not.toContain("Remove-Item");
    expect(spoken).not.toContain("https://");
    expect(spoken).not.toContain("**");
  });

  it("omits hidden reasoning and control tokens", () => {
    const spoken = spokenText("Before <think>secret plan</think> after <|im_end|> the reply.");
    expect(spoken).toContain("Before");
    expect(spoken).toContain("after");
    expect(spoken).toContain("the reply");
    expect(spoken).not.toContain("secret");
    expect(spoken).not.toContain("im_end");
    expect(spoken).not.toContain("<|");
  });

  it("keeps abbreviations and decimals together and bounds the queue", () => {
    const segments = speakableSegments("Dr. Eva lives in the U.S. and the total is 3.14 today. Please continue.");
    expect(segments.join(" ")).toContain("Dr. Eva");
    expect(segments.join(" ")).toContain("3.14");
    expect(segments.length).toBeGreaterThan(0);
    const many = speakableSegments(Array.from({ length: 90 }, (_, index) => `Sentence number ${index} is long enough to stand alone today.`).join(" "));
    expect(many.length).toBeGreaterThan(80);
    expect(many.every((part) => part.length <= MAX_SEGMENT_CHARS)).toBe(true);
    expect(many.join(" ")).toContain("Sentence number 0");
    expect(many.join(" ")).toContain("Sentence number 29");
    const long = speakableSegments(Array.from({ length: 24 }, (_, index) => `${"word ".repeat(40)}${index}.`).join(" "));
    expect(long.length).toBeGreaterThan(16);
    expect(long.every((part) => part.length <= MAX_SEGMENT_CHARS)).toBe(true);
  });

  it("keeps one sentence break across a paragraph and drops punctuation-only lines", () => {
    const paragraph = spokenText("The valley is quiet today.\n\nThe road past the ridge is clear.");
    expect(paragraph).toBe("The valley is quiet today. The road past the ridge is clear.");
    expect(paragraph).not.toContain("..");
    const indented = spokenText("The valley is quiet today.\n\n\nThe road past the ridge is clear.");
    expect(indented).toBe(paragraph);
    const markdown = spokenText("# Note\n\nThe valley is quiet today.\n\n- The road past the ridge is clear.");
    expect(markdown).toBe("Note. The valley is quiet today. The road past the ridge is clear.");
    const wrapped = spokenText("The valley is quiet today\nThe road past the ridge is clear.");
    expect(wrapped).toBe("The valley is quiet today. The road past the ridge is clear.");
    const dotted = spokenText("The valley is quiet today.\n.\n...\n,\nThe road past the ridge is clear.");
    expect(dotted).toBe("The valley is quiet today. The road past the ridge is clear.");
    const inline = spokenText("The valley is quiet today... The road past the ridge is clear.");
    expect(inline).toBe("The valley is quiet today... The road past the ridge is clear.");
    expect(spokenText("...\n.\n,")).toBe("");
    expect(hasSpeakableContent("القاهرة")).toBe(true);
    expect(hasSpeakableContent("42")).toBe(true);
    expect(hasSpeakableContent("...")).toBe(false);
    const segments = speakableSegments("القاهرة هادئة اليوم.\n\nالقيمة 42 تكفي.");
    expect(segments).toEqual(["القاهرة هادئة اليوم. القيمة 42 تكفي."]);
    expect(segments.every(hasSpeakableContent)).toBe(true);
    expect(speakableSegments(".\n...\n,")).toEqual([]);
  });
});
