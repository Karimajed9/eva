package dev.karimajed.eva.conversation;

import com.fasterxml.jackson.databind.ObjectMapper;
import dev.karimajed.eva.conversation.ConversationModels.ReasoningNote;
import dev.karimajed.eva.conversation.ConversationModels.Reply;
import dev.karimajed.eva.conversation.ConversationModels.TurnTimings;
import dev.karimajed.eva.conversation.ConversationModels.Usage;
import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

final class StreamLines {

    private final Writer writer;
    private final ObjectMapper json;
    private int seq;

    StreamLines(OutputStream output) {
        this(output, new ObjectMapper());
    }

    StreamLines(OutputStream output, ObjectMapper json) {
        this.writer = new OutputStreamWriter(output, StandardCharsets.UTF_8);
        this.json = json;
    }

    synchronized void delta(String text) throws IOException {
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("type", "delta");
        event.put("seq", ++seq);
        event.put("text", text);
        write(event);
    }

    synchronized void thinking() throws IOException {
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("type", "status");
        event.put("seq", ++seq);
        event.put("phase", "thinking");
        write(event);
    }

    synchronized void done(Reply reply) throws IOException {
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("type", "done");
        event.put("seq", ++seq);
        event.put("provider", reply.provider());
        event.put("model", reply.model());
        event.put("text", reply.text());
        event.put("usage", usage(reply.usage()));
        event.put("timings", timings(reply.timings()));
        event.put("reasoning", reasoning(reply.reasoning()));
        write(event);
    }

    synchronized void error(ConversationException exception) throws IOException {
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("type", "error");
        event.put("seq", ++seq);
        event.put("code", exception.code());
        event.put("detail", exception.detail());
        write(event);
    }

    private void write(Map<String, Object> event) throws IOException {
        writer.write(json.writeValueAsString(event));
        writer.write('\n');
        writer.flush();
    }

    private static Map<String, Object> usage(Usage usage) {
        if (usage == null) {
            return null;
        }
        Map<String, Object> values = new LinkedHashMap<>();
        values.put("promptTokens", usage.promptTokens());
        values.put("completionTokens", usage.completionTokens());
        values.put("estimatedUsd", usage.estimatedUsd());
        return values;
    }

    private static Map<String, Object> timings(TurnTimings timings) {
        if (timings == null) {
            return null;
        }
        Map<String, Object> values = new LinkedHashMap<>();
        values.put("loadMs", timings.loadMs());
        values.put("promptTokens", timings.promptTokens());
        values.put("promptEvalMs", timings.promptEvalMs());
        values.put("firstVisibleMs", timings.firstVisibleMs());
        values.put("generatedTokens", timings.generatedTokens());
        values.put("generationMs", timings.generationMs());
        values.put("tokensPerSecond", timings.tokensPerSecond());
        values.put("totalMs", timings.totalMs());
        values.put("reasoned", timings.reasoned());
        return values;
    }

    private static Map<String, Object> reasoning(ReasoningNote note) {
        if (note == null) {
            return null;
        }
        Map<String, Object> values = new LinkedHashMap<>();
        values.put("requested", note.requested());
        values.put("applied", note.applied());
        values.put("notice", note.notice());
        return values;
    }
}
