package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.file.api.model.TransferDisposition;

public record NoteTransferResponse(
        TransferDisposition disposition, NoteUploadSnapshotResponse upload) {}
