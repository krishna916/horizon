package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.ClaimFileCommand;
import com.krishnamurti.horizon.file.api.command.CleanupFileCommand;
import com.krishnamurti.horizon.file.api.model.ClaimResult;
import com.krishnamurti.horizon.file.api.model.FileReference;
import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.note.domain.NoteFile;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.note.infrastructure.NoteFileRepository;
import com.krishnamurti.horizon.note.infrastructure.NoteRepository;
import com.krishnamurti.horizon.shared.security.CurrentUserProvider;
import com.krishnamurti.horizon.tag.api.TagReference;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import jakarta.persistence.EntityManager;
import java.time.Instant;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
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
    private final EntityManager entityManager;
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
            EntityManager entityManager,
            FileService fileService,
            NoteTagQueryService noteTagQueryService) {
        this.currentUserProvider = currentUserProvider;
        this.noteRepository = noteRepository;
        this.noteFileRepository = noteFileRepository;
        this.entityManager = entityManager;
        this.fileService = fileService;
        this.noteTagQueryService = noteTagQueryService;
    }

    @Transactional
    public AttachmentAdmission authorizeLiveAttachment(Long noteId, UUID fileId) {
        Long userId = currentUserId();
        var note =
                noteRepository
                        .lockOwnedForTagWrite(noteId, userId)
                        .orElseThrow(() -> new NoteNotFoundException(noteId));
        // Open-EntityManager-in-View may reuse this context after a provider-open race.
        entityManager.refresh(note);
        NoteFile association =
                noteFileRepository
                        .lockOwned(userId, noteId, fileId)
                        .filter(row -> row.getRole() == NoteFileRole.ATTACHMENT)
                        .orElseThrow(() -> new NoteNotFoundException(noteId));
        entityManager.refresh(association);
        if (!association.isLive()) {
            throw new NoteNotFoundException(noteId);
        }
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

    public record AttachmentAdmission(FileReference reference, Instant attachedAt) {}
}
