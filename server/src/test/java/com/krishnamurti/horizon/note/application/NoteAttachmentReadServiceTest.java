package com.krishnamurti.horizon.note.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.model.FileContent;
import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.file.api.model.FileLifecycle;
import com.krishnamurti.horizon.file.api.model.FileMetadata;
import com.krishnamurti.horizon.file.api.model.FileReference;
import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.file.api.model.FileSnapshot;
import com.krishnamurti.horizon.file.api.query.InspectFileQuery;
import com.krishnamurti.horizon.file.api.query.ReadFileQuery;
import java.io.IOException;
import java.io.InputStream;
import java.time.Instant;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

@ExtendWith(MockitoExtension.class)
class NoteAttachmentReadServiceTest {

    private static final Long NOTE_ID = 42L;
    private static final UUID FILE_ID = UUID.fromString("00000000-0000-0000-0000-000000000042");
    private static final UUID OTHER_FILE_ID =
            UUID.fromString("00000000-0000-0000-0000-000000000043");
    private static final Instant ATTACHED_AT = Instant.parse("2026-12-13T12:00:00Z");
    private static final FileReference REFERENCE =
            new FileReference(FILE_ID, new FileScope(7L, "notes", "note-attachment-binding"));
    private static final NoteAttachmentTransactions.AttachmentAdmission ADMISSION =
            new NoteAttachmentTransactions.AttachmentAdmission(REFERENCE, ATTACHED_AT);

    @Mock private NoteAttachmentTransactions transactions;
    @Mock private NoteFileUploadService uploads;
    @Mock private FileService fileService;

    private NoteAttachmentService service;

    @BeforeEach
    void setUp() {
        service = new NoteAttachmentService(transactions, uploads, fileService);
    }

    @Test
    void initialOwnershipDenialStopsBothReadPurposesBeforeFileLookup() {
        when(transactions.authorizeLiveAttachment(NOTE_ID, FILE_ID))
                .thenThrow(new NoteNotFoundException(NOTE_ID));

        assertThat(
                        assertThrows(
                                NoteNotFoundException.class,
                                () -> service.openDownload(NOTE_ID, FILE_ID)))
                .isNotNull();
        assertThat(
                        assertThrows(
                                NoteNotFoundException.class,
                                () -> service.openPreview(NOTE_ID, FILE_ID)))
                .isNotNull();

        verify(transactions, times(2)).authorizeLiveAttachment(NOTE_ID, FILE_ID);
        verifyNoInteractions(fileService);
    }

    @ParameterizedTest(name = "{0} inspection is unavailable to the Note caller")
    @MethodSource("invalidSnapshots")
    void rejectsMissingOrMismatchedVerifiedFileSnapshots(
            String description, FileSnapshot snapshot) {
        when(transactions.authorizeLiveAttachment(NOTE_ID, FILE_ID)).thenReturn(ADMISSION);
        when(fileService.inspect(new InspectFileQuery(REFERENCE))).thenReturn(snapshot);

        FileOperationException failure =
                assertThrows(
                        FileOperationException.class, () -> service.openDownload(NOTE_ID, FILE_ID));

        assertThat(failure).as(description).isNotNull();
        assertNotFound(failure);
        verify(fileService, never()).openRead(any(ReadFileQuery.class));
        verify(transactions).authorizeLiveAttachment(NOTE_ID, FILE_ID);
    }

