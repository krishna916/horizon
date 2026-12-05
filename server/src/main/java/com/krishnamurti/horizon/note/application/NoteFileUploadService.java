package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.FileCapabilities;
import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.TransferFileCommand;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.api.model.FileLifecycle;
import com.krishnamurti.horizon.file.api.model.FileSnapshot;
import com.krishnamurti.horizon.file.api.model.TransferResult;
import com.krishnamurti.horizon.file.api.query.InspectFileQuery;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.note.web.NoteTransferResponse;
import com.krishnamurti.horizon.note.web.NoteUploadPolicyResponse;
import com.krishnamurti.horizon.note.web.NoteUploadSnapshotResponse;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import java.io.InputStream;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;

/** Nontransactional staging orchestration shared by attachment and inline-image routes. */
@Service
public class NoteFileUploadService {

    private static final int PENDING_PRUNE_BATCH_SIZE = 16;
    private static final int MAX_PENDING_PRUNE_CURSORS = 256;

    private final NoteFileUploadTransactions transactions;
    private final FileService fileService;
    private final FileCapabilities fileCapabilities;
    private final Map<PruneCursorKey, Integer> pendingPrunePages =
            new LinkedHashMap<>(16, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<PruneCursorKey, Integer> eldest) {
                    return size() > MAX_PENDING_PRUNE_CURSORS;
                }
            };

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteFileUploadService(
            NoteFileUploadTransactions transactions,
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
            Long noteId, UUID idempotencyKey, FileDescriptor descriptor, NoteFileRole role) {
        var prepared = transactions.prepare(noteId, idempotencyKey, descriptor, role);
        FileSnapshot inspected = fileService.inspect(new InspectFileQuery(prepared.reference()));
        var admission =
                transactions.reconcile(noteId, inspected.fileId(), role, inspected.lifecycle());
        return uploadSnapshot(inspected, admission);
    }

    public NoteTransferResponse transfer(
            Long noteId, UUID fileId, long contentLength, InputStream content, NoteFileRole role) {
        var admission = transactions.authorize(noteId, fileId, role, true);
        TransferResult result =
                fileService.transfer(
                        new TransferFileCommand(admission.reference(), contentLength, content));
        FileSnapshot inspected = fileService.inspect(new InspectFileQuery(admission.reference()));
        var current = transactions.reconcile(noteId, fileId, role, inspected.lifecycle());
        return new NoteTransferResponse(result.disposition(), uploadSnapshot(inspected, current));
    }

    public NoteUploadSnapshotResponse inspect(Long noteId, UUID fileId, NoteFileRole role) {
        var admission = transactions.authorize(noteId, fileId, role, false);
        FileSnapshot inspected = fileService.inspect(new InspectFileQuery(admission.reference()));
        var current = transactions.reconcile(noteId, fileId, role, inspected.lifecycle());
        return uploadSnapshot(inspected, current);
    }

    public void pruneTerminalPending(Long noteId, NoteFileRole role) {
        List<NoteFileUploadTransactions.UploadAdmission> candidates =
                nextPendingPruneBatch(noteId, role);
        for (NoteFileUploadTransactions.UploadAdmission candidate : candidates) {
            try {
                FileSnapshot snapshot =
                        fileService.inspect(new InspectFileQuery(candidate.reference()));
                if (isTerminal(snapshot.lifecycle())) {
                    transactions.reconcile(noteId, snapshot.fileId(), role, snapshot.lifecycle());
                }
            } catch (FileOperationException exception) {
                if (exception.reason() != FileOperationException.Reason.NOT_FOUND_OR_FORBIDDEN) {
                    throw exception;
                }
            }
        }
    }

    private List<NoteFileUploadTransactions.UploadAdmission> nextPendingPruneBatch(
            Long noteId, NoteFileRole role) {
        PruneCursorKey key = new PruneCursorKey(noteId, role);
        int page = reservePendingPrunePage(key);
        long offset = (long) page * PENDING_PRUNE_BATCH_SIZE;
        List<NoteFileUploadTransactions.UploadAdmission> candidates =
                transactions.pendingForPruning(noteId, role, offset, PENDING_PRUNE_BATCH_SIZE);
        if (candidates.isEmpty() && page > 0) {
            candidates = transactions.pendingForPruning(noteId, role, 0, PENDING_PRUNE_BATCH_SIZE);
            if (candidates.size() == PENDING_PRUNE_BATCH_SIZE) {
                setPendingPrunePage(key, 1);
            } else {
                clearPendingPrunePage(key);
            }
        } else if (candidates.size() < PENDING_PRUNE_BATCH_SIZE) {
            clearPendingPrunePage(key);
        }
        return candidates;
    }

    private int reservePendingPrunePage(PruneCursorKey key) {
        synchronized (pendingPrunePages) {
            int page = pendingPrunePages.getOrDefault(key, 0);
            pendingPrunePages.put(key, page == Integer.MAX_VALUE ? 0 : page + 1);
            return page;
        }
    }

    private void setPendingPrunePage(PruneCursorKey key, int page) {
        synchronized (pendingPrunePages) {
            pendingPrunePages.put(key, page);
        }
    }

    private void clearPendingPrunePage(PruneCursorKey key) {
        synchronized (pendingPrunePages) {
            pendingPrunePages.remove(key);
        }
    }

    private static NoteUploadSnapshotResponse uploadSnapshot(
            FileSnapshot file, NoteFileUploadTransactions.UploadAdmission admission) {
        return new NoteUploadSnapshotResponse(
                file.fileId(),
                file.lifecycle(),
                file.expiresAt(),
                admission.attachedAt(),
                admission.removedAt());
    }

    private static boolean isTerminal(FileLifecycle lifecycle) {
        return lifecycle == FileLifecycle.EXPIRED
                || lifecycle == FileLifecycle.CLEANUP_REQUESTED
                || lifecycle == FileLifecycle.PURGED;
    }

    private record PruneCursorKey(Long noteId, NoteFileRole role) {}
}
