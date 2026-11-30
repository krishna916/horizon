package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.FileCapabilities;
import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.TransferFileCommand;
import com.krishnamurti.horizon.file.api.model.FileContent;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.api.model.FileMetadata;
import com.krishnamurti.horizon.file.api.model.FileSnapshot;
import com.krishnamurti.horizon.file.api.model.TransferResult;
import com.krishnamurti.horizon.file.api.query.InspectFileQuery;
import com.krishnamurti.horizon.file.api.query.ReadFileQuery;
import com.krishnamurti.horizon.note.web.NoteAttachmentListResponse;
import com.krishnamurti.horizon.note.web.NoteAttachmentResponse;
import com.krishnamurti.horizon.note.web.NoteTransferResponse;
import com.krishnamurti.horizon.note.web.NoteUploadPolicyResponse;
import com.krishnamurti.horizon.note.web.NoteUploadSnapshotResponse;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import java.io.InputStream;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;

/** Nontransactional orchestration around Note authorization and File operations. */
@Service
public class NoteAttachmentService {

    private final NoteAttachmentTransactions transactions;
    private final FileService fileService;
    private final FileCapabilities fileCapabilities;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteAttachmentService(
            NoteAttachmentTransactions transactions,
            FileService fileService,
            FileCapabilities fileCapabilities) {
        this.transactions = transactions;
        this.fileService = fileService;
        this.fileCapabilities = fileCapabilities;
    }

    public NoteUploadPolicyResponse policy() {
        var policy = fileCapabilities.getUploadPolicy();
        return new NoteUploadPolicyResponse(
                policy.maxFileSizeBytes(),
                policy.supportedFormats().stream().map(Enum::name).sorted().toList());
    }

    public NoteUploadSnapshotResponse prepare(
            Long noteId, UUID idempotencyKey, FileDescriptor descriptor) {
        var prepared = transactions.prepare(noteId, idempotencyKey, descriptor);
        FileSnapshot inspected = fileService.inspect(new InspectFileQuery(prepared.reference()));
        var admission = transactions.reconcile(noteId, inspected.fileId(), inspected.lifecycle());
        return uploadSnapshot(inspected, admission);
    }

    public NoteTransferResponse transfer(
            Long noteId, UUID fileId, long contentLength, InputStream content) {
        var admission = transactions.authorize(noteId, fileId, true);
        TransferResult result =
                fileService.transfer(
                        new TransferFileCommand(admission.reference(), contentLength, content));
        FileSnapshot inspected = fileService.inspect(new InspectFileQuery(admission.reference()));
        var current = transactions.reconcile(noteId, fileId, inspected.lifecycle());
        return new NoteTransferResponse(result.disposition(), uploadSnapshot(inspected, current));
    }

    public NoteUploadSnapshotResponse inspect(Long noteId, UUID fileId) {
        var admission = transactions.authorize(noteId, fileId, false);
        FileSnapshot inspected = fileService.inspect(new InspectFileQuery(admission.reference()));
        var current = transactions.reconcile(noteId, fileId, inspected.lifecycle());
        return uploadSnapshot(inspected, current);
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
        List<NoteAttachmentTransactions.AttachmentAdmission> admitted =
                transactions.liveAttachments(noteId);
        List<NoteAttachmentResponse> inspected =
                admitted.stream()
                        .map(
                                association -> {
                                    FileSnapshot snapshot =
                                            fileService.inspect(
                                                    new InspectFileQuery(association.reference()));
                                    FileMetadata metadata = readableMetadata(snapshot);
                                    return new NoteAttachmentResponse(
                                            snapshot.fileId(),
                                            metadata.originalFilename(),
                                            metadata.validatedFormat(),
                                            metadata.sizeBytes(),
                                            association.attachedAt());
                                })
                        .toList();
        Set<UUID> stillLive =
                transactions.recheckLiveAttachments(
                        noteId, inspected.stream().map(NoteAttachmentResponse::fileId).toList());
        return new NoteAttachmentListResponse(
                inspected.stream().filter(item -> stillLive.contains(item.fileId())).toList());
    }

    public FileContent openDownload(Long noteId, UUID fileId) {
        var admitted = transactions.authorizeLiveAttachment(noteId, fileId);
        FileSnapshot snapshot = fileService.inspect(new InspectFileQuery(admitted.reference()));
        FileMetadata inspectedMetadata = readableMetadata(snapshot);
        var current = transactions.authorizeLiveAttachment(noteId, fileId);
        if (!Objects.equals(admitted.attachedAt(), current.attachedAt())) {
            throw unavailableAttachment();
        }

        FileContent content = fileService.openRead(new ReadFileQuery(current.reference()));
        if (!inspectedMetadata.equals(content.metadata())) {
            try {
                content.close();
            } catch (java.io.IOException ignored) {
                // Preserve the safe semantic failure when the inspected metadata changed.
            }
            throw unavailableAttachment();
        }
        return content;
    }

    private static FileMetadata readableMetadata(FileSnapshot snapshot) {
        FileMetadata metadata = snapshot.metadata();
        if (snapshot.lifecycle() != com.krishnamurti.horizon.file.api.model.FileLifecycle.CLAIMED
                || metadata == null
                || metadata.originalFilename() == null
                || metadata.validatedFormat() == null
                || metadata.sizeBytes() <= 0) {
            throw unavailableAttachment();
        }
        return metadata;
    }

    private static FileOperationException unavailableAttachment() {
        return new FileOperationException(
                FileOperationException.Reason.NOT_FOUND_OR_FORBIDDEN,
                "The requested Note attachment was not found");
    }

    private static NoteUploadSnapshotResponse uploadSnapshot(
            FileSnapshot file, NoteAttachmentTransactions.UploadAdmission admission) {
        return new NoteUploadSnapshotResponse(
                file.fileId(),
                file.lifecycle(),
                file.expiresAt(),
                admission.attachedAt(),
                admission.removedAt());
    }
}
