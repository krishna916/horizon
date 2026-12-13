package com.krishnamurti.horizon.note.application;

/** Safe failure for an attachment that cannot be previewed. */
public final class NoteAttachmentPreviewException extends RuntimeException {

    public enum Reason {
        PREVIEW_FORMAT_UNSUPPORTED,
        PREVIEW_SIZE_LIMIT_EXCEEDED
    }

    private static final String GENERIC_MESSAGE = "Attachment preview unavailable.";

    private final Reason reason;

    NoteAttachmentPreviewException(Reason reason) {
        super(GENERIC_MESSAGE);
        this.reason = java.util.Objects.requireNonNull(reason, "reason must not be null");
    }

    public Reason reason() {
        return reason;
    }
}
