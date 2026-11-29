package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.file.api.model.FileLifecycle;
import java.time.Instant;
import java.util.UUID;

public record NoteUploadSnapshotResponse(
        UUID fileId,
        FileLifecycle lifecycle,
        Instant expiresAt,
        Instant attachedAt,
        Instant removedAt) {}
