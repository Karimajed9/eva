package dev.karimajed.eva.tts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

class SpokenTextTest {

    @Test
    void removesMarkdownCodeAndLinksWithoutReadingTheCommand() {
        String spoken = SpokenText.normalize("""
                # Hello
                See [the guide](https://example.com/docs/very/long/path) and https://example.com/a/b/c/d/e/f.
                - First item
                2. Second item
                Use `eva` in a sentence.
                ```sh
                Remove-Item -Recurse C:\\secret
                ```
                Price is 3.14 dollars.
                """);
        assertTrue(spoken.contains("Hello"));
        assertTrue(spoken.contains("the guide"));
        assertTrue(spoken.contains("a link"));
        assertTrue(spoken.contains("First item"));
        assertTrue(spoken.contains("2, Second item"));
        assertTrue(spoken.contains("code block omitted"));
        assertTrue(spoken.contains("3.14"));
        assertFalse(spoken.contains("```"));
        assertFalse(spoken.contains("Remove-Item"));
        assertFalse(spoken.contains("https://"));
    }

    @Test
    void keepsAbbreviationsTogetherAndBoundsTheQueue() {
        String joined = String.join(" ", SpokenText.segments("Dr. Eva lives in the U.S. and the total is 3.14 today. Please continue."));
        assertTrue(joined.contains("Dr. Eva"));
        assertTrue(joined.contains("3.14"));
        StringBuilder many = new StringBuilder();
        for (int index = 0; index < 90; index += 1) {
            many.append("Sentence number ").append(index).append(" is long enough to stand alone today. ");
        }
        var segments = SpokenText.segments(many.toString());
        assertTrue(segments.size() > 80);
        assertTrue(segments.stream().allMatch(part -> part.length() <= SpokenText.MAX_SEGMENT));
        assertEquals(true, String.join(" ", segments).contains("Sentence number 0"));
        assertEquals(true, String.join(" ", segments).contains("Sentence number 89"));
    }

    @Test
    void dropsPunctuationOnlySegmentsAndDoesNotRepeatAParagraphBreak() {
        String paragraph = SpokenText.normalize("The valley is quiet today.\n\nThe road past the ridge is clear.");
        assertEquals("The valley is quiet today. The road past the ridge is clear.", paragraph);
        assertFalse(paragraph.contains(".."));
        assertEquals(paragraph, SpokenText.normalize("The valley is quiet today\nThe road past the ridge is clear."));
        var segments = SpokenText.segments("The valley is quiet today and the light stays soft.\n.\n...\n,\nThe road past the ridge is clear before evening.");
        assertEquals(java.util.List.of(
                "The valley is quiet today and the light stays soft.",
                "The road past the ridge is clear before evening."), segments);
        assertTrue(segments.stream().allMatch(SpokenText::speakable));
        assertEquals(java.util.List.of(), SpokenText.segments("...\n.\n,"));
        assertEquals(
                java.util.List.of("\u0627\u0644\u0642\u0627\u0647\u0631\u0629 \u0647\u0627\u062f\u0626\u0629 \u0627\u0644\u064a\u0648\u0645. \u0627\u0644\u0642\u064a\u0645\u0629 42 \u062a\u0643\u0641\u064a."),
                SpokenText.segments("\u0627\u0644\u0642\u0627\u0647\u0631\u0629 \u0647\u0627\u062f\u0626\u0629 \u0627\u0644\u064a\u0648\u0645.\n\n\u0627\u0644\u0642\u064a\u0645\u0629 42 \u062a\u0643\u0641\u064a."));
        assertEquals(
                "The valley is quiet today... The road past the ridge is clear.",
                SpokenText.normalize("The valley is quiet today... The road past the ridge is clear."));
    }
}
