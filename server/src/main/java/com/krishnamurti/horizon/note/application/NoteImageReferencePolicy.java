package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.note.domain.NoteContentPolicy;
import com.krishnamurti.horizon.note.domain.NoteImageReferences;
import com.krishnamurti.horizon.note.infrastructure.NoteFileRepository;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;

/** Applies Note image occurrence rules at the Note mutation boundary. */
@Service
public class NoteImageReferencePolicy {

    private final NoteFileRepository noteFileRepository;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborator is a private final Spring-managed dependency.")
    public NoteImageReferencePolicy(NoteFileRepository noteFileRepository) {
        this.noteFileRepository = noteFileRepository;
    }

    /** New Notes can only acquire image references through the dedicated finalize transition. */
    public void validateCreate(Map<String, Object> content) {
        if (!NoteImageReferences.count(NoteContentPolicy.validateAndCopy(content)).isEmpty()) {
            throw new NoteImageReferenceConflictException();
        }
    }

    /** Normal PATCH can reorder or duplicate live references, but cannot add or remove one. */
    public void validatePatch(
            Long userId,
            Long noteId,
            Map<String, Object> oldDocument,
            Map<String, Object> newDocument) {
        Map<UUID, Integer> oldCounts =
                NoteImageReferences.count(NoteContentPolicy.validateAndCopy(oldDocument));
        Map<UUID, Integer> newCounts =
                NoteImageReferences.count(NoteContentPolicy.validateAndCopy(newDocument));

        for (Map.Entry<UUID, Integer> entry : oldCounts.entrySet()) {
            if (newCounts.getOrDefault(entry.getKey(), 0) < entry.getValue()) {
                throw new NoteImageReferenceConflictException();
            }
        }

        if (newCounts.isEmpty()) return;
        Set<UUID> live =
                noteFileRepository.findLiveInlineImageIds(userId, noteId, newCounts.keySet());
        if (!live.containsAll(newCounts.keySet())) {
            throw new NoteImageReferenceConflictException();
        }
    }

    /** A finalize transition adds exactly one occurrence of its target and preserves all others. */
    public void validateFinalize(
            Map<String, Object> oldDocument, Map<String, Object> newDocument, UUID targetFileId) {
        Map<UUID, Integer> oldCounts =
                NoteImageReferences.count(NoteContentPolicy.validateAndCopy(oldDocument));
        Map<UUID, Integer> newCounts =
                NoteImageReferences.count(NoteContentPolicy.validateAndCopy(newDocument));
        if (newCounts.getOrDefault(targetFileId, 0)
                != oldCounts.getOrDefault(targetFileId, 0) + 1) {
            throw new NoteImageReferenceConflictException();
        }
        for (UUID fileId : union(oldCounts, newCounts)) {
            if (!fileId.equals(targetFileId)
                    && !oldCounts
                            .getOrDefault(fileId, 0)
                            .equals(newCounts.getOrDefault(fileId, 0))) {
                throw new NoteImageReferenceConflictException();
            }
        }
    }

    /** A remove transition must reduce at least one occurrence and cannot add any. */
    public void validateRemove(Map<String, Object> oldDocument, Map<String, Object> newDocument) {
        Map<UUID, Integer> oldCounts =
                NoteImageReferences.count(NoteContentPolicy.validateAndCopy(oldDocument));
        Map<UUID, Integer> newCounts =
                NoteImageReferences.count(NoteContentPolicy.validateAndCopy(newDocument));
        boolean decreased = false;
        for (UUID fileId : union(oldCounts, newCounts)) {
            int oldCount = oldCounts.getOrDefault(fileId, 0);
            int newCount = newCounts.getOrDefault(fileId, 0);
            if (newCount > oldCount) throw new NoteImageReferenceConflictException();
            decreased |= newCount < oldCount;
        }
        if (!decreased) throw new NoteImageReferenceConflictException();
    }

    private static Set<UUID> union(Map<UUID, Integer> first, Map<UUID, Integer> second) {
        Set<UUID> ids = new HashSet<>(first.keySet());
        ids.addAll(second.keySet());
        return ids;
    }
}
