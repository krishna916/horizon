package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.FileCapabilities;
import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.file.api.model.FileSnapshot;
import com.krishnamurti.horizon.file.api.query.InspectFileQuery;
import com.krishnamurti.horizon.note.domain.NoteContentPolicy;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.note.web.NoteTransferResponse;
import com.krishnamurti.horizon.note.web.NoteUploadPolicyResponse;
import com.krishnamurti.horizon.note.web.NoteUploadSnapshotResponse;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import java.io.InputStream;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.http.InvalidMediaTypeException;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;

/** Inline image upload policy and fixed-role facade over the shared Note File staging flow. */
@Service
public class NoteInlineImageService {

    private static final Map<String, ImageFormat> IMAGE_FORMATS =
            Map.of(
                    "jpg", new ImageFormat(FileFormat.JPEG, "image/jpeg"),
                    "jpeg", new ImageFormat(FileFormat.JPEG, "image/jpeg"),
                    "png", new ImageFormat(FileFormat.PNG, "image/png"),
                    "webp", new ImageFormat(FileFormat.WEBP, "image/webp"),
                    "gif", new ImageFormat(FileFormat.GIF, "image/gif"));
    private static final Set<FileFormat> IMAGE_FILE_FORMATS =
            Set.of(FileFormat.JPEG, FileFormat.PNG, FileFormat.WEBP, FileFormat.GIF);

    private final NoteFileUploadService uploads;
    private final FileCapabilities fileCapabilities;
    private final FileService fileService;
    private final NoteImageMutationTransactions mutationTransactions;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteInlineImageService(
            NoteFileUploadService uploads,
            FileCapabilities fileCapabilities,
            FileService fileService,
            NoteImageMutationTransactions mutationTransactions) {
        this.uploads = uploads;
        this.fileCapabilities = fileCapabilities;
        this.fileService = fileService;
        this.mutationTransactions = mutationTransactions;
    }

    public NoteUploadPolicyResponse policy() {
        var policy = fileCapabilities.getUploadPolicy();
        return new NoteUploadPolicyResponse(
                policy.maxFileSizeBytes(),
                policy.supportedFormats().stream()
                        .filter(IMAGE_FILE_FORMATS::contains)
                        .map(Enum::name)
                        .sorted()
                        .toList());
    }

    public NoteUploadSnapshotResponse prepare(
            Long noteId, UUID idempotencyKey, FileDescriptor descriptor) {
        validateImageDescriptor(descriptor);
        return uploads.prepare(noteId, idempotencyKey, descriptor, NoteFileRole.INLINE_IMAGE);
    }

    public NoteTransferResponse transfer(
            Long noteId, UUID fileId, long contentLength, InputStream content) {
        return uploads.transfer(noteId, fileId, contentLength, content, NoteFileRole.INLINE_IMAGE);
    }

    public NoteUploadSnapshotResponse inspect(Long noteId, UUID fileId) {
        NoteUploadSnapshotResponse snapshot =
                uploads.inspect(noteId, fileId, NoteFileRole.INLINE_IMAGE);
        uploads.pruneTerminalPending(noteId, NoteFileRole.INLINE_IMAGE);
        return snapshot;
    }

    public NoteImageMutationResult finalizeImage(
            Long noteId,
            UUID fileId,
            UUID operationId,
            long expectedVersion,
            Map<String, Object> candidate) {
        Map<String, Object> canonical = NoteContentPolicy.validateAndCopy(candidate);
        String fingerprint =
                NoteImageMutationFingerprint.compute(
                        "FINALIZE", noteId, fileId, expectedVersion, canonical);
        var admission =
                mutationTransactions.admitFinalize(noteId, fileId, operationId, fingerprint);
        if (admission.replay() != null) return admission.replay();

        FileSnapshot inspected = fileService.inspect(new InspectFileQuery(admission.reference()));
        try {
            return mutationTransactions.finalizeImage(
                    noteId,
                    fileId,
                    operationId,
                    expectedVersion,
                    fingerprint,
                    canonical,
                    inspected);
        } catch (DuplicateKeyException exception) {
            throw new NoteImageReferenceConflictException();
        } catch (OptimisticLockingFailureException exception) {
            NoteImageMutationResult replay =
                    mutationTransactions.replayAfterRace(
                            noteId, operationId, "FINALIZE", fingerprint);
            if (replay != null) return replay;
            throw new NoteVersionConflictException();
        }
    }

    public NoteImageMutationResult removeImages(
            Long noteId, UUID operationId, long expectedVersion, Map<String, Object> candidate) {
        Map<String, Object> canonical = NoteContentPolicy.validateAndCopy(candidate);
        String fingerprint =
                NoteImageMutationFingerprint.compute(
                        "REMOVE", noteId, null, expectedVersion, canonical);
        try {
            return mutationTransactions.removeImages(
                    noteId, operationId, expectedVersion, fingerprint, canonical);
        } catch (DuplicateKeyException exception) {
            throw new NoteImageReferenceConflictException();
        } catch (OptimisticLockingFailureException exception) {
            NoteImageMutationResult replay =
                    mutationTransactions.replayAfterRace(
                            noteId, operationId, "REMOVE", fingerprint);
            if (replay != null) return replay;
            throw new NoteVersionConflictException();
        }
    }

    private void validateImageDescriptor(FileDescriptor descriptor) {
        String filename = descriptor.originalFilename();
        int separator = filename.lastIndexOf('.');
        if (separator < 0 || separator == filename.length() - 1) {
            throw unsupportedImage();
        }
        String extension = filename.substring(separator + 1).toLowerCase(Locale.ROOT);
        ImageFormat expected = IMAGE_FORMATS.get(extension);
        if (expected == null
                || !fileCapabilities
                        .getUploadPolicy()
                        .supportedFormats()
                        .contains(expected.format())) {
            throw unsupportedImage();
        }

        String declared = descriptor.declaredContentType().trim();
        if (declared.indexOf(';') >= 0) {
            throw invalidImageMetadata();
        }
        MediaType mediaType;
        try {
            mediaType = MediaType.parseMediaType(declared);
        } catch (InvalidMediaTypeException exception) {
            throw invalidImageMetadata();
        }
        String normalizedMediaType =
                (mediaType.getType() + "/" + mediaType.getSubtype()).toLowerCase(Locale.ROOT);
        if (!expected.mediaType().equals(normalizedMediaType)) {
            throw unsupportedImage();
        }
    }

    private static FileOperationException unsupportedImage() {
        return new FileOperationException(
                FileOperationException.Reason.UNSUPPORTED_FORMAT,
                "Only supported raster image formats can be uploaded as inline images");
    }

    private static FileOperationException invalidImageMetadata() {
        return new FileOperationException(
                FileOperationException.Reason.INVALID_METADATA,
                "Image filename extension and content type must match");
    }

    private record ImageFormat(FileFormat format, String mediaType) {}
}
