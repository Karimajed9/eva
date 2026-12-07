package dev.karimajed.eva.conversation;

import java.util.List;

public final class ConversationModels {

    private ConversationModels() {
    }

    public enum ProviderId {
        OLLAMA("ollama"),
        OPENAI("openai");

        private final String wire;

        ProviderId(String wire) {
            this.wire = wire;
        }

        public String wire() {
            return wire;
        }

        public static ProviderId fromWire(String value) {
            for (ProviderId id : values()) {
                if (id.wire.equals(value)) {
                    return id;
                }
            }
            return null;
        }
    }

    public record ChatTurn(String role, String text, String status) {

        public static final String COMPLETE = "complete";
        public static final String STOPPED = "stopped";

        public ChatTurn {
            if (!COMPLETE.equals(status) && !STOPPED.equals(status)) {
                throw new IllegalArgumentException("A turn status must be complete or stopped.");
            }
        }

        public ChatTurn(String role, String text) {
            this(role, text, COMPLETE);
        }

        public boolean stopped() {
            return STOPPED.equals(status);
        }
    }

    public record ModelChoice(String id, String label, String reasoning) {
        public ModelChoice(String id, String label) {
            this(id, label, "unsupported");
        }
    }

    public record Usage(int promptTokens, int completionTokens, Double estimatedUsd) {
    }

    /**
     * Ollama timings. {@code generatedTokens} counts every generated token the
     * provider reported, including hidden reasoning when {@code reasoned} is true.
     */
    public record TurnTimings(
            Long loadMs,
            Integer promptTokens,
            Long promptEvalMs,
            Long firstVisibleMs,
            Integer generatedTokens,
            Long generationMs,
            Double tokensPerSecond,
            Long totalMs,
            boolean reasoned) {
    }

    public record ReasoningNote(String requested, String applied, String notice) {
    }

    public record ProviderStatus(
            String id,
            String label,
            boolean local,
            boolean reachable,
            boolean configured,
            String detail,
            List<ModelChoice> models) {
    }

    public record Reply(
            String provider,
            String model,
            String text,
            Usage usage,
            TurnTimings timings,
            ReasoningNote reasoning) {
        public Reply(String provider, String model, String text, Usage usage) {
            this(provider, model, text, usage, null, null);
        }
    }

    public record SendCommand(String provider, String model, boolean cloudEnabled, String text, String reasoning) {
        public SendCommand(String provider, String model, boolean cloudEnabled, String text) {
            this(provider, model, cloudEnabled, text, "off");
        }
    }
}
