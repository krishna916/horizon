package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.model.FileContent;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.api.model.FileLifecycle;
import com.krishnamurti.horizon.file.api.model.FileMetadata;
import com.krishnamurti.horizon.file.api.model.FileSnapshot;
import com.krishnamurti.horizon.file.api.query.InspectFileQuery;
import com.krishnamurti.horizon.file.api.query.ReadFileQuery;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.note.web.NoteAttachmentListResponse;
import com.krishnamurti.horizon.note.web.NoteAttachmentResponse;
import com.krishnamurti.horizon.note.web.NoteTransferResponse;
import com.krishnamurti.horizon.note.web.NoteUploadPolicyResponse;
import com.krishnamurti.horizon.note.web.NoteUploadSnapshotResponse;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;

/** Nontransactional orchestration around Note authorization and File operations. */
@Service
public class NoteAttachmentService {
    private final NoteAttachmentTransactions transactions;
    private final NoteFileUploadService uploads;
    private final FileService fileService;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteAttachmentService(
            NoteAttachmentTransactions transactions,
            NoteFileUploadService uploads,
            FileService fileService) {
        this.transactions = transactions;
        this.uploads = uploads;
        this.fileService = fileService;
    }

    public NoteUploadPolicyResponse policy() {
        return uploads.policy();
    }

    public NoteUploadSnapshotResponse prepare(
            Long noteId, UUID idempotencyKey, FileDescriptor descriptor) {
        return uploads.prepare(noteId, idempotencyKey, descriptor, NoteFileRole.ATTACHMENT);
    }

    public NoteTransferResponse transfer(
            Long noteId, UUID fileId, long contentLength, InputStream content) {
        return uploads.transfer(noteId, fileId, contentLength, content, NoteFileRole.ATTACHMENT);
    }

    public NoteUploadSnapshotResponse inspect(Long noteId, UUID fileId) {
        return uploads.inspect(noteId, fileId, NoteFileRole.ATTACHMENT);
    }

    public NoteAttachmentMutationResult finalizeAttachment(
            Long noteId, UUID fileId, long expectedVersion) {
        return transactions.finalizeAttachment(noteId, fileId, expectedVersion);
    }

    public NoteAttachmentMutationResult removeAttachment(
            Long noteId, UUID fileId, long expectedVersion) {
        return transactions.removeAttachment(noteId, fileId, expectedVersion);
    }

    public NoteAttachmentListResponse list(Long noteId) {
        uploads.pruneTerminalPending(noteId, NoteFileRole.ATTACHMENT);
        List<NoteAttachmentTransactions.AttachmentAdmission> admitted =
                transactions.liveAttachments(noteId);
        List<NoteAttachmentResponse> inspected = new ArrayList<>();
        Map<UUID, FileOperationException> unavailable = new HashMap<>();
        for (NoteAttachmentTransactions.AttachmentAdmission association : admitted) {
            UUID fileId = association.reference().fileId();
            try {
                FileSnapshot snapshot =
                        fileService.inspect(new InspectFileQuery(association.reference()));
                FileMetadata metadata = readableMetadata(snapshot);
                inspected.add(
                        new NoteAttachmentResponse(
                                snapshot.fileId(),
                                metadata.originalFilename(),
                                metadata.validatedFormat(),
                                metadata.sizeBytes(),
                                association.attachedAt()));
            } catch (FileOperationException exception) {
                if (exception.reason() != FileOperationException.Reason.NOT_FOUND_OR_FORBIDDEN) {
                    throw exception;
                }
                unavailable.put(fileId, exception);
            }
        }
        Set<UUID> candidates =
                admitted.stream()
                        .map(association -> association.reference().fileId())
                        .collect(Collectors.toUnmodifiableSet());
        Set<UUID> stillLive = transactions.recheckLiveAttachments(noteId, candidates);
        unavailable.forEach(
                (fileId, exception) -> {
                    if (stillLive.contains(fileId)) {
                        throw exception;
                    }
                });
        return new NoteAttachmentListResponse(
                inspected.stream().filter(item -> stillLive.contains(item.fileId())).toList());
    }

    public FileContent openDownload(Long noteId, UUID fileId) {
        return openRead(noteId, fileId, false);
    }

    public FileContent openPreview(Long noteId, UUID fileId) {
        return openRead(noteId, fileId, true);
    }

    private FileContent openRead(Long noteId, UUID fileId, boolean preview) {
        var admitted = transactions.authorizeLiveAttachment(noteId, fileId);
        if (!Objects.equals(fileId, admitted.reference().fileId())) {
            throw unavailableAttachment();
        }
        FileSnapshot snapshot = fileService.inspect(new InspectFileQuery(admitted.reference()));
        FileMetadata inspectedMetadata = readableMetadata(snapshot, fileId);

        if (preview) {
            try {
                AttachmentPreviewPolicy.requirePreviewable(inspectedMetadata);
            } catch (NoteAttachmentPreviewException restriction) {
                var current = transactions.authorizeLiveAttachment(noteId, fileId);
                if (!sameAdmission(admitted, current)) {
                    throw unavailableAttachment();
                }
                throw restriction;
            }
        }

        var beforeOpen = transactions.authorizeLiveAttachment(noteId, fileId);
        if (!sameAdmission(admitted, beforeOpen)) {
            throw unavailableAttachment();
        }

        FileContent content = fileService.openRead(new ReadFileQuery(beforeOpen.reference()));
        try {
            if (!inspectedMetadata.equals(content.metadata())) {
                throw unavailableAttachment();
            }

            var afterOpen = transactions.authorizeLiveAttachment(noteId, fileId);
            if (!sameAdmission(admitted, afterOpen)) {
                throw unavailableAttachment();
            }
            return content;
        } catch (RuntimeException failure) {
            closeQuietly(content);
            throw failure;
        }
    }

    private static FileMetadata readableMetadata(FileSnapshot snapshot) {
        FileMetadata metadata = snapshot == null ? null : snapshot.metadata();
        if (snapshot == null
                || snapshot.lifecycle() != FileLifecycle.CLAIMED
                || metadata == null
                || metadata.originalFilename() == null
                || metadata.validatedFormat() == null
                || metadata.sizeBytes() <= 0) {
            throw unavailableAttachment();
        }
        return metadata;
    }

    private static FileMetadata readableMetadata(FileSnapshot snapshot, UUID expectedFileId) {
        if (snapshot == null || !Objects.equals(expectedFileId, snapshot.fileId())) {
            throw unavailableAttachment();
        }
        return readableMetadata(snapshot);
    }

    private static boolean sameAdmission(
            NoteAttachmentTransactions.AttachmentAdmission expected,
            NoteAttachmentTransactions.AttachmentAdmission current) {
        return Objects.equals(expected.reference(), current.reference())
                && Objects.equals(expected.attachedAt(), current.attachedAt());
    }

    private static void closeQuietly(FileContent content) {
        try {
            content.close();
        } catch (IOException | RuntimeException ignored) {
            // Preserve the safe authorization or metadata failure if cleanup also fails.
        }
    }

    private static FileOperationException unavailableAttachment() {
        return new FileOperationException(
                FileOperationException.Reason.NOT_FOUND_OR_FORBIDDEN,
                "The requested Note attachment was not found");
    }
}
