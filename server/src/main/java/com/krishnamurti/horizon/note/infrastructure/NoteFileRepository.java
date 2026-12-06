package com.krishnamurti.horizon.note.infrastructure;

import com.krishnamurti.horizon.note.domain.NoteFile;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import jakarta.persistence.EntityManager;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Owner-scoped persistence for Note-to-File association facts. */
@Repository
public class NoteFileRepository {

    private static final String OWNED_ASSOCIATION_SQL =
            "SELECT note_file.* FROM note_file "
                    + "JOIN note ON note.id = note_file.note_id "
                    + "WHERE note.user_id = :userId AND note.deleted_at IS NULL "
                    + "AND note_file.note_id = :noteId AND note_file.file_id = :fileId";

    private static final String LOCK_OWNED_ASSOCIATION_SQL =
            OWNED_ASSOCIATION_SQL + " FOR UPDATE OF note_file";

    private static final String LOCK_OWNED_ASSOCIATIONS_IN_ORDER_SQL =
            "SELECT note_file.* FROM note_file "
                    + "JOIN note ON note.id = note_file.note_id "
                    + "WHERE note.user_id = :userId AND note.deleted_at IS NULL "
                    + "AND note_file.note_id = :noteId AND note_file.file_id IN (:fileIds) "
                    + "ORDER BY note_file.file_id FOR UPDATE OF note_file";

    private static final String LIVE_ASSOCIATIONS_SQL =
            "SELECT note_file.* FROM note_file "
                    + "JOIN note ON note.id = note_file.note_id "
                    + "WHERE note.user_id = :userId AND note.deleted_at IS NULL "
                    + "AND note_file.note_id = :noteId AND note_file.attached_at IS NOT NULL "
                    + "AND note_file.removed_at IS NULL AND note_file.role = 'ATTACHMENT' "
                    + "ORDER BY note_file.attached_at, note_file.file_id";

    private static final String PENDING_UPLOAD_PRUNE_SQL =
            "SELECT note_file.* FROM note_file "
                    + "JOIN note ON note.id = note_file.note_id "
                    + "WHERE note.user_id = :userId AND note.deleted_at IS NULL "
                    + "AND note_file.note_id = :noteId AND note_file.attached_at IS NULL "
                    + "AND note_file.removed_at IS NULL AND note_file.role = :role "
                    + "ORDER BY note_file.prepared_at, note_file.file_id "
                    + "LIMIT :limit OFFSET :offset";

    private static final String LIVE_COUNTS_SQL =
            "SELECT note_file.note_id, COUNT(*) AS attachment_count FROM note_file "
                    + "JOIN note ON note.id = note_file.note_id "
                    + "WHERE note.user_id = :userId AND note.deleted_at IS NULL "
                    + "AND note_file.note_id IN (:noteIds) "
                    + "AND note_file.attached_at IS NOT NULL AND note_file.removed_at IS NULL "
                    + "AND note_file.role = 'ATTACHMENT' "
                    + "GROUP BY note_file.note_id ORDER BY note_file.note_id";

    private static final String LIVE_INLINE_IMAGE_IDS_SQL =
            "SELECT note_file.file_id FROM note_file "
                    + "JOIN note ON note.id = note_file.note_id "
                    + "WHERE note.user_id = :userId AND note.deleted_at IS NULL "
                    + "AND note_file.note_id = :noteId AND note_file.file_id IN (:fileIds) "
                    + "AND note_file.attached_at IS NOT NULL AND note_file.removed_at IS NULL "
                    + "AND note_file.role = 'INLINE_IMAGE'";

