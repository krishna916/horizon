package com.krishnamurti.horizon.note.web;

import java.util.List;

/** Owner-scoped list of finalized, live regular Note attachments. */
public record NoteAttachmentListResponse(List<NoteAttachmentResponse> items) {

    public NoteAttachmentListResponse {
        items = List.copyOf(items);
    }
}
