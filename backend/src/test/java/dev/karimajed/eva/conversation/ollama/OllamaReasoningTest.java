package dev.karimajed.eva.conversation.ollama;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.BooleanNode;
import dev.karimajed.eva.conversation.CancelToken;
import dev.karimajed.eva.conversation.ConversationException;
import dev.karimajed.eva.conversation.ConversationModels.ChatTurn;
import dev.karimajed.eva.conversation.ConversationModels.ModelChoice;
import dev.karimajed.eva.conversation.ConversationModels.Reply;
import dev.karimajed.eva.conversation.ModelHttp;
import dev.karimajed.eva.conversation.ReasoningMode;
import java.util.ArrayList;
import java.util.ArrayDeque;
import java.util.List;
import java.util.Queue;
import org.junit.jupiter.api.Test;

class OllamaReasoningTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String TRACE = "secret-reasoning-trace";

    @Test
    void optionalThinkingSerializesBooleanThinkAndOmitsTheModelDefault() throws Exception {
        ThinkingSupport.Control optional = ThinkingSupport.parse(JSON.readTree("""
                {"capabilities":["completion","thinking"],"thinking":{"values":[false,true],"default":true}}
                """));
        assertEquals(ThinkingSupport.Kind.OPTIONAL, optional.kind());
        assertFalse(ThinkingSupport.decide(ReasoningMode.OFF, optional).think().booleanValue());
        assertTrue(ThinkingSupport.decide(ReasoningMode.ON, optional).think().booleanValue());
        assertNull(ThinkingSupport.decide(ReasoningMode.MODEL_DEFAULT, optional).think());

        RecordingHttp http = http(show(optionalShow()), chat("Hi", 13, 10, false));
        http.next = chat("Hi", 13, 10, false);
        OllamaChatProvider provider = new OllamaChatProvider(http, "http://127.0.0.1:11434");
        Reply off = provider.stream(List.of(new ChatTurn("user", "Hey")), "qwen3.5:9b", "system", new CancelToken(),
                ReasoningMode.OFF, ignored -> {
                }, () -> {
                });
        String offBody = chatBody(http);
        assertTrue(offBody.contains("\"think\":false"));
        assertFalse(offBody.contains("\"options\""));
        assertEquals("off", off.reasoning().applied());
        assertFalse(off.timings().reasoned());
        assertEquals(13, off.timings().promptTokens());
        assertEquals(10, off.timings().generatedTokens());
        assertEquals(5L, off.timings().loadMs());
        assertNotNull(off.timings().tokensPerSecond());

        http.bodies.clear();
        provider.stream(List.of(new ChatTurn("user", "Hey")), "qwen3.5:9b", "system", new CancelToken(),
                ReasoningMode.MODEL_DEFAULT, ignored -> {
                }, () -> {
                });
        assertFalse(chatBody(http).contains("think"));

        http.bodies.clear();
        provider.stream(List.of(new ChatTurn("user", "Hey")), "qwen3.5:9b", "system", new CancelToken(),
                ReasoningMode.ON, ignored -> {
                }, () -> {
                });
        assertTrue(chatBody(http).contains("\"think\":true"));
        assertEquals(1, http.paths.stream().filter(path -> path.equals("/api/show")).count());
    }

    @Test
    void nonStreamingBodyUsesTheSameTopLevelThinkField() throws Exception {
        var body = OllamaChatProvider.requestBody(
                JSON,
                "qwen3.5:9b",
                List.of(new ChatTurn("user", "Hey")),
                "system",
                false,
                BooleanNode.valueOf(false));
        String json = JSON.writeValueAsString(body);
        assertTrue(json.contains("\"stream\":false"));
        assertTrue(json.contains("\"think\":false"));
        assertFalse(json.contains("\"options\""));
        assertEquals(2, body.withArray("messages").size());
    }

    @Test
    void requiredLevelsCannotBeDisabledSilently() throws Exception {
        ThinkingSupport.Control required = ThinkingSupport.parse(JSON.readTree("""
                {"capabilities":["thinking"],"thinking":{"values":["low","medium","high"],"default":"medium"}}
                """));
        assertEquals(ThinkingSupport.Kind.REQUIRED, required.kind());
        assertEquals("low", required.lowest());
        assertEquals("high", required.highest());
        var decision = ThinkingSupport.decide(ReasoningMode.OFF, required);
        assertEquals("low", decision.think().asText());
        assertEquals("lowest", decision.applied());
        assertEquals(ThinkingSupport.CANNOT_DISABLE, decision.notice());
        var enabled = ThinkingSupport.decide(ReasoningMode.ON, required);
        assertEquals("high", enabled.think().asText());
        assertEquals("on", enabled.applied());
        assertNull(enabled.notice());

        RecordingHttp http = http(show("""
                {"capabilities":["thinking"],"thinking":{"values":["low","medium","high"],"default":"medium"}}
                """), chat("Answer", 4, 8, false));
        Reply reply = new OllamaChatProvider(http, "http://127.0.0.1:11434").stream(
                List.of(new ChatTurn("user", "Hey")),
                "level-model",
                "system",
                new CancelToken(),
                ReasoningMode.OFF,
                ignored -> {
                },
                () -> {
                });
        assertTrue(chatBody(http).contains("\"think\":\"low\""));
        assertEquals(ThinkingSupport.CANNOT_DISABLE, reply.reasoning().notice());
        assertFalse(reply.text().contains("low"));
    }

    @Test
    void unsupportedModelsDoNotReceiveThinkTrue() throws Exception {
        ThinkingSupport.Control unsupported = ThinkingSupport.parse(JSON.readTree("""
                {"capabilities":["completion"],"thinking":{"values":[false],"default":false}}
                """));
        assertEquals(ThinkingSupport.Kind.UNSUPPORTED, unsupported.kind());
        var blocked = ThinkingSupport.decide(ReasoningMode.ON, unsupported);
        assertNull(blocked.think());
        assertEquals(ThinkingSupport.UNSUPPORTED, blocked.notice());

        ThinkingSupport.Control missing = ThinkingSupport.parse(JSON.readTree("{\"capabilities\":[\"completion\"]}"));
        assertEquals(ThinkingSupport.Kind.UNSUPPORTED, missing.kind());
        ThinkingSupport.Control legacy = ThinkingSupport.parse(JSON.readTree("{\"capabilities\":[\"thinking\"]}"));
        assertEquals(ThinkingSupport.Kind.OPTIONAL, legacy.kind());
        assertEquals(ThinkingSupport.Kind.UNKNOWN, ThinkingSupport.parse(JSON.readTree("{}")).kind());

        RecordingHttp http = http(show("""
                {"capabilities":["completion"],"thinking":{"values":[false],"default":false}}
                """), chat("Hi", 3, 2, false));
        Reply reply = new OllamaChatProvider(http, "http://127.0.0.1:11434").stream(
                List.of(new ChatTurn("user", "Hey")),
                "llama3.2:3b",
                "system",
                new CancelToken(),
                ReasoningMode.ON,
                ignored -> {
                },
                () -> {
                });
        assertFalse(chatBody(http).contains("think"));
        assertEquals(ThinkingSupport.UNSUPPORTED, reply.reasoning().notice());
    }

    @Test
    void missingMetadataStillSendsThinkFalseAndIsCached() {
        RecordingHttp http = new RecordingHttp();
        http.failure = new ConversationException("unavailable", 503, "down");
        OllamaChatProvider provider = new OllamaChatProvider(http, "http://127.0.0.1:11434");
        http.next = chat("Hi", 3, 2, false);
        http.failure = null;
        Reply first = provider.stream(List.of(new ChatTurn("user", "Hey")), "qwen3.5:9b", "system", new CancelToken(),
                ReasoningMode.OFF, ignored -> {
                }, () -> {
                });
        int shows = (int) http.paths.stream().filter("/api/show"::equals).count();
        provider.stream(List.of(new ChatTurn("user", "Hey")), "qwen3.5:9b", "system", new CancelToken(),
                ReasoningMode.OFF, ignored -> {
                }, () -> {
                });
        assertEquals(shows, http.paths.stream().filter("/api/show"::equals).count());
        assertTrue(chatBody(http).contains("\"think\":false"));
        assertEquals("off", first.reasoning().applied());
    }

    @Test
    void hiddenReasoningIsExcludedAndTimedSeparatelyFromVisibleText() {
        RecordingHttp http = http(show(optionalShow()), new ModelHttp.Response(200, """
                {"message":{"role":"assistant","content":"","thinking":"%s"},"done":false}
                {"message":{"role":"assistant","content":"Hello"},"done":false}
                {"done":true,"load_duration":4000000,"prompt_eval_count":497,"prompt_eval_duration":70000000,"eval_count":817,"eval_duration":14349000000,"total_duration":14430000000}
                """.formatted(TRACE)));
        List<String> deltas = new ArrayList<>();
        List<String> phases = new ArrayList<>();
        Reply reply = new OllamaChatProvider(http, "http://127.0.0.1:11434").stream(
                List.of(new ChatTurn("user", "Hey")),
                "qwen3.5:9b",
                "system",
                new CancelToken(),
                ReasoningMode.ON,
                deltas::add,
                () -> phases.add("thinking"));
        assertEquals(List.of("thinking"), phases);
        assertEquals(List.of("Hello"), deltas);
        assertEquals("Hello", reply.text());
        assertFalse(reply.text().contains(TRACE));
        assertTrue(reply.timings().reasoned());
        assertEquals(817, reply.timings().generatedTokens());
        assertEquals(817, reply.usage().completionTokens());
        assertTrue(reply.timings().firstVisibleMs() >= 0);
        assertEquals("on", reply.reasoning().applied());
        assertTrue(http.bodies.stream().noneMatch(body -> body.contains(TRACE)));
    }

    @Test
    void offModeReportsWhenTheModelReasonsAnyway() {
        RecordingHttp http = http(show(optionalShow()), new ModelHttp.Response(200, """
                {"message":{"thinking":"%s","content":""},"done":false}
                {"message":{"content":"Hi"},"done":true,"eval_count":40,"eval_duration":1000000000}
                """.formatted(TRACE)));
        Reply reply = new OllamaChatProvider(http, "http://127.0.0.1:11434").stream(
                List.of(new ChatTurn("user", "Hey")), "qwen3.5:9b", "system", new CancelToken(),
                ReasoningMode.OFF, ignored -> {
                }, () -> {
                });
        assertEquals("lowest", reply.reasoning().applied());
        assertEquals(ThinkingSupport.KEPT_REASONING, reply.reasoning().notice());
        assertFalse(reply.reasoning().notice().contains(TRACE));
        assertTrue(reply.timings().reasoned());
    }

    @Test
    void cancellationDuringReasoningDropsTheRestOfTheStream() {
        RecordingHttp http = http(show(optionalShow()), new ModelHttp.Response(200, """
                {"message":{"thinking":"%s","content":""},"done":false}
                {"message":{"content":"Visible"},"done":true,"eval_count":4,"eval_duration":1000000}
                """.formatted(TRACE)));
        CancelToken cancel = new CancelToken();
        List<String> deltas = new ArrayList<>();
        ConversationException error = assertThrows(ConversationException.class, () ->
                new OllamaChatProvider(http, "http://127.0.0.1:11434").stream(
                        List.of(new ChatTurn("user", "Hey")),
                        "qwen3.5:9b",
                        "system",
                        cancel,
                        ReasoningMode.ON,
                        deltas::add,
                        cancel::cancel));
        assertEquals("cancelled", error.code());
        assertTrue(deltas.isEmpty());
        assertFalse(error.detail().contains(TRACE));
    }

    @Test
    void capabilityLookupIsCachedAcrossCatalogRequests() {
        ModelHttp.Response tags = new ModelHttp.Response(200, "{\"models\":[{\"name\":\"qwen3.5:9b\"},{\"name\":\"llama3.2:3b\"}]}");
        RecordingHttp http = http(
                tags,
                show(optionalShow()),
                show("{\"capabilities\":[\"completion\"],\"thinking\":{\"values\":[false],\"default\":false}}"),
                tags);
        OllamaChatProvider provider = new OllamaChatProvider(http, "http://127.0.0.1:11434");
        List<ModelChoice> first = provider.describe().models();
        int shows = http.paths.size();
        List<ModelChoice> second = provider.describe().models();
        assertEquals("optional", first.get(0).reasoning());
        assertEquals("unsupported", first.get(1).reasoning());
        assertEquals(first, second);
        assertEquals(shows + 1, http.paths.size());
        assertEquals("/api/tags", http.paths.get(http.paths.size() - 1));
    }

    @Test
    void enablingThinkingOnAModelThatRejectsItIsReportedWithoutTheResponseBody() {
        RecordingHttp http = http(new ModelHttp.Response(404, "{\"error\":\"missing\"}"),
                new ModelHttp.Response(400, "{\"error\":\"" + TRACE + " does not support thinking\"}"));
        ConversationException error = assertThrows(ConversationException.class, () ->
                new OllamaChatProvider(http, "http://127.0.0.1:11434").stream(
                        List.of(new ChatTurn("user", "Hey")),
                        "plain",
                        "system",
                        new CancelToken(),
                        ReasoningMode.ON,
                        ignored -> {
                        },
                        () -> {
                        }));
        assertEquals("That model does not support reasoning.", error.detail());
        assertFalse(error.detail().contains(TRACE));
    }

    @Test
    void disablingThinkingOnAModelThatRejectsItIsReportedWithoutRetrying() {
        RecordingHttp http = http(new ModelHttp.Response(404, "{\"error\":\"missing\"}"),
                new ModelHttp.Response(400, "{\"error\":\"" + TRACE + " cannot disable thinking\"}"));
        ConversationException error = assertThrows(ConversationException.class, () ->
                new OllamaChatProvider(http, "http://127.0.0.1:11434").stream(
                        List.of(new ChatTurn("user", "Hey")),
                        "plain",
                        "system",
                        new CancelToken(),
                        ReasoningMode.OFF,
                        ignored -> {
                        },
                        () -> {
                        }));
        assertEquals("This model cannot turn reasoning off.", error.detail());
        assertFalse(error.detail().contains(TRACE));
        assertEquals(1, http.bodies.stream().filter(body -> body.contains("\"think\":false")).count());
        assertFalse(http.bodies.stream().anyMatch(body -> body.contains("\"think\":true")));
    }

    private static String optionalShow() {
        return """
                {"capabilities":["completion","thinking"],"thinking":{"values":[false,true],"default":true}}
                """;
    }

    private static ModelHttp.Response show(String body) {
        return new ModelHttp.Response(200, body);
    }

    private static ModelHttp.Response chat(String text, int prompt, int generated, boolean thinking) {
        String hidden = thinking ? ",\"thinking\":\"" + TRACE + "\"" : "";
        return new ModelHttp.Response(200, """
                {"message":{"content":"%s"%s},"done":false}
                {"done":true,"load_duration":5000000,"prompt_eval_count":%d,"prompt_eval_duration":69000000,"eval_count":%d,"eval_duration":160000000,"total_duration":236000000}
                """.formatted(text, hidden, prompt, generated));
    }

    private static String chatBody(RecordingHttp http) {
        return http.bodies.stream().filter(body -> body.contains("\"messages\"")).reduce((first, second) -> second).orElseThrow();
    }

    private static RecordingHttp http(ModelHttp.Response... responses) {
        RecordingHttp http = new RecordingHttp();
        for (ModelHttp.Response response : responses) {
            http.script.add(response);
        }
        return http;
    }

    private static final class RecordingHttp implements ModelHttp {
        private final List<String> paths = new ArrayList<>();
        private final List<String> bodies = new ArrayList<>();
        private final Queue<Response> script = new ArrayDeque<>();
        private Response next = new Response(200, "{}");
        private ConversationException failure;

        @Override
        public Response exchange(Request request, CancelToken cancel) {
            paths.add(request.uri().getPath());
            bodies.add(request.body() == null ? "" : request.body());
            if (failure != null) {
                ConversationException pending = failure;
                failure = null;
                throw pending;
            }
            if (!script.isEmpty()) {
                return script.remove();
            }
            return next;
        }
    }
}
