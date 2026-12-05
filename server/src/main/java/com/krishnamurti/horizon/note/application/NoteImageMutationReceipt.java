package com.krishnamurti.horizon.note.application;

import java.util.Objects;
import java.util.UUID;

/** Durable proof of a committed image mutation request. */
public record NoteImageMutationReceipt(
        UUID operationId,
        Long noteId,
        String kind,
        String requestFingerprint,
        long committedVersion) {

    public NoteImageMutationReceipt {
        Objects.requireNonNull(operationId, "operationId must not be null");
        Objects.requireNonNull(noteId, "noteId must not be null");
        Objects.requireNonNull(kind, "kind must not be null");
        Objects.requireNonNull(requestFingerprint, "requestFingerprint must not be null");
        if (noteId <= 0) throw new IllegalArgumentException("noteId must be positive");
        if (committedVersion < 0)
            throw new IllegalArgumentException("committedVersion must not be negative");
    }
}
