package com.krishnamurti.horizon.note.web;

import java.util.List;

public record NoteUploadPolicyResponse(long maxFileSizeBytes, List<String> supportedFormats) {
    public NoteUploadPolicyResponse {
        supportedFormats = List.copyOf(supportedFormats);
    }
}
