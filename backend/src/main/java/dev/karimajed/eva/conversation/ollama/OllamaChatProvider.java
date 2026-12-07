package dev.karimajed.eva.conversation.ollama;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import dev.karimajed.eva.conversation.CancelToken;
import dev.karimajed.eva.conversation.ChatProvider;
import dev.karimajed.eva.conversation.ConversationException;
import dev.karimajed.eva.conversation.ConversationModels.ChatTurn;
import dev.karimajed.eva.conversation.ConversationModels.ModelChoice;
import dev.karimajed.eva.conversation.ConversationModels.ProviderId;
import dev.karimajed.eva.conversation.ConversationModels.ProviderStatus;
import dev.karimajed.eva.conversation.ConversationModels.ReasoningNote;
import dev.karimajed.eva.conversation.ConversationModels.Reply;
import dev.karimajed.eva.conversation.ConversationModels.TurnTimings;
import dev.karimajed.eva.conversation.ConversationModels.Usage;
import dev.karimajed.eva.conversation.ModelHttp;
import dev.karimajed.eva.conversation.ReasoningMode;
import java.net.URI;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class OllamaChatProvider implements ChatProvider {

    static final Duration DISCOVERY_TIMEOUT = Duration.ofMillis(800);
    static final Duration CHAT_TIMEOUT = Duration.ofSeconds(90);
    private static final long KNOWN_TTL_NANOS = Duration.ofMinutes(10).toNanos();
    private static final long UNKNOWN_TTL_NANOS = Duration.ofSeconds(30).toNanos();

    private final ModelHttp http;
    private final ObjectMapper json = new ObjectMapper();
    private final URI base;
    private final ConcurrentHashMap<String, CacheEntry> thinkingCache = new ConcurrentHashMap<>();

    private record CacheEntry(ThinkingSupport.Control control, long expiresAt) {
    }

    public OllamaChatProvider(ModelHttp http, @Value("${EVA_OLLAMA_BASE_URL:http://127.0.0.1:11434}") String baseUrl) {
        this.http = http;
        this.base = requireLoopback(baseUrl);
    }

    @Override
    public ProviderId id() {
        return ProviderId.OLLAMA;
    }

    @Override
    public ProviderStatus describe() {
        try {
            ModelHttp.Response response = http.exchange(new ModelHttp.Request(
                    "GET",
                    base.resolve("/api/tags"),
                    null,
                    DISCOVERY_TIMEOUT,
                    Map.of()), new CancelToken());
            if (response.status() != 200) {
                return status(false, "Ollama answered with an unexpected status.", List.of());
            }
            List<ModelChoice> named = modelNames(json.readTree(response.body()));
            if (named.isEmpty()) {
                return status(true, "Ollama is running and has no installed models. EVA will not download one.", List.of());
            }
            List<ModelChoice> models = new ArrayList<>();
            for (ModelChoice model : named) {
                ThinkingSupport.Control control = controlFor(model.id());
                models.add(new ModelChoice(model.id(), model.label(), control.kind().wire()));
            }
            return status(true, "Local models stay on this machine.", models);
        } catch (ConversationException exception) {
            return status(false, "Ollama is not running at " + base + ". EVA will not download a model.", List.of());
        } catch (Exception exception) {
            return status(false, "Ollama is not running at " + base + ". EVA will not download a model.", List.of());
        }
    }

    @Override
    public Reply stream(List<ChatTurn> history, String model, String systemPrompt, CancelToken cancel, Consumer<String> onDelta) {
        return stream(history, model, systemPrompt, cancel, ReasoningMode.OFF, onDelta, () -> {
        });
    }

    @Override
    public Reply stream(
            List<ChatTurn> history,
            String model,
            String systemPrompt,
            CancelToken cancel,
            ReasoningMode reasoning,
            Consumer<String> onDelta,
            Runnable onThinking) {
        ThinkingSupport.Decision decision = ThinkingSupport.decide(reasoning, controlFor(model));
        ObjectNode body = requestBody(json, model, history, systemPrompt, true, decision.think());
        AtomicInteger status = new AtomicInteger(-1);
        AtomicBoolean finished = new AtomicBoolean();
        AtomicBoolean reasoned = new AtomicBoolean();
        AtomicBoolean signaled = new AtomicBoolean();
        AtomicLong firstVisible = new AtomicLong(-1);
        AtomicReference<Usage> usage = new AtomicReference<>();
        AtomicReference<TurnTimings> timings = new AtomicReference<>();
        StringBuilder text = new StringBuilder();
        long started = System.nanoTime();
        http.stream(new ModelHttp.Request(
                "POST",
                base.resolve("/api/chat"),
                body.toString(),
                CHAT_TIMEOUT,
                Map.of()), cancel, new ModelHttp.StreamConsumer() {
                    @Override
                    public void status(int code) {
                        status.set(code);
                    }

                    @Override
                    public void line(String line) {
                        if (cancel.isCancelled()) {
                            throw new ConversationException("cancelled", 409, "The reply was cancelled.");
                        }
                        if (finished.get()) {
                            return;
                        }
                        JsonNode root;
                        try {
                            root = json.readTree(line);
                        } catch (Exception exception) {
                            throw new ConversationException("provider-error", 502, "Ollama returned a response EVA could not read.");
                        }
                        String hidden = root.path("message").path("thinking").asText("");
                        String piece = root.path("message").path("content").asText("");
                        if (!hidden.isEmpty()) {
                            reasoned.set(true);
                            if (firstVisible.get() < 0 && signaled.compareAndSet(false, true) && onThinking != null) {
                                onThinking.run();
                            }
                        }
                        if (!piece.isEmpty()) {
                            firstVisible.compareAndSet(-1, Math.round((System.nanoTime() - started) / 1_000_000d));
                            text.append(piece);
                            onDelta.accept(piece);
                        }
                        if (root.path("done").asBoolean(false)) {
                            usage.set(usageOf(root));
                            Long visible = firstVisible.get() < 0 ? null : firstVisible.get();
                            timings.set(timingsOf(root, visible, reasoned.get()));
                            finished.set(true);
                        }
                    }
                });
        if (cancel.isCancelled()) {
            throw new ConversationException("cancelled", 409, "The reply was cancelled.");
        }
        if (status.get() == 404) {
            throw new ConversationException("model-missing", 404, "That model is not installed in local Ollama. EVA will not download it.");
        }
        if (status.get() == 400 && decision.think() != null && decision.think().isBoolean()) {
            if (decision.think().booleanValue()) {
                throw new ConversationException("provider-error", 502, "That model does not support reasoning.");
            }
            throw new ConversationException("provider-error", 502, "This model cannot turn reasoning off.");
        }
        if (status.get() != 200) {
            throw new ConversationException("provider-error", 502, "Ollama rejected the request.");
        }
        if (!finished.get()) {
            throw new ConversationException("provider-error", 502, "Ollama closed the reply before it finished.");
        }
        String reply = text.toString().strip();
        if (reply.isEmpty()) {
            throw new ConversationException("provider-error", 502, "Ollama returned an empty reply.");
        }
        boolean includedReasoning = timings.get() != null && timings.get().reasoned();
        return new Reply(ProviderId.OLLAMA.wire(), model, reply, usage.get(), timings.get(), note(decision, includedReasoning));
    }

    static ObjectNode requestBody(
            ObjectMapper json,
            String model,
            List<ChatTurn> history,
            String systemPrompt,
            boolean stream,
            JsonNode think) {
        ObjectNode body = json.createObjectNode();
        body.put("model", model);
        body.put("stream", stream);
        if (think != null && !think.isNull()) {
            body.set("think", think);
        }
        ArrayNode messages = body.putArray("messages");
        messages.addObject().put("role", "system").put("content", systemPrompt);
        if (history != null) {
            for (ChatTurn turn : history) {
                messages.addObject().put("role", turn.role()).put("content", turn.text());
            }
        }
        return body;
    }

    private ThinkingSupport.Control controlFor(String model) {
        long now = System.nanoTime();
        CacheEntry cached = thinkingCache.get(model);
        if (cached != null && cached.expiresAt() > now) {
            return cached.control();
        }
        ThinkingSupport.Control control = fetchControl(model);
        long ttl = control.kind() == ThinkingSupport.Kind.UNKNOWN ? UNKNOWN_TTL_NANOS : KNOWN_TTL_NANOS;
        thinkingCache.put(model, new CacheEntry(control, now + ttl));
        return control;
    }

    private ThinkingSupport.Control fetchControl(String model) {
        try {
            ModelHttp.Response response = http.exchange(new ModelHttp.Request(
                    "POST",
                    base.resolve("/api/show"),
                    json.createObjectNode().put("model", model).toString(),
                    DISCOVERY_TIMEOUT,
                    Map.of()), new CancelToken());
            if (response.status() != 200 || response.body() == null || response.body().isBlank()) {
                return ThinkingSupport.Control.unknown();
            }
            return ThinkingSupport.parse(json.readTree(response.body()));
        } catch (RuntimeException exception) {
            return ThinkingSupport.Control.unknown();
        } catch (Exception exception) {
            return ThinkingSupport.Control.unknown();
        }
    }

    private static ReasoningNote note(ThinkingSupport.Decision decision, boolean reasoned) {
        if (reasoned && "off".equals(decision.applied())) {
            return new ReasoningNote(decision.requested(), "lowest", ThinkingSupport.KEPT_REASONING);
        }
        return new ReasoningNote(decision.requested(), decision.applied(), decision.notice());
    }

    private static TurnTimings timingsOf(JsonNode root, Long firstVisibleMs, boolean reasoned) {
        Integer prompt = root.has("prompt_eval_count") ? root.path("prompt_eval_count").asInt() : null;
        Integer generated = root.has("eval_count") ? root.path("eval_count").asInt() : null;
        Long generation = nanos(root, "eval_duration");
        Double perSecond = null;
        if (generated != null && root.has("eval_duration") && root.path("eval_duration").asDouble() > 0) {
            double seconds = root.path("eval_duration").asDouble() / 1_000_000_000d;
            perSecond = Math.round((generated / seconds) * 100d) / 100d;
        }
        return new TurnTimings(
                nanos(root, "load_duration"),
                prompt,
                nanos(root, "prompt_eval_duration"),
                firstVisibleMs,
                generated,
                generation,
                perSecond,
                nanos(root, "total_duration"),
                reasoned);
    }

    private static Long nanos(JsonNode root, String field) {
        JsonNode value = root.get(field);
        if (value == null || !value.isNumber()) {
            return null;
        }
        return Math.round(value.asDouble() / 1_000_000d);
    }

    static List<ModelChoice> modelNames(JsonNode root) {
        List<ModelChoice> models = new ArrayList<>();
        for (JsonNode model : root.path("models")) {
            String name = model.path("name").asText("").strip();
            if (!name.isEmpty() && name.length() <= 80) {
                models.add(new ModelChoice(name, name));
            }
        }
        return List.copyOf(models);
    }

    private static Usage usageOf(JsonNode root) {
        if (!root.has("prompt_eval_count") && !root.has("eval_count")) {
            return null;
        }
        int prompt = root.path("prompt_eval_count").asInt(0);
        int completion = root.path("eval_count").asInt(0);
        return new Usage(prompt, completion, null);
    }

    private static ProviderStatus status(boolean reachable, String detail, List<ModelChoice> models) {
        return new ProviderStatus("ollama", "Ollama", true, reachable, true, detail, models);
    }

    static URI requireLoopback(String baseUrl) {
        URI uri;
        try {
            uri = URI.create(baseUrl == null ? "" : baseUrl.trim());
        } catch (IllegalArgumentException exception) {
            throw new IllegalStateException("EVA_OLLAMA_BASE_URL must be a loopback HTTP address.");
        }
        String host = uri.getHost() == null ? "" : uri.getHost();
        boolean loopback = "127.0.0.1".equals(host) || "localhost".equalsIgnoreCase(host) || "::1".equals(host);
        if (!"http".equalsIgnoreCase(uri.getScheme()) || !loopback || uri.getUserInfo() != null) {
            throw new IllegalStateException("EVA_OLLAMA_BASE_URL must be a loopback HTTP address.");
        }
        if (!uri.getPath().isEmpty() && !"/".equals(uri.getPath())) {
            throw new IllegalStateException("EVA_OLLAMA_BASE_URL must not include a path.");
        }
        String text = uri.toString();
        if (text.endsWith("/")) {
            return uri;
        }
        return URI.create(text + "/");
    }
}
