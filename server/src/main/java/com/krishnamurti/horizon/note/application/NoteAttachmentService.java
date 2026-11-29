package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.FileCapabilities;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.TransferFileCommand;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.api.model.FileSnapshot;
import com.krishnamurti.horizon.file.api.model.TransferResult;
import com.krishnamurti.horizon.file.api.query.InspectFileQuery;
import com.krishnamurti.horizon.note.web.NoteTransferResponse;
import com.krishnamurti.horizon.note.web.NoteUploadPolicyResponse;
import com.krishnamurti.horizon.note.web.NoteUploadSnapshotResponse;
import java.io.InputStream;
import java.util.UUID;
import org.springframework.stereotype.Service;

/** Nontransactional orchestration around Note authorization and File operations. */
@Service
public class NoteAttachmentService {

    private final NoteAttachmentTransactions transactions;
    private final FileService fileService;
    private final FileCapabilities fileCapabilities;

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
