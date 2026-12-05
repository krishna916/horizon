package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.ClaimFileCommand;
import com.krishnamurti.horizon.file.api.command.CleanupFileCommand;
import com.krishnamurti.horizon.file.api.model.ClaimResult;
import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.file.api.model.FileLifecycle;
import com.krishnamurti.horizon.file.api.model.FileReference;
import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.file.api.model.FileSnapshot;
import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.note.domain.NoteFile;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.note.domain.NoteImageReferences;
import com.krishnamurti.horizon.note.infrastructure.NoteFileRepository;
import com.krishnamurti.horizon.note.infrastructure.NoteImageMutationReceiptRepository;
import com.krishnamurti.horizon.note.infrastructure.NoteRepository;
import com.krishnamurti.horizon.shared.security.CurrentUserProvider;
import com.krishnamurti.horizon.tag.api.TagReference;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import java.time.Instant;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.security.authentication.InsufficientAuthenticationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Owns atomic Note, association, File API and receipt transitions for inline images. */
@Service
public class NoteImageMutationTransactions {

    private static final String FINALIZE = "FINALIZE";
    private static final String REMOVE = "REMOVE";
    private static final Set<FileFormat> IMAGE_FORMATS =
            Set.of(FileFormat.JPEG, FileFormat.PNG, FileFormat.WEBP, FileFormat.GIF);

