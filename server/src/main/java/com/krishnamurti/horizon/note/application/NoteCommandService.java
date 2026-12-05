package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.note.api.NoteRecoveryApi;
import com.krishnamurti.horizon.note.api.NoteRecoverySnapshot;
import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.note.domain.NoteCreationIntent;
import com.krishnamurti.horizon.note.infrastructure.NoteRepository;
import com.krishnamurti.horizon.shared.security.CurrentUserProvider;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import jakarta.persistence.OptimisticLockException;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.security.authentication.InsufficientAuthenticationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Transactional Note mutation use cases. */
@Service
public class NoteCommandService implements NoteRecoveryApi {

    private final NoteRepository noteRepository;
    private final CurrentUserProvider currentUserProvider;
    private final NoteTagAssignmentService noteTagAssignmentService;
    private final NoteImageReferencePolicy noteImageReferencePolicy;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteCommandService(
            NoteRepository noteRepository,
            CurrentUserProvider currentUserProvider,
            NoteTagAssignmentService noteTagAssignmentService,
            NoteImageReferencePolicy noteImageReferencePolicy) {
        this.noteRepository = noteRepository;
        this.currentUserProvider = currentUserProvider;
        this.noteTagAssignmentService = noteTagAssignmentService;
        this.noteImageReferencePolicy = noteImageReferencePolicy;
    }

    @Transactional
    public Note create(String title, Map<String, Object> content) {
        return doCreate(title, content, List.of(), NoteCreationIntent.NORMAL);
    }

    @Transactional
    public Note create(
            String title, Map<String, Object> content, java.util.List<NoteTagSelection> tags) {
        return doCreate(title, content, tags, NoteCreationIntent.NORMAL);
    }

    @Transactional
    public Note create(
            String title,
            Map<String, Object> content,
            List<NoteTagSelection> tags,
            NoteCreationIntent intent) {
        return doCreate(title, content, tags, intent);
    }

    @Transactional
    public Note archive(Long noteId, long expectedVersion) {
        return changeLifecycle(noteId, expectedVersion, false, LifecycleAction.ARCHIVE);
    }

    @Transactional
    public Note restoreArchived(Long noteId, long expectedVersion) {
        return changeLifecycle(noteId, expectedVersion, false, LifecycleAction.RESTORE_ARCHIVED);
    }

    @Transactional
    public Note softDelete(Long noteId, long expectedVersion) {
        return changeLifecycle(noteId, expectedVersion, true, LifecycleAction.DELETE);
    }

    @Transactional
    public Note restoreDeleted(Long noteId, long expectedVersion) {
        return changeLifecycle(noteId, expectedVersion, true, LifecycleAction.RESTORE_DELETED);
    }

    @Override
    @Transactional
    public NoteRecoverySnapshot restoreDeletedNote(Long noteId, long expectedVersion) {
        Note note = restoreDeleted(noteId, expectedVersion);
        return new NoteRecoverySnapshot(
                note.getId(), note.getVersion(), note.getArchivedAt() != null);
    }

    private Note changeLifecycle(
            Long noteId, long expectedVersion, boolean includeDeleted, LifecycleAction action) {
        Long userId =
                currentUserProvider
                        .getCurrentUserId()
                        .orElseThrow(
                                () ->
                                        new InsufficientAuthenticationException(
                                                "User is not authenticated"));
        Note note =
                (includeDeleted
                                ? noteRepository.lockOwnedIncludingDeleted(noteId, userId)
                                : noteRepository.lockOwnedForTagWrite(noteId, userId))
                        .orElseThrow(() -> new NoteNotFoundException(noteId));

        if (note.getVersion() != expectedVersion) {
            if (action == LifecycleAction.DELETE
                    && note.getDeletedAt() != null
                    && expectedVersion >= 0
                    && expectedVersion < Long.MAX_VALUE
                    && note.getVersion() == expectedVersion + 1) {
                return note;
            }
            throw new NoteVersionConflictException();
        }

        boolean changed =
                switch (action) {
                    case ARCHIVE -> {
                        boolean wasArchived = note.getArchivedAt() != null;
                        note.archive(OffsetDateTime.now(ZoneOffset.UTC));
                        yield !wasArchived;
                    }
                    case RESTORE_ARCHIVED -> {
                        boolean wasArchived = note.getArchivedAt() != null;
                        note.restoreArchived();
                        yield wasArchived;
                    }
                    case DELETE -> {
                        boolean wasDeleted = note.getDeletedAt() != null;
                        note.softDelete(OffsetDateTime.now(ZoneOffset.UTC));
                        yield !wasDeleted;
                    }
                    case RESTORE_DELETED -> {
                        boolean wasDeleted = note.getDeletedAt() != null;
                        note.restoreDeleted();
                        yield wasDeleted;
                    }
                };
        if (!changed) return note;

        note.touchMetadata();
        try {
            return noteRepository.saveAndFlush(note);
        } catch (ObjectOptimisticLockingFailureException | OptimisticLockException exception) {
            throw new NoteVersionConflictException();
        }
    }

    private enum LifecycleAction {
        ARCHIVE,
        RESTORE_ARCHIVED,
        DELETE,
        RESTORE_DELETED
    }

    private Note doCreate(
            String title,
            Map<String, Object> content,
            List<NoteTagSelection> tags,
            NoteCreationIntent intent) {
        Long userId =
                currentUserProvider
                        .getCurrentUserId()
                        .orElseThrow(
                                () ->
                                        new InsufficientAuthenticationException(
                                                "User is not authenticated"));
        Note note = Note.create(userId, title, content, intent);
        noteImageReferencePolicy.validateCreate(note.getContent());
        note = noteRepository.saveAndFlush(note);
        if (!tags.isEmpty()) {
            noteTagAssignmentService.replace(userId, note.getId(), tags);
        }
        return note;
    }

    @Transactional
    public Note update(Long noteId, NotePatch patch) {
        Long userId =
                currentUserProvider
                        .getCurrentUserId()
                        .orElseThrow(
                                () ->
                                        new InsufficientAuthenticationException(
                                                "User is not authenticated"));
        Note note =
                noteRepository
                        .lockOwnedForTagWrite(noteId, userId)
                        .orElseThrow(() -> new NoteNotFoundException(noteId));
        if (note.getVersion() != patch.expectedVersion()) {
            throw new NoteVersionConflictException();
        }

        Map<String, Object> originalContent = note.getContent();
        Map<String, Object> candidateContent =
                patch.content().present() ? patch.content().value() : originalContent;
        noteImageReferencePolicy.validatePatch(userId, noteId, originalContent, candidateContent);

        String originalTitle = note.getTitle();
        boolean tagsChanged =
                patch.tags().present()
                        && noteTagAssignmentService.replace(userId, noteId, patch.tags().value());
        if (patch.title().present()) {
            note.updateTitle(patch.title().value());
        }
        if (patch.content().present()) {
            note.updateContent(patch.content().value());
        }
        boolean fieldsChanged =
                !Objects.equals(originalTitle, note.getTitle())
                        || !Objects.equals(originalContent, note.getContent());
        if (tagsChanged) {
            note.touchMetadata();
        }
        if (!fieldsChanged && !tagsChanged) {
            return note;
        }
        try {
            return noteRepository.saveAndFlush(note);
        } catch (ObjectOptimisticLockingFailureException
                | jakarta.persistence.OptimisticLockException exception) {
            throw new NoteVersionConflictException();
        }
    }
}