    @ParameterizedTest(name = "preview restriction {2} is reauthorized before it is disclosed")
    @MethodSource("previewRestrictions")
    void reauthorizesBeforeReturningTypedPreviewRestrictions(
            FileFormat format, long sizeBytes, NoteAttachmentPreviewException.Reason reason) {
        when(transactions.authorizeLiveAttachment(NOTE_ID, FILE_ID))
                .thenReturn(ADMISSION, ADMISSION);
        when(fileService.inspect(new InspectFileQuery(REFERENCE)))
                .thenReturn(snapshot(FILE_ID, FileLifecycle.CLAIMED, metadata(format, sizeBytes)));

        NoteAttachmentPreviewException failure =
                assertThrows(
                        NoteAttachmentPreviewException.class,
                        () -> service.openPreview(NOTE_ID, FILE_ID));

        assertThat(failure.reason()).isEqualTo(reason);
        InOrder order = inOrder(transactions, fileService);
        order.verify(transactions).authorizeLiveAttachment(NOTE_ID, FILE_ID);
        order.verify(fileService).inspect(new InspectFileQuery(REFERENCE));
        order.verify(transactions).authorizeLiveAttachment(NOTE_ID, FILE_ID);
        verify(fileService, never()).openRead(any(ReadFileQuery.class));
    }

    @ParameterizedTest(name = "policy rejection is hidden if the attachment admission changed: {0}")
    @MethodSource("changedAdmissions")
    void returnsNotFoundInsteadOfPreviewRestrictionWhenAdmissionChanged(
            String change, NoteAttachmentTransactions.AttachmentAdmission currentAdmission) {
        when(transactions.authorizeLiveAttachment(NOTE_ID, FILE_ID))
                .thenReturn(ADMISSION, currentAdmission);
        when(fileService.inspect(new InspectFileQuery(REFERENCE)))
                .thenReturn(
                        snapshot(
                                FILE_ID,
                                FileLifecycle.CLAIMED,
                                metadata(FileFormat.PDF, 20_971_521)));

        FileOperationException failure =
                assertThrows(
                        FileOperationException.class, () -> service.openPreview(NOTE_ID, FILE_ID));

        assertThat(failure).as(change).isNotNull();
        assertNotFound(failure);
        verify(fileService, never()).openRead(any(ReadFileQuery.class));
        InOrder order = inOrder(transactions, fileService);
        order.verify(transactions).authorizeLiveAttachment(NOTE_ID, FILE_ID);
        order.verify(fileService).inspect(new InspectFileQuery(REFERENCE));
        order.verify(transactions).authorizeLiveAttachment(NOTE_ID, FILE_ID);
    }

    @ParameterizedTest(name = "the shared read sequence returns content for {0}")
    @MethodSource("readPurposes")
    void returnsContentOnlyAfterPreOpenAndPostOpenAdmissionChecks(
            String purpose, boolean preview, FileFormat format, long sizeBytes) throws IOException {
        FileMetadata expectedMetadata = metadata(format, sizeBytes);
        InputStream stream = org.mockito.Mockito.mock(InputStream.class);
        FileContent content = new FileContent(expectedMetadata, stream);
        when(transactions.authorizeLiveAttachment(NOTE_ID, FILE_ID))
                .thenReturn(ADMISSION, ADMISSION, ADMISSION);
        when(fileService.inspect(new InspectFileQuery(REFERENCE)))
                .thenReturn(snapshot(FILE_ID, FileLifecycle.CLAIMED, expectedMetadata));
        when(fileService.openRead(new ReadFileQuery(REFERENCE))).thenReturn(content);

        FileContent returned =
                preview
                        ? service.openPreview(NOTE_ID, FILE_ID)
                        : service.openDownload(NOTE_ID, FILE_ID);

        assertThat(returned).as(purpose).isSameAs(content);
        verify(stream, never()).close();
        InOrder order = inOrder(transactions, fileService);
        order.verify(transactions).authorizeLiveAttachment(NOTE_ID, FILE_ID);
        order.verify(fileService).inspect(new InspectFileQuery(REFERENCE));
        order.verify(transactions).authorizeLiveAttachment(NOTE_ID, FILE_ID);
        order.verify(fileService).openRead(new ReadFileQuery(REFERENCE));
        order.verify(transactions).authorizeLiveAttachment(NOTE_ID, FILE_ID);
    }

