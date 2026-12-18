package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.file.api.model.FileMetadata;
import java.util.Objects;

/** Note-local preview limits for verified attachment metadata. */
public final class AttachmentPreviewPolicy {

    private static final long IMAGE_AND_PDF_MAX_BYTES = 20_971_520L;
    private static final long MARKDOWN_MAX_BYTES = 1_048_576L;
    private static final long MERMAID_MAX_BYTES = 200_000L;

    private AttachmentPreviewPolicy() {}

    public static long maxBytes(FileFormat format) {
        if (format == null) {
            throw unsupportedFormat();
        }

        return switch (format) {
            case JPEG, PNG, WEBP, GIF, PDF -> IMAGE_AND_PDF_MAX_BYTES;
            case MD -> MARKDOWN_MAX_BYTES;
            case MERMAID -> MERMAID_MAX_BYTES;
            case DOCX, XLSX, PPTX, TXT, CSV -> throw unsupportedFormat();
        };
    }

    public static void requirePreviewable(FileMetadata metadata) {
        Objects.requireNonNull(metadata, "metadata must not be null");
        long limit = maxBytes(metadata.validatedFormat());
        if (metadata.sizeBytes() > limit) {
            throw new NoteAttachmentPreviewException(
                    NoteAttachmentPreviewException.Reason.PREVIEW_SIZE_LIMIT_EXCEEDED);
        }
    }

    private static NoteAttachmentPreviewException unsupportedFormat() {
        return new NoteAttachmentPreviewException(
                NoteAttachmentPreviewException.Reason.PREVIEW_FORMAT_UNSUPPORTED);
    }
}
