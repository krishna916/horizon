package com.krishnamurti.horizon.note.infrastructure;

import com.krishnamurti.horizon.note.application.NoteImageMutationReceipt;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcOperations;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Persists durable operation receipts inside the owning Note mutation transaction. */
@Repository
public class NoteImageMutationReceiptRepository {

    private static final String FIND_FOR_NOTE_SQL =
            "SELECT operation_id, note_id, kind, request_fingerprint, committed_version "
                    + "FROM note_image_mutation_receipt WHERE note_id = ? AND operation_id = ?";

    private final JdbcOperations jdbcOperations;

    public NoteImageMutationReceiptRepository(JdbcOperations jdbcOperations) {
        this.jdbcOperations = jdbcOperations;
    }

    /** The caller must lock and authorize the owning Note before reading its receipt. */
    @Transactional(propagation = Propagation.MANDATORY, readOnly = true)
    public Optional<NoteImageMutationReceipt> findForNote(Long noteId, UUID operationId) {
        List<NoteImageMutationReceipt> rows =
                jdbcOperations.query(
                        FIND_FOR_NOTE_SQL,
                        (resultSet, rowNumber) ->
                                new NoteImageMutationReceipt(
                                        resultSet.getObject("operation_id", UUID.class),
                                        resultSet.getObject("note_id", Long.class),
                                        resultSet.getString("kind"),
                                        resultSet.getString("request_fingerprint"),
                                        resultSet.getLong("committed_version")),
                        noteId,
                        operationId);
        return rows.stream().findFirst();
    }

    /** A global operation UUID collision must fail the enclosing transaction. */
    @Transactional(propagation = Propagation.MANDATORY)
    public void insert(NoteImageMutationReceipt receipt) {
        jdbcOperations.update(
                "INSERT INTO note_image_mutation_receipt (operation_id, note_id, kind,"
                        + " request_fingerprint, committed_version, created_at)"
                        + " VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
                receipt.operationId(),
                receipt.noteId(),
                receipt.kind(),
                receipt.requestFingerprint(),
                receipt.committedVersion());
    }
}
