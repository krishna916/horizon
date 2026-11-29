package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.file.api.model.FileFormat;
import java.time.Instant;
import java.util.UUID;

/** Validated metadata for one live Note attachment. */
public record NoteAttachmentResponse(
        UUID fileId,
        String originalFilename,
        FileFormat format,
        long sizeBytes,
        Instant attachedAt) {}
