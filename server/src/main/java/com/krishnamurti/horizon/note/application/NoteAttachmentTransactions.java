package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.ClaimFileCommand;
import com.krishnamurti.horizon.file.api.command.CleanupFileCommand;
import com.krishnamurti.horizon.file.api.command.PrepareFileCommand;
import com.krishnamurti.horizon.file.api.model.ClaimResult;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.api.model.FileLifecycle;
import com.krishnamurti.horizon.file.api.model.FileReference;
import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.file.api.model.FileSnapshot;
import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.note.domain.NoteFile;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.note.infrastructure.NoteFileRepository;
import com.krishnamurti.horizon.note.infrastructure.NoteRepository;
import com.krishnamurti.horizon.shared.security.CurrentUserProvider;
import com.krishnamurti.horizon.tag.api.TagReference;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import java.time.Instant;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.security.authentication.InsufficientAuthenticationException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/** Owns short Note-side transactions for attachment authorization and reservations. */
@Component
public class NoteAttachmentTransactions {

    private final CurrentUserProvider currentUserProvider;
    private final NoteRepository noteRepository;
    private final NoteFileRepository noteFileRepository;
    private final FileService fileService;
    private final NoteTagQueryService noteTagQueryService;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteAttachmentTransactions(
            CurrentUserProvider currentUserProvider,
            NoteRepository noteRepository,
            NoteFileRepository noteFileRepository,
            FileService fileService,
            NoteTagQueryService noteTagQueryService) {
        this.currentUserProvider = currentUserProvider;
        this.noteRepository = noteRepository;
        this.noteFileRepository = noteFileRepository;
        this.fileService = fileService;
        this.noteTagQueryService = noteTagQueryService;
    }

    @Transactional
    public PreparedUpload prepare(Long noteId, UUID idempotencyKey, FileDescriptor descriptor) {
        Long userId = currentUserId();
        requireOwnedLiveNote(noteId, userId);
        FileScope scope = NoteFileBinding.scope(userId, noteId, NoteFileRole.ATTACHMENT);
        FileSnapshot snapshot =
                fileService.prepare(new PrepareFileCommand(idempotencyKey, scope, descriptor));
        FileReference reference = new FileReference(snapshot.fileId(), scope);
        Optional<NoteFile> existing =
                noteFileRepository.lockOwned(userId, noteId, snapshot.fileId());

        if (snapshot.lifecycle() == FileLifecycle.PREPARED
                || snapshot.lifecycle() == FileLifecycle.VERIFIED) {
            if (existing.isEmpty()) {
                noteFileRepository.insert(
                        NoteFile.prepare(
                                snapshot.fileId(),
                                noteId,
                                NoteFileRole.ATTACHMENT,
                                snapshot.createdAt()));
            } else if (existing.get().getRole() != NoteFileRole.ATTACHMENT
                    || !existing.get().isPending()) {
                throw new NoteNotFoundException(noteId);
            }
        } else if (snapshot.lifecycle() == FileLifecycle.CLAIMED) {
            if (existing.isEmpty()
                    || existing.get().getRole() != NoteFileRole.ATTACHMENT
                    || !existing.get().isLive()) {
                throw new NoteNotFoundException(noteId);
            }
        } else if (existing.isPresent() && existing.get().getRole() != NoteFileRole.ATTACHMENT) {
            throw new NoteNotFoundException(noteId);
        }
        return new PreparedUpload(reference, snapshot);
    }

    @Transactional
    public UploadAdmission authorize(Long noteId, UUID fileId, boolean pendingOnly) {
        Long userId = currentUserId();
        requireOwnedLiveNote(noteId, userId);
        NoteFile association =
                noteFileRepository
                        .lockOwned(userId, noteId, fileId)
                        .filter(row -> row.getRole() == NoteFileRole.ATTACHMENT)
                        .orElseThrow(() -> new NoteNotFoundException(noteId));
        if (pendingOnly && !association.isPending()) {
            throw new NoteNotFoundException(noteId);
        }
        return admission(
                new FileReference(
                        fileId, NoteFileBinding.scope(userId, noteId, NoteFileRole.ATTACHMENT)),
                association);
    }

    @Transactional
    public AttachmentAdmission authorizeLiveAttachment(Long noteId, UUID fileId) {
        Long userId = currentUserId();
        requireOwnedLiveNote(noteId, userId);
        NoteFile association =
                noteFileRepository
                        .lockOwned(userId, noteId, fileId)
                        .filter(row -> row.getRole() == NoteFileRole.ATTACHMENT && row.isLive())
                        .orElseThrow(() -> new NoteNotFoundException(noteId));
        return attachmentAdmission(userId, noteId, association);
    }

    @Transactional
    public List<AttachmentAdmission> liveAttachments(Long noteId) {
        Long userId = currentUserId();
        requireOwnedLiveNote(noteId, userId);
        return noteFileRepository.findLive(userId, noteId).stream()
                .map(row -> attachmentAdmission(userId, noteId, row))
                .toList();
    }

    @Transactional
    public List<AttachmentAdmission> pendingAttachmentsForPruning(
            Long noteId, long offset, int limit) {
        Long userId = currentUserId();
        requireOwnedLiveNote(noteId, userId);
        return noteFileRepository
                .findPendingAttachmentsForPruning(userId, noteId, offset, limit)
                .stream()
                .map(row -> attachmentAdmission(userId, noteId, row))
                .toList();
    }

