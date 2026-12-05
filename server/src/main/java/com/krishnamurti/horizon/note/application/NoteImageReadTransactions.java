package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.model.FileReference;
import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.note.domain.NoteFile;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.note.domain.NoteImageReferences;
import com.krishnamurti.horizon.note.infrastructure.NoteFileRepository;
import com.krishnamurti.horizon.note.infrastructure.NoteRepository;
import com.krishnamurti.horizon.shared.security.CurrentUserProvider;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import jakarta.persistence.EntityManager;
import java.time.Instant;
import java.util.UUID;
import org.springframework.security.authentication.InsufficientAuthenticationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Short owner-scoped checks around storage access for original inline-image reads. */
@Service
public class NoteImageReadTransactions {

    private final CurrentUserProvider currentUserProvider;
    private final NoteRepository noteRepository;
    private final NoteFileRepository noteFileRepository;
    private final EntityManager entityManager;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteImageReadTransactions(
            CurrentUserProvider currentUserProvider,
            NoteRepository noteRepository,
            NoteFileRepository noteFileRepository,
            EntityManager entityManager) {
        this.currentUserProvider = currentUserProvider;
        this.noteRepository = noteRepository;
        this.noteFileRepository = noteFileRepository;
        this.entityManager = entityManager;
    }

    /** Authorizes a current document occurrence and live INLINE_IMAGE association. */
    @Transactional
    public ImageAdmission authorize(Long noteId, UUID fileId) {
        Long userId = currentUserId();
        Note note =
                noteRepository
                        .lockOwnedForTagWrite(noteId, userId)
                        .orElseThrow(NoteImageReadTransactions::unavailableImage);
        // Open-EntityManager-In-View can reuse this persistence context after another request
        // changes the Note while the provider stream is being opened.
        entityManager.refresh(note);
        if (!NoteImageReferences.count(note.getContent()).containsKey(fileId)) {
            throw unavailableImage();
        }

        NoteFile association =
                noteFileRepository
                        .lockOwned(userId, noteId, fileId)
                        .orElseThrow(NoteImageReadTransactions::unavailableImage);
        entityManager.refresh(association);
        if (association.getRole() != NoteFileRole.INLINE_IMAGE || !association.isLive()) {
            throw unavailableImage();
        }
        return new ImageAdmission(
                new FileReference(
                        fileId, NoteFileBinding.scope(userId, noteId, NoteFileRole.INLINE_IMAGE)),
                association.getAttachedAt());
    }

    private Long currentUserId() {
        return currentUserProvider
                .getCurrentUserId()
                .orElseThrow(
                        () -> new InsufficientAuthenticationException("User is not authenticated"));
    }

    private static FileOperationException unavailableImage() {
        return new FileOperationException(
                FileOperationException.Reason.NOT_FOUND_OR_FORBIDDEN,
                "The requested Note image was not found");
    }

    public record ImageAdmission(FileReference reference, Instant attachedAt) {}
}