    private final CurrentUserProvider currentUserProvider;
    private final NoteRepository noteRepository;
    private final NoteFileRepository noteFileRepository;
    private final NoteImageMutationReceiptRepository receiptRepository;
    private final NoteImageReferencePolicy imageReferencePolicy;
    private final FileService fileService;
    private final NoteTagQueryService tagQueryService;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification = "Injected collaborators are private final Spring-managed dependencies.")
    public NoteImageMutationTransactions(
            CurrentUserProvider currentUserProvider,
            NoteRepository noteRepository,
            NoteFileRepository noteFileRepository,
            NoteImageMutationReceiptRepository receiptRepository,
            NoteImageReferencePolicy imageReferencePolicy,
            FileService fileService,
            NoteTagQueryService tagQueryService) {
        this.currentUserProvider = currentUserProvider;
        this.noteRepository = noteRepository;
        this.noteFileRepository = noteFileRepository;
        this.receiptRepository = receiptRepository;
        this.imageReferencePolicy = imageReferencePolicy;
        this.fileService = fileService;
        this.tagQueryService = tagQueryService;
    }

    /**
     * Locks and authorizes the Note, replaying a committed operation before checking its target.
     */
    @Transactional
    public FinalizeAdmission admitFinalize(
            Long noteId, UUID fileId, UUID operationId, String fingerprint) {
        Long userId = currentUserId();
        Note note = lockOwnedNote(noteId, userId);
        NoteImageMutationResult replay = replay(note, userId, operationId, FINALIZE, fingerprint);
        if (replay != null) return new FinalizeAdmission(replay, null);

        NoteFile association =
                noteFileRepository
                        .lockOwned(userId, noteId, fileId)
                        .filter(row -> row.getRole() == NoteFileRole.INLINE_IMAGE)
                        .orElseThrow(() -> new NoteNotFoundException(noteId));
        if (!association.isPending()) throw new NoteImageReferenceConflictException();
        FileScope scope = NoteFileBinding.scope(userId, noteId, NoteFileRole.INLINE_IMAGE);
        return new FinalizeAdmission(null, new FileReference(fileId, scope));
    }

    /** Claims a verified image and commits its one-occurrence document transition and receipt. */
    @Transactional
    public NoteImageMutationResult finalizeImage(
            Long noteId,
            UUID fileId,
            UUID operationId,
            long expectedVersion,
            String fingerprint,
            Map<String, Object> candidate,
            FileSnapshot inspected) {
        Long userId = currentUserId();
        Note note = lockOwnedNote(noteId, userId);
        NoteImageMutationResult replay = replay(note, userId, operationId, FINALIZE, fingerprint);
        if (replay != null) return replay;
        if (note.getVersion() != expectedVersion) throw new NoteVersionConflictException();

        Map<String, Object> oldContent = note.getContent();
        imageReferencePolicy.validateFinalize(oldContent, candidate, fileId);
        Map<UUID, Integer> oldCounts = NoteImageReferences.count(oldContent);
        Map<UUID, Integer> newCounts = NoteImageReferences.count(candidate);
        if (oldCounts.containsKey(fileId)) throw new NoteImageReferenceConflictException();

        Set<UUID> affected = union(oldCounts.keySet(), newCounts.keySet());
        Map<UUID, NoteFile> associations = lockAssociations(userId, noteId, affected);
        NoteFile target = associations.get(fileId);
        if (target == null
                || target.getRole() != NoteFileRole.INLINE_IMAGE
                || !target.isPending()) {
            throw new NoteImageReferenceConflictException();
        }
        Set<UUID> liveOldReferences =
                noteFileRepository.findLiveInlineImageIds(userId, noteId, oldCounts.keySet());
        if (!liveOldReferences.containsAll(oldCounts.keySet())) {
            throw new NoteImageReferenceConflictException();
        }
        for (UUID existingId : oldCounts.keySet()) {
            NoteFile existing = associations.get(existingId);
            if (existing == null
                    || existing.getRole() != NoteFileRole.INLINE_IMAGE
                    || !existing.isLive()) {
                throw new NoteImageReferenceConflictException();
            }
        }
        requireVerifiedImage(fileId, inspected);

        FileReference reference =
                new FileReference(
                        fileId, NoteFileBinding.scope(userId, noteId, NoteFileRole.INLINE_IMAGE));
        if (fileService.claim(new ClaimFileCommand(reference)) != ClaimResult.CLAIMED) {
            throw new NoteImageReferenceConflictException();
        }

        target.attach(Instant.now());
        note.updateContent(candidate);
        note.touchMetadata();
        noteRepository.saveAndFlush(note);
        receiptRepository.insert(
                new NoteImageMutationReceipt(
                        operationId, noteId, FINALIZE, fingerprint, note.getVersion()));
        return mutationResult(userId, note, note.getVersion());
    }

    /**
     * Applies one atomic document removal and requests cleanup only for files with no references.
     */
    @Transactional
    public NoteImageMutationResult removeImages(
            Long noteId,
            UUID operationId,
            long expectedVersion,
            String fingerprint,
            Map<String, Object> candidate) {
        Long userId = currentUserId();
        Note note = lockOwnedNote(noteId, userId);
        NoteImageMutationResult replay = replay(note, userId, operationId, REMOVE, fingerprint);
        if (replay != null) return replay;
        if (note.getVersion() != expectedVersion) throw new NoteVersionConflictException();

        Map<String, Object> oldContent = note.getContent();
        imageReferencePolicy.validateRemove(oldContent, candidate);
        Map<UUID, Integer> oldCounts = NoteImageReferences.count(oldContent);
        Map<UUID, Integer> newCounts = NoteImageReferences.count(candidate);
        Set<UUID> affected = union(oldCounts.keySet(), newCounts.keySet());
        Map<UUID, NoteFile> associations = lockAssociations(userId, noteId, affected);
        Set<UUID> liveReferences =
                noteFileRepository.findLiveInlineImageIds(userId, noteId, oldCounts.keySet());
        if (!liveReferences.containsAll(oldCounts.keySet())) {
            throw new NoteImageReferenceConflictException();
        }

        Instant now = Instant.now();
        for (UUID fileId : oldCounts.keySet()) {
            NoteFile association = associations.get(fileId);
            if (association == null
                    || association.getRole() != NoteFileRole.INLINE_IMAGE
                    || !association.isLive()) {
                throw new NoteImageReferenceConflictException();
            }
            if (newCounts.getOrDefault(fileId, 0) == 0) {
                FileReference reference =
                        new FileReference(
                                fileId,
                                NoteFileBinding.scope(userId, noteId, NoteFileRole.INLINE_IMAGE));
                fileService.requestCleanup(new CleanupFileCommand(reference));
                association.remove(now);
            }
        }

        note.updateContent(candidate);
        note.touchMetadata();
        noteRepository.saveAndFlush(note);
        receiptRepository.insert(
                new NoteImageMutationReceipt(
                        operationId, noteId, REMOVE, fingerprint, note.getVersion()));
        return mutationResult(userId, note, note.getVersion());
    }

    /** Rechecks a raced write in a fresh transaction so an exact concurrent retry can replay. */
    @Transactional
    public NoteImageMutationResult replayAfterRace(
            Long noteId, UUID operationId, String kind, String fingerprint) {
        Long userId = currentUserId();
        Note note = lockOwnedNote(noteId, userId);
        return replay(note, userId, operationId, kind, fingerprint);
    }

    private NoteImageMutationResult replay(
            Note note, Long userId, UUID operationId, String kind, String fingerprint) {
        var receipt = receiptRepository.findForNote(note.getId(), operationId);
        if (receipt.isEmpty()) return null;
        var committed = receipt.orElseThrow();
        if (!kind.equals(committed.kind()) || !fingerprint.equals(committed.requestFingerprint())) {
            throw new NoteImageReferenceConflictException();
        }
        return mutationResult(userId, note, committed.committedVersion());
    }

    private Note mutationNote(Long noteId, Long userId) {
        return noteRepository
                .lockOwnedForTagWrite(noteId, userId)
                .orElseThrow(() -> new NoteNotFoundException(noteId));
    }

    private Note lockOwnedNote(Long noteId, Long userId) {
        return mutationNote(noteId, userId);
    }

    private Map<UUID, NoteFile> lockAssociations(Long userId, Long noteId, Set<UUID> fileIds) {
        if (fileIds.isEmpty()) return Map.of();
        Map<UUID, NoteFile> associations = new HashMap<>();
        noteFileRepository
                .lockOwnedInFileIdOrder(userId, noteId, fileIds)
                .forEach(association -> associations.put(association.getFileId(), association));
        if (associations.size() != fileIds.size()) throw new NoteImageReferenceConflictException();
        return associations;
    }

    private NoteImageMutationResult mutationResult(Long userId, Note note, long committedVersion) {
        Long noteId = note.getId();
        List<TagReference> tags =
                tagQueryService
                        .tagsForNotes(userId, List.of(noteId))
                        .getOrDefault(noteId, List.of());
        long attachmentCount =
                noteFileRepository
                        .countLiveByNoteIds(userId, List.of(noteId))
                        .getOrDefault(noteId, 0L);
        return new NoteImageMutationResult(committedVersion, note, tags, attachmentCount);
    }

    private Long currentUserId() {
        return currentUserProvider
                .getCurrentUserId()
                .orElseThrow(
                        () -> new InsufficientAuthenticationException("User is not authenticated"));
    }

    private static void requireVerifiedImage(UUID fileId, FileSnapshot inspected) {
        if (inspected == null
                || !fileId.equals(inspected.fileId())
                || inspected.lifecycle() != FileLifecycle.VERIFIED
                || inspected.metadata() == null
                || !IMAGE_FORMATS.contains(inspected.metadata().validatedFormat())) {
            throw new NoteImageReferenceConflictException();
        }
    }

    private static Set<UUID> union(Set<UUID> first, Set<UUID> second) {
        Set<UUID> ids = new HashSet<>(first);
        ids.addAll(second);
        return Set.copyOf(ids);
    }

    public record FinalizeAdmission(NoteImageMutationResult replay, FileReference reference) {}
}
