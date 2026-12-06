package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.note.domain.NoteCreationIntent;
import com.krishnamurti.horizon.note.infrastructure.NoteCreationReceipt;
import com.krishnamurti.horizon.note.infrastructure.NoteCreationRequestRepository;
import com.krishnamurti.horizon.note.infrastructure.NoteRepository;
import com.krishnamurti.horizon.shared.security.CurrentUserProvider;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.security.authentication.InsufficientAuthenticationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Coordinates a Note creation and its idempotency receipt in one transaction. */
@Service
public class IdempotentNoteCreationService {

    private final CurrentUserProvider currentUserProvider;
    private final NoteCreationRequestRepository requestRepository;
    private final NoteRepository noteRepository;
    private final NoteCommandService commandService;
    private final NoteTagQueryService noteTagQueryService;
    private final NoteImageReferencePolicy noteImageReferencePolicy;

    public IdempotentNoteCreationService(
            CurrentUserProvider currentUserProvider,
            NoteCreationRequestRepository requestRepository,
            NoteRepository noteRepository,
            NoteCommandService commandService,
            NoteTagQueryService noteTagQueryService,
            NoteImageReferencePolicy noteImageReferencePolicy) {
        this.currentUserProvider = currentUserProvider;
        this.requestRepository = requestRepository;
        this.noteRepository = noteRepository;
        this.commandService = commandService;
        this.noteTagQueryService = noteTagQueryService;
        this.noteImageReferencePolicy = noteImageReferencePolicy;
    }

    @Transactional
    public Note create(UUID requestKey, String title, Map<String, Object> content) {
        return doCreate(requestKey, title, content, List.of(), NoteCreationIntent.NORMAL).note();
    }

    @Transactional
    public Note create(
            UUID requestKey,
            String title,
            Map<String, Object> content,
            List<NoteTagSelection> tags) {
        return doCreate(requestKey, title, content, tags, NoteCreationIntent.NORMAL).note();
    }

    @Transactional
    public NoteCreationResult createWithTags(
            UUID requestKey,
            String title,
            Map<String, Object> content,
            List<NoteTagSelection> tags) {
        return doCreate(requestKey, title, content, tags, NoteCreationIntent.NORMAL);
    }

    @Transactional
    public NoteCreationResult createWithTags(
            UUID requestKey,
            String title,
            Map<String, Object> content,
            List<NoteTagSelection> tags,
            NoteCreationIntent intent) {
        return doCreate(requestKey, title, content, tags, intent);
    }

    private NoteCreationResult doCreate(
            UUID requestKey,
            String title,
            Map<String, Object> content,
            List<NoteTagSelection> tags,
            NoteCreationIntent intent) {
        if (requestKey == null) {
            throw new IllegalArgumentException("Idempotency-Key is required");
        }
        Long userId =
                currentUserProvider
                        .getCurrentUserId()
                        .orElseThrow(
                                () ->
                                        new InsufficientAuthenticationException(
                                                "User is not authenticated"));
        Note normalized = Note.create(userId, title, content, intent);
        noteImageReferencePolicy.validateCreate(normalized.getContent());
        String fingerprint =
                NoteCreationFingerprint.compute(
                        normalized.getTitle(), normalized.getContent(), tags, intent);

        if (requestRepository.claim(userId, requestKey, fingerprint)) {
            Note created =
                    intent == NoteCreationIntent.NORMAL
                            ? commandService.create(title, content, tags)
                            : commandService.create(title, content, tags, intent);
            requestRepository.complete(userId, requestKey, created.getId());
            return withTags(userId, created);
        }

        NoteCreationReceipt receipt =
                requestRepository
                        .find(userId, requestKey)
                        .orElseThrow(NoteCreationConflictException::new);
        boolean fingerprintMatches = fingerprint.equals(receipt.fingerprint());
        if (!fingerprintMatches && intent == NoteCreationIntent.NORMAL && tags.isEmpty()) {
            fingerprintMatches =
                    NoteCreationFingerprint.computeLegacyTagFree(
                                    normalized.getTitle(), normalized.getContent())
                            .equals(receipt.fingerprint());
        }
        if (!fingerprintMatches || receipt.noteId() == null) {
            throw new NoteCreationConflictException();
        }
        Note replayed =
                noteRepository
                        .findByIdAndUserIdAndDeletedAtIsNull(receipt.noteId(), userId)
                        .orElseThrow(NoteCreationConflictException::new);
        return withTags(userId, replayed);
    }

    private NoteCreationResult withTags(Long userId, Note note) {
        return new NoteCreationResult(
                note,
                noteTagQueryService
                        .tagsForNotes(userId, List.of(note.getId()))
                        .getOrDefault(note.getId(), List.of()));
    }
}