    private final EntityManager entityManager;
    private final NamedParameterJdbcTemplate namedParameterJdbcTemplate;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteFileRepository(
            EntityManager entityManager, NamedParameterJdbcTemplate namedParameterJdbcTemplate) {
        this.entityManager = entityManager;
        this.namedParameterJdbcTemplate = namedParameterJdbcTemplate;
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void insert(NoteFile association) {
        entityManager.persist(association);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void deletePending(NoteFile association) {
        if (!association.isPending()) {
            throw new IllegalArgumentException(
                    "only a pending Note File association can be pruned");
        }
        entityManager.remove(association);
    }

    @Transactional(readOnly = true)
    public Optional<NoteFile> findOwned(Long userId, Long noteId, UUID fileId) {
        return queryAssociation(OWNED_ASSOCIATION_SQL, userId, noteId, fileId);
    }

    /** Locks an association after its owning Note has already been locked by the caller. */
    @Transactional(propagation = Propagation.MANDATORY)
    public Optional<NoteFile> lockOwned(Long userId, Long noteId, UUID fileId) {
        return queryAssociation(LOCK_OWNED_ASSOCIATION_SQL, userId, noteId, fileId);
    }

    /** Locks image associations in stable File ID order after the owning Note lock. */
    @Transactional(propagation = Propagation.MANDATORY)
    public List<NoteFile> lockOwnedInFileIdOrder(
            Long userId, Long noteId, Collection<UUID> fileIds) {
        if (fileIds.isEmpty()) return List.of();
        return entityManager
                .createNativeQuery(LOCK_OWNED_ASSOCIATIONS_IN_ORDER_SQL, NoteFile.class)
                .setParameter("userId", userId)
                .setParameter("noteId", noteId)
                .setParameter("fileIds", List.copyOf(fileIds))
                .getResultList();
    }

    @Transactional(readOnly = true)
    public List<NoteFile> findLive(Long userId, Long noteId) {
        return entityManager
                .createNativeQuery(LIVE_ASSOCIATIONS_SQL, NoteFile.class)
                .setParameter("userId", userId)
                .setParameter("noteId", noteId)
                .getResultList();
    }

    @Transactional(readOnly = true)
    public List<NoteFile> findPendingForPruning(
            Long userId, Long noteId, NoteFileRole role, long offset, int limit) {
        return entityManager
                .createNativeQuery(PENDING_UPLOAD_PRUNE_SQL, NoteFile.class)
                .setParameter("userId", userId)
                .setParameter("noteId", noteId)
                .setParameter("role", role.name())
                .setParameter("offset", offset)
                .setParameter("limit", limit)
                .getResultList();
    }

    @Transactional(readOnly = true)
    public Map<Long, Long> countLiveByNoteIds(Long userId, Collection<Long> noteIds) {
        if (noteIds.isEmpty()) {
            return Map.of();
        }

        Map<Long, Long> counts = new LinkedHashMap<>();
        List<Map.Entry<Long, Long>> rows =
                namedParameterJdbcTemplate.query(
                        LIVE_COUNTS_SQL,
                        new MapSqlParameterSource()
                                .addValue("userId", userId)
                                .addValue("noteIds", List.copyOf(noteIds)),
                        (resultSet, rowNumber) ->
                                Map.entry(
                                        resultSet.getLong("note_id"),
                                        resultSet.getLong("attachment_count")));
        rows.forEach(entry -> counts.put(entry.getKey(), entry.getValue()));
        return Map.copyOf(counts);
    }

    /** Returns live, owner-scoped inline image references in one batched query. */
    @Transactional(readOnly = true)
    public Set<UUID> findLiveInlineImageIds(Long userId, Long noteId, Collection<UUID> fileIds) {
        if (fileIds.isEmpty()) {
            return Set.of();
        }

        List<UUID> ids =
                namedParameterJdbcTemplate.query(
                        LIVE_INLINE_IMAGE_IDS_SQL,
                        new MapSqlParameterSource()
                                .addValue("userId", userId)
                                .addValue("noteId", noteId)
                                .addValue("fileIds", List.copyOf(fileIds)),
                        (resultSet, rowNumber) -> resultSet.getObject("file_id", UUID.class));
        return Set.copyOf(ids);
    }

    private Optional<NoteFile> queryAssociation(String sql, Long userId, Long noteId, UUID fileId) {
        List<?> result =
                entityManager
                        .createNativeQuery(sql, NoteFile.class)
                        .setParameter("userId", userId)
                        .setParameter("noteId", noteId)
                        .setParameter("fileId", fileId)
                        .getResultList();
        return result.stream().map(NoteFile.class::cast).findFirst();
    }
}