    @ParameterizedTest(name = "pre-open admission changes deny {0}")
    @MethodSource("readPurposes")
    void doesNotOpenProviderContentWhenPreOpenAdmissionChanges(
            String purpose, boolean preview, FileFormat format, long sizeBytes) {
        FileMetadata expectedMetadata = metadata(format, sizeBytes);
        when(transactions.authorizeLiveAttachment(NOTE_ID, FILE_ID))
                .thenReturn(ADMISSION, changedAttachedAt());
        when(fileService.inspect(new InspectFileQuery(REFERENCE)))
                .thenReturn(snapshot(FILE_ID, FileLifecycle.CLAIMED, expectedMetadata));

        FileOperationException failure =
                assertThrows(FileOperationException.class, () -> read(preview));

        assertThat(failure).as(purpose).isNotNull();
        assertNotFound(failure);
        verify(fileService, never()).openRead(any(ReadFileQuery.class));
    }

    @Test
    void closesOpenedStreamOnMetadataMismatchAndPreservesSemanticFailureIfCloseThrows()
            throws IOException {
        FileMetadata inspected = metadata(FileFormat.PNG, 500);
        FileMetadata opened = metadata(FileFormat.PNG, 501);
        InputStream stream = org.mockito.Mockito.mock(InputStream.class);
        org.mockito.Mockito.doThrow(new IOException("provider close detail")).when(stream).close();
        when(transactions.authorizeLiveAttachment(NOTE_ID, FILE_ID))
                .thenReturn(ADMISSION, ADMISSION);
        when(fileService.inspect(new InspectFileQuery(REFERENCE)))
                .thenReturn(snapshot(FILE_ID, FileLifecycle.CLAIMED, inspected));
        when(fileService.openRead(new ReadFileQuery(REFERENCE)))
                .thenReturn(new FileContent(opened, stream));

        FileOperationException failure =
                assertThrows(
                        FileOperationException.class, () -> service.openDownload(NOTE_ID, FILE_ID));

        assertNotFound(failure);
        verify(stream, times(1)).close();
        verify(transactions, times(2)).authorizeLiveAttachment(NOTE_ID, FILE_ID);
    }

    @ParameterizedTest(name = "a changed final admission closes the stream: {0}")
    @MethodSource("changedAdmissions")
    void closesOpenedStreamWhenFinalAdmissionChanges(
            String change, NoteAttachmentTransactions.AttachmentAdmission currentAdmission)
            throws IOException {
        FileMetadata verified = metadata(FileFormat.PNG, 500);
        InputStream stream = org.mockito.Mockito.mock(InputStream.class);
        when(transactions.authorizeLiveAttachment(NOTE_ID, FILE_ID))
                .thenReturn(ADMISSION, ADMISSION, currentAdmission);
        when(fileService.inspect(new InspectFileQuery(REFERENCE)))
                .thenReturn(snapshot(FILE_ID, FileLifecycle.CLAIMED, verified));
        when(fileService.openRead(new ReadFileQuery(REFERENCE)))
                .thenReturn(new FileContent(verified, stream));

        FileOperationException failure =
                assertThrows(
                        FileOperationException.class, () -> service.openDownload(NOTE_ID, FILE_ID));

        assertThat(failure).as(change).isNotNull();
        assertNotFound(failure);
        verify(stream, times(1)).close();
    }

    @Test
    void closesOpenedStreamWhenFinalAuthorizationFailsEvenIfCleanupThrows() throws IOException {
        FileMetadata verified = metadata(FileFormat.PNG, 500);
        InputStream stream = org.mockito.Mockito.mock(InputStream.class);
        org.mockito.Mockito.doThrow(new IOException("provider close detail")).when(stream).close();
        when(transactions.authorizeLiveAttachment(NOTE_ID, FILE_ID))
                .thenReturn(ADMISSION, ADMISSION)
                .thenThrow(new NoteNotFoundException(NOTE_ID));
        when(fileService.inspect(new InspectFileQuery(REFERENCE)))
                .thenReturn(snapshot(FILE_ID, FileLifecycle.CLAIMED, verified));
        when(fileService.openRead(new ReadFileQuery(REFERENCE)))
                .thenReturn(new FileContent(verified, stream));

        assertThat(
                        assertThrows(
                                NoteNotFoundException.class,
                                () -> service.openDownload(NOTE_ID, FILE_ID)))
                .isNotNull();
        verify(stream, times(1)).close();
    }

