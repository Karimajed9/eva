package dev.karimajed.eva.conversation.ollama;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.BooleanNode;
import com.fasterxml.jackson.databind.node.TextNode;
import dev.karimajed.eva.conversation.ReasoningMode;
import java.util.regex.Pattern;

/**
 * Reads Ollama's {@code /api/show} thinking metadata and decides the top-level
 * {@code think} field. The field is omitted only for model default, or when
 * enabling thinking would be rejected.
 */
final class ThinkingSupport {

    static final String KEPT_REASONING = "This model kept reasoning after EVA asked it to stop.";
    static final String CANNOT_DISABLE = "This model cannot turn reasoning off. EVA is using its lowest reasoning level.";
    static final String UNSUPPORTED = "This model does not support reasoning.";

    private static final Pattern LEVEL = Pattern.compile("[A-Za-z0-9_.:-]{1,40}");

    private ThinkingSupport() {
    }

    enum Kind {
        OPTIONAL("optional"),
        REQUIRED("required"),
        UNSUPPORTED("unsupported"),
        UNKNOWN("unknown");

        private final String wire;

        Kind(String wire) {
            this.wire = wire;
        }

        String wire() {
            return wire;
        }
    }

    record Control(Kind kind, String lowest, String highest) {
        static Control unknown() {
            return new Control(Kind.UNKNOWN, null, null);
        }

        Control(Kind kind, String lowest) {
            this(kind, lowest, null);
        }
    }

    record Decision(JsonNode think, String requested, String applied, String notice) {
    }

    static Control parse(JsonNode root) {
        if (root == null || root.isNull() || !root.isObject()) {
            return Control.unknown();
        }
        boolean listed = false;
        boolean thinkingCapability = false;
        JsonNode capabilities = root.get("capabilities");
        if (capabilities != null && capabilities.isArray()) {
            listed = true;
            for (JsonNode capability : capabilities) {
                if ("thinking".equals(capability.asText(""))) {
                    thinkingCapability = true;
                }
            }
        }
        JsonNode thinking = root.get("thinking");
        if (thinking == null || thinking.isNull() || !thinking.isObject()) {
            if (listed && !thinkingCapability) {
                return new Control(Kind.UNSUPPORTED, null);
            }
            if (thinkingCapability) {
                return new Control(Kind.OPTIONAL, null);
            }
            return Control.unknown();
        }
        JsonNode values = thinking.get("values");
        if (values == null || !values.isArray() || values.isEmpty()) {
            return thinkingCapability ? new Control(Kind.OPTIONAL, null) : Control.unknown();
        }
        boolean hasFalse = false;
        boolean hasTrue = false;
        String lowest = null;
        String highest = null;
        boolean recognized = false;
        for (JsonNode value : values) {
            Boolean bool = bool(value);
            if (bool != null) {
                recognized = true;
                if (bool) {
                    hasTrue = true;
                } else {
                    hasFalse = true;
                }
                continue;
            }
            if (value.isTextual()) {
                String level = value.asText("").strip();
                if (!LEVEL.matcher(level).matches() || "true".equals(level) || "false".equals(level)) {
                    continue;
                }
                recognized = true;
                if (lowest == null) {
                    lowest = level;
                }
                highest = level;
            }
        }
        if (!recognized) {
            return thinkingCapability ? new Control(Kind.OPTIONAL, null) : Control.unknown();
        }
        if (hasFalse && !hasTrue && lowest == null) {
            return new Control(Kind.UNSUPPORTED, null);
        }
        if (hasFalse) {
            return new Control(Kind.OPTIONAL, null);
        }
        if (lowest == null && hasTrue) {
            lowest = "true";
            highest = "true";
        }
        if (highest == null) {
            highest = lowest;
        }
        return new Control(Kind.REQUIRED, lowest, highest);
    }

    static Decision decide(ReasoningMode mode, Control control) {
        ReasoningMode selected = mode == null ? ReasoningMode.OFF : mode;
        String requested = selected.wire();
        Kind kind = control == null ? Kind.UNKNOWN : control.kind();
        if (kind == Kind.UNSUPPORTED) {
            if (selected == ReasoningMode.ON) {
                return new Decision(null, requested, ReasoningMode.MODEL_DEFAULT.wire(), UNSUPPORTED);
            }
            if (selected == ReasoningMode.MODEL_DEFAULT) {
                return new Decision(null, requested, ReasoningMode.MODEL_DEFAULT.wire(), null);
            }
            return new Decision(BooleanNode.valueOf(false), requested, ReasoningMode.OFF.wire(), null);
        }
        if (kind == Kind.REQUIRED && selected == ReasoningMode.OFF) {
            JsonNode think = control.lowest() == null || "true".equals(control.lowest())
                    ? BooleanNode.valueOf(true)
                    : TextNode.valueOf(control.lowest());
            return new Decision(think, requested, "lowest", CANNOT_DISABLE);
        }
        if (kind == Kind.REQUIRED && selected == ReasoningMode.ON) {
            String highest = control.highest();
            JsonNode think = highest == null || "true".equals(highest)
                    ? BooleanNode.valueOf(true)
                    : TextNode.valueOf(highest);
            return new Decision(think, requested, ReasoningMode.ON.wire(), null);
        }
        if (selected == ReasoningMode.MODEL_DEFAULT) {
            return new Decision(null, requested, ReasoningMode.MODEL_DEFAULT.wire(), null);
        }
        if (selected == ReasoningMode.ON) {
            return new Decision(BooleanNode.valueOf(true), requested, ReasoningMode.ON.wire(), null);
        }
        return new Decision(BooleanNode.valueOf(false), requested, ReasoningMode.OFF.wire(), null);
    }

    private static Boolean bool(JsonNode value) {
        if (value == null) {
            return null;
        }
        if (value.isBoolean()) {
            return value.booleanValue();
        }
        if (value.isTextual()) {
            if ("true".equals(value.asText())) {
                return true;
            }
            if ("false".equals(value.asText())) {
                return false;
            }
        }
        return null;
    }
}
