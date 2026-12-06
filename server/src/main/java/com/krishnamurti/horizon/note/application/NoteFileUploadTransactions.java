package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.PrepareFileCommand;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.api.model.FileLifecycle;
import com.krishnamurti.horizon.file.api.model.FileReference;
import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.file.api.model.FileSnapshot;
import com.krishnamurti.horizon.note.domain.NoteFile;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.note.infrastructure.NoteFileRepository;
import com.krishnamurti.horizon.note.infrastructure.NoteRepository;
import com.krishnamurti.horizon.shared.security.CurrentUserProvider;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.security.authentication.InsufficientAuthenticationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Short Note database transactions shared by attachment and inline-image upload stages. */
@Service
public class NoteFileUploadTransactions {

    private final CurrentUserProvider currentUserProvider;
    private final NoteRepository noteRepository;
    private final NoteFileRepository noteFileRepository;
    private final FileService fileService;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteFileUploadTransactions(
            CurrentUserProvider currentUserProvider,
            NoteRepository noteRepository,
            NoteFileRepository noteFileRepository,
            FileService fileService) {
        this.currentUserProvider = currentUserProvider;
        this.noteRepository = noteRepository;
        this.noteFileRepository = noteFileRepository;
        this.fileService = fileService;
    }

    @Transactional
    public PreparedUpload prepare(
            Long noteId, UUID idempotencyKey, FileDescriptor descriptor, NoteFileRole role) {
        Long userId = currentUserId();
        requireOwnedLiveNote(noteId, userId);
        FileScope scope = NoteFileBinding.scope(userId, noteId, role);
        FileSnapshot snapshot =
                fileService.prepare(new PrepareFileCommand(idempotencyKey, scope, descriptor));
        FileReference reference = new FileReference(snapshot.fileId(), scope);
        Optional<NoteFile> existing =
                noteFileRepository.lockOwned(userId, noteId, snapshot.fileId());

        if (snapshot.lifecycle() == FileLifecycle.PREPARED
                || snapshot.lifecycle() == FileLifecycle.VERIFIED) {
            if (existing.isEmpty()) {
                noteFileRepository.insert(
                        NoteFile.prepare(snapshot.fileId(), noteId, role, snapshot.createdAt()));
            } else if (existing.get().getRole() != role || !existing.get().isPending()) {
                throw new NoteNotFoundException(noteId);
            }
        } else if (snapshot.lifecycle() == FileLifecycle.CLAIMED) {
            if (existing.isEmpty()
                    || existing.get().getRole() != role
                    || !existing.get().isLive()) {
                throw new NoteNotFoundException(noteId);
            }
        } else if (existing.isPresent() && existing.get().getRole() != role) {
            throw new NoteNotFoundException(noteId);
        }
        return new PreparedUpload(reference, snapshot);
    }

    @Transactional
    public UploadAdmission authorize(
            Long noteId, UUID fileId, NoteFileRole role, boolean pendingOnly) {
        Long userId = currentUserId();
        requireOwnedLiveNote(noteId, userId);
        NoteFile association =
                noteFileRepository
                        .lockOwned(userId, noteId, fileId)
                        .filter(row -> row.getRole() == role)
                        .orElseThrow(() -> new NoteNotFoundException(noteId));
        if (pendingOnly && !association.isPending()) {
            throw new NoteNotFoundException(noteId);
        }
        return admission(
                new FileReference(fileId, NoteFileBinding.scope(userId, noteId, role)),
                association);
    }

    @Transactional
    public UploadAdmission reconcile(
            Long noteId, UUID fileId, NoteFileRole role, FileLifecycle lifecycle) {
        Long userId = currentUserId();
        requireOwnedLiveNote(noteId, userId);
        Optional<NoteFile> association = noteFileRepository.lockOwned(userId, noteId, fileId);
        if (association.isPresent() && association.get().getRole() != role) {
            throw new NoteNotFoundException(noteId);
        }

        if (isTerminal(lifecycle) && association.isPresent() && association.get().isPending()) {
            noteFileRepository.deletePending(association.get());
            association = Optional.empty();
        }
        if (lifecycle == FileLifecycle.CLAIMED
                && (association.isEmpty() || !association.get().isLive())) {
            throw new NoteNotFoundException(noteId);
        }
        if (association.isEmpty() && !isTerminal(lifecycle)) {
            throw new NoteNotFoundException(noteId);
        }

        FileReference reference =
                new FileReference(fileId, NoteFileBinding.scope(userId, noteId, role));
        return association
                .map(row -> admission(reference, row))
                .orElseGet(() -> new UploadAdmission(reference, null, null, false));
    }

    @Transactional
    public List<UploadAdmission> pendingForPruning(
            Long noteId, NoteFileRole role, long offset, int limit) {
        Long userId = currentUserId();
        requireOwnedLiveNote(noteId, userId);
        FileScope scope = NoteFileBinding.scope(userId, noteId, role);
        return noteFileRepository
                .findPendingForPruning(userId, noteId, role, offset, limit)
                .stream()
                .map(
                        row ->
                                new UploadAdmission(
                                        new FileReference(row.getFileId(), scope),
                                        null,
                                        null,
                                        true))
                .toList();
    }

    private void requireOwnedLiveNote(Long noteId, Long userId) {
        if (noteRepository.lockOwnedForTagWrite(noteId, userId).isEmpty()) {
            throw new NoteNotFoundException(noteId);
        }
    }

    private Long currentUserId() {
        return currentUserProvider
                .getCurrentUserId()
                .orElseThrow(
                        () -> new InsufficientAuthenticationException("User is not authenticated"));
    }

    private static UploadAdmission admission(FileReference reference, NoteFile association) {
        return new UploadAdmission(
                reference,
                association.getAttachedAt(),
                association.getRemovedAt(),
                association.isPending());
    }

    private static boolean isTerminal(FileLifecycle lifecycle) {
        return lifecycle == FileLifecycle.EXPIRED
                || lifecycle == FileLifecycle.CLEANUP_REQUESTED
                || lifecycle == FileLifecycle.PURGED;
    }

    public record PreparedUpload(FileReference reference, FileSnapshot snapshot) {}

    public record UploadAdmission(
            FileReference reference, Instant attachedAt, Instant removedAt, boolean pending) {}
}
