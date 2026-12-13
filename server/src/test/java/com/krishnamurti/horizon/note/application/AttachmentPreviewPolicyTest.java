package com.krishnamurti.horizon.note.application;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.file.api.model.FileMetadata;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

class AttachmentPreviewPolicyTest {

    private static final long IMAGE_AND_PDF_LIMIT = 20_971_520L;
    private static final long MARKDOWN_LIMIT = 1_048_576L;
    private static final long MERMAID_LIMIT = 200_000L;
    private static final String GENERIC_FAILURE_MESSAGE = "Attachment preview unavailable.";

    @ParameterizedTest(name = "{0} is previewable through its inclusive byte limit")
    @MethodSource("supportedFormatLimits")
    void supportsOnlyApprovedFormatsAtInclusiveByteLimit(FileFormat format, long limit) {
        assertEquals(limit, AttachmentPreviewPolicy.maxBytes(format));
        assertDoesNotThrow(
                () -> AttachmentPreviewPolicy.requirePreviewable(metadata(format, limit)));
    }

    @ParameterizedTest(name = "{0} is rejected at one byte over its preview limit")
    @MethodSource("supportedFormatLimits")
    void rejectsTheFirstByteOverThePreviewLimit(FileFormat format, long limit) {
        NoteAttachmentPreviewException failure =
                assertThrows(
                        NoteAttachmentPreviewException.class,
                        () ->
                                AttachmentPreviewPolicy.requirePreviewable(
                                        metadata(format, limit + 1)));

        assertFailure(failure, NoteAttachmentPreviewException.Reason.PREVIEW_SIZE_LIMIT_EXCEEDED);
    }

    @ParameterizedTest(name = "{0} remains download-only")
    @MethodSource("downloadOnlyFormats")
    void rejectsDownloadOnlyFormatsWithTypedUnsupportedReason(FileFormat format) {
        NoteAttachmentPreviewException maxBytesFailure =
                assertThrows(
                        NoteAttachmentPreviewException.class,
                        () -> AttachmentPreviewPolicy.maxBytes(format));
        NoteAttachmentPreviewException metadataFailure =
                assertThrows(
                        NoteAttachmentPreviewException.class,
                        () -> AttachmentPreviewPolicy.requirePreviewable(metadata(format, 1)));

        assertFailure(
                maxBytesFailure, NoteAttachmentPreviewException.Reason.PREVIEW_FORMAT_UNSUPPORTED);
        assertFailure(
                metadataFailure, NoteAttachmentPreviewException.Reason.PREVIEW_FORMAT_UNSUPPORTED);
    }

    @ParameterizedTest(name = "{0} may have a one-byte verified original")
    @MethodSource("supportedFormatLimits")
    void acceptsOneByteForEveryPreviewableFormat(FileFormat format, long limit) {
        assertEquals(limit, AttachmentPreviewPolicy.maxBytes(format));
        assertDoesNotThrow(() -> AttachmentPreviewPolicy.requirePreviewable(metadata(format, 1)));
    }

    @Test
    void treatsMissingFormatAsUnsupported() {
        NoteAttachmentPreviewException failure =
                assertThrows(
                        NoteAttachmentPreviewException.class,
                        () -> AttachmentPreviewPolicy.maxBytes(null));

        assertFailure(failure, NoteAttachmentPreviewException.Reason.PREVIEW_FORMAT_UNSUPPORTED);
    }

    private static Stream<Arguments> supportedFormatLimits() {
        return Stream.of(
                Arguments.of(FileFormat.JPEG, IMAGE_AND_PDF_LIMIT),
                Arguments.of(FileFormat.PNG, IMAGE_AND_PDF_LIMIT),
                Arguments.of(FileFormat.WEBP, IMAGE_AND_PDF_LIMIT),
                Arguments.of(FileFormat.GIF, IMAGE_AND_PDF_LIMIT),
                Arguments.of(FileFormat.PDF, IMAGE_AND_PDF_LIMIT),
                Arguments.of(FileFormat.MD, MARKDOWN_LIMIT),
                Arguments.of(FileFormat.MERMAID, MERMAID_LIMIT));
    }

    private static Stream<FileFormat> downloadOnlyFormats() {
        return Stream.of(
                FileFormat.DOCX, FileFormat.XLSX, FileFormat.PPTX, FileFormat.TXT, FileFormat.CSV);
    }

    private static FileMetadata metadata(FileFormat format, long sizeBytes) {
        return new FileMetadata(
                "private-file-name",
                "application/private-test-type",
                format,
                sizeBytes,
                "private-digest");
    }

    private static void assertFailure(
            NoteAttachmentPreviewException failure, NoteAttachmentPreviewException.Reason reason) {
        assertEquals(reason, failure.reason());
        assertEquals(GENERIC_FAILURE_MESSAGE, failure.getMessage());
    }
}
