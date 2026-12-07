package dev.karimajed.eva.conversation;

public enum ReasoningMode {
    OFF("off"),
    ON("on"),
    MODEL_DEFAULT("default");

    private final String wire;

    ReasoningMode(String wire) {
        this.wire = wire;
    }

    public String wire() {
        return wire;
    }

    /**
     * @return off when the field was omitted, or null when the value is not a mode
     */
    public static ReasoningMode fromWire(String value) {
        if (value == null || value.isBlank()) {
            return OFF;
        }
        for (ReasoningMode mode : values()) {
            if (mode.wire.equals(value)) {
                return mode;
            }
        }
        return null;
    }
}