    private FileContent read(boolean preview) {
        return preview
                ? service.openPreview(NOTE_ID, FILE_ID)
                : service.openDownload(NOTE_ID, FILE_ID);
    }

    private static void assertNotFound(FileOperationException failure) {
        assertThat(failure.reason())
                .isEqualTo(FileOperationException.Reason.NOT_FOUND_OR_FORBIDDEN);
    }

    private static Stream<Arguments> invalidSnapshots() {
        FileMetadata valid = metadata(FileFormat.PNG, 10);
        return Stream.of(
                Arguments.of("null snapshot", null),
                Arguments.of(
                        "wrong file ID", snapshot(OTHER_FILE_ID, FileLifecycle.CLAIMED, valid)),
                Arguments.of(
                        "unclaimed lifecycle", snapshot(FILE_ID, FileLifecycle.VERIFIED, valid)),
                Arguments.of("missing metadata", snapshot(FILE_ID, FileLifecycle.CLAIMED, null)),
                Arguments.of(
                        "missing filename",
                        snapshot(
                                FILE_ID,
                                FileLifecycle.CLAIMED,
                                new FileMetadata(null, "image/png", FileFormat.PNG, 10, "digest"))),
                Arguments.of(
                        "missing format",
                        snapshot(
                                FILE_ID,
                                FileLifecycle.CLAIMED,
                                new FileMetadata("image.png", "image/png", null, 10, "digest"))),
                Arguments.of(
                        "zero size",
                        snapshot(FILE_ID, FileLifecycle.CLAIMED, metadata(FileFormat.PNG, 0))),
                Arguments.of(
                        "negative size",
                        snapshot(FILE_ID, FileLifecycle.CLAIMED, metadata(FileFormat.PNG, -1))));
    }

    private static Stream<Arguments> previewRestrictions() {
        return Stream.of(
                Arguments.of(
                        FileFormat.PDF,
                        20_971_521L,
                        NoteAttachmentPreviewException.Reason.PREVIEW_SIZE_LIMIT_EXCEEDED),
                Arguments.of(
                        FileFormat.TXT,
                        1L,
                        NoteAttachmentPreviewException.Reason.PREVIEW_FORMAT_UNSUPPORTED));
    }

    private static Stream<Arguments> changedAdmissions() {
        FileReference differentReference = new FileReference(OTHER_FILE_ID, REFERENCE.scope());
        return Stream.of(
                Arguments.of("attached timestamp", changedAttachedAt()),
                Arguments.of(
                        "file reference",
                        new NoteAttachmentTransactions.AttachmentAdmission(
                                differentReference, ATTACHED_AT)));
    }

    private static Stream<Arguments> readPurposes() {
        return Stream.of(
                Arguments.of("preview", true, FileFormat.PNG, 500L),
                Arguments.of(
                        "large unsupported original download",
                        false,
                        FileFormat.DOCX,
                        50L * 1024 * 1024));
    }

    private static NoteAttachmentTransactions.AttachmentAdmission changedAttachedAt() {
        return new NoteAttachmentTransactions.AttachmentAdmission(
                REFERENCE, ATTACHED_AT.plusSeconds(1));
    }

    private static FileSnapshot snapshot(
            UUID fileId, FileLifecycle lifecycle, FileMetadata metadata) {
        Instant createdAt = Instant.parse("2026-12-01T12:00:00Z");
        return new FileSnapshot(
                fileId,
                lifecycle,
                metadata,
                createdAt,
                createdAt.plusSeconds(3600),
                createdAt.plusSeconds(1),
                null);
    }

    private static FileMetadata metadata(FileFormat format, long sizeBytes) {
        return new FileMetadata(
                "attachment.bin", "application/octet-stream", format, sizeBytes, "0".repeat(64));
    }
}
