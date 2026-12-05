package com.krishnamurti.horizon.note.application;

/** Safe failure for unavailable generated Note image thumbnails. */
public final class NoteImageThumbnailException extends RuntimeException {
    public enum Reason {
        UNAVAILABLE,
        SATURATED
    }

    private final Reason reason;

    NoteImageThumbnailException(Reason reason, String message) {
        super(message);
        this.reason = reason;
    }

    NoteImageThumbnailException(Reason reason, String message, Throwable cause) {
        super(message, cause);
        this.reason = reason;
    }

    public Reason reason() {
        return reason;
    }
}