    @Transactional
    public Set<UUID> recheckLiveAttachments(Long noteId, Collection<UUID> candidates) {
        Long userId = currentUserId();
        requireOwnedLiveNote(noteId, userId);
        Set<UUID> candidateIds = Set.copyOf(candidates);
        Set<UUID> liveIds = new HashSet<>();
        noteFileRepository.findLive(userId, noteId).stream()
                .map(NoteFile::getFileId)
                .filter(candidateIds::contains)
                .forEach(liveIds::add);
        return Set.copyOf(liveIds);
    }

    @Transactional
    public NoteAttachmentMutationResult finalizeAttachment(
            Long noteId, UUID fileId, long expectedVersion) {
        Long userId = currentUserId();
        var note =
                noteRepository
                        .lockOwnedForTagWrite(noteId, userId)
                        .orElseThrow(() -> new NoteNotFoundException(noteId));
        NoteFile association =
                noteFileRepository
                        .lockOwned(userId, noteId, fileId)
                        .filter(row -> row.getRole() == NoteFileRole.ATTACHMENT)
                        .orElseThrow(() -> new NoteNotFoundException(noteId));

        if (association.isLive()) {
            return mutationResult(userId, note);
        }
        if (!association.isPending()) {
            throw new FileOperationException(
                    FileOperationException.Reason.CONFLICT,
                    "The Note attachment is no longer eligible for finalization");
        }
        if (note.getVersion() != expectedVersion) {
            throw new NoteVersionConflictException();
        }

        FileScope scope = NoteFileBinding.scope(userId, noteId, NoteFileRole.ATTACHMENT);
        ClaimResult result =
                fileService.claim(new ClaimFileCommand(new FileReference(fileId, scope)));
        if (result != ClaimResult.CLAIMED) {
            throw new FileOperationException(
                    FileOperationException.Reason.CONFLICT,
                    "The Note attachment is not available for finalization");
        }

        association.attach(Instant.now());
        note.touchMetadata();
        noteRepository.saveAndFlush(note);
        return mutationResult(userId, note);
    }

    @Transactional
    public NoteAttachmentMutationResult removeAttachment(
            Long noteId, UUID fileId, long expectedVersion) {
        Long userId = currentUserId();
        var note =
                noteRepository
                        .lockOwnedForTagWrite(noteId, userId)
                        .orElseThrow(() -> new NoteNotFoundException(noteId));
        NoteFile association =
                noteFileRepository
                        .lockOwned(userId, noteId, fileId)
                        .filter(row -> row.getRole() == NoteFileRole.ATTACHMENT)
                        .orElseThrow(() -> new NoteNotFoundException(noteId));

        if (association.getRemovedAt() != null) {
            return mutationResult(userId, note);
        }
        if (!association.isLive()) {
            throw new NoteNotFoundException(noteId);
        }
        if (note.getVersion() != expectedVersion) {
            throw new NoteVersionConflictException();
        }

        FileReference reference =
                new FileReference(
                        fileId, NoteFileBinding.scope(userId, noteId, NoteFileRole.ATTACHMENT));
        fileService.requestCleanup(new CleanupFileCommand(reference));
        association.remove(Instant.now());
        note.touchMetadata();
        noteRepository.saveAndFlush(note);
        return mutationResult(userId, note);
    }

    @Transactional
    public UploadAdmission reconcile(Long noteId, UUID fileId, FileLifecycle lifecycle) {
        Long userId = currentUserId();
        requireOwnedLiveNote(noteId, userId);
        Optional<NoteFile> association = noteFileRepository.lockOwned(userId, noteId, fileId);
        if (association.isPresent() && association.get().getRole() != NoteFileRole.ATTACHMENT) {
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
                new FileReference(
                        fileId, NoteFileBinding.scope(userId, noteId, NoteFileRole.ATTACHMENT));
        return association
                .map(row -> admission(reference, row))
                .orElseGet(() -> new UploadAdmission(reference, null, null, false));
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

    private static AttachmentAdmission attachmentAdmission(
            Long userId, Long noteId, NoteFile association) {
        return new AttachmentAdmission(
                new FileReference(
                        association.getFileId(),
                        NoteFileBinding.scope(userId, noteId, NoteFileRole.ATTACHMENT)),
                association.getAttachedAt());
    }

    private NoteAttachmentMutationResult mutationResult(Long userId, Note note) {
        Long noteId = note.getId();
        List<TagReference> tags =
                noteTagQueryService
                        .tagsForNotes(userId, List.of(noteId))
                        .getOrDefault(noteId, List.of());
        long attachmentCount =
                noteFileRepository
                        .countLiveByNoteIds(userId, List.of(noteId))
                        .getOrDefault(noteId, 0L);
        return new NoteAttachmentMutationResult(note, tags, attachmentCount);
    }

    private static boolean isTerminal(FileLifecycle lifecycle) {
        return lifecycle == FileLifecycle.EXPIRED
                || lifecycle == FileLifecycle.CLEANUP_REQUESTED
                || lifecycle == FileLifecycle.PURGED;
    }

    public record PreparedUpload(FileReference reference, FileSnapshot snapshot) {}

    public record UploadAdmission(
            FileReference reference, Instant attachedAt, Instant removedAt, boolean pending) {}

    public record AttachmentAdmission(FileReference reference, Instant attachedAt) {}
}
