package com.krishnamurti.horizon.note.infrastructure;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.note.application.NoteImageMutationReceipt;
import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.note.domain.NoteCreationIntent;
import com.krishnamurti.horizon.user.application.UserCommandService;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest
@Import(TestcontainersConfiguration.class)
class NoteImageMutationReceiptIntegrationTest {

    @Autowired private JdbcTemplate jdbcTemplate;
    @Autowired private NoteImageMutationReceiptRepository receiptRepository;
    @Autowired private NoteRepository noteRepository;
    @Autowired private UserCommandService userCommandService;
    @Autowired private PlatformTransactionManager transactionManager;

    private TransactionTemplate transactions;

    @BeforeEach
    void setUp() {
        transactions = new TransactionTemplate(transactionManager);
    }

    @Test
    void receiptIsScopedToNoteAndOperationIdIsGloballyUnique() {
        Long ownerId = createUserId();
        Long firstNoteId = createNote(ownerId);
        Long secondNoteId = createNote(ownerId);
        UUID operationId = UUID.randomUUID();
        NoteImageMutationReceipt receipt = receipt(operationId, firstNoteId);

        transactions.executeWithoutResult(status -> receiptRepository.insert(receipt));

        assertThat(find(firstNoteId, operationId)).contains(receipt);
        assertThat(find(secondNoteId, operationId)).isEmpty();
        assertThatThrownBy(
                        () ->
                                transactions.executeWithoutResult(
                                        status ->
                                                receiptRepository.insert(
                                                        receipt(operationId, secondNoteId))))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThat(find(firstNoteId, operationId)).contains(receipt);
        assertThat(find(secondNoteId, operationId)).isEmpty();
    }

    @Test
    void transactionFailureRollsBackReceiptAndTrashDoesNotPruneIt() {
        Long ownerId = createUserId();
        Long noteId = createNote(ownerId);
        UUID rolledBackId = UUID.randomUUID();
        UUID retainedId = UUID.randomUUID();

        assertThatThrownBy(
                        () ->
                                transactions.executeWithoutResult(
                                        status -> {
                                            receiptRepository.insert(receipt(rolledBackId, noteId));
                                            throw new IllegalStateException("fail after receipt");
                                        }))
                .isInstanceOf(IllegalStateException.class);
        assertThat(find(noteId, rolledBackId)).isEmpty();

        transactions.executeWithoutResult(
                status -> receiptRepository.insert(receipt(retainedId, noteId)));
        jdbcTemplate.update("UPDATE note SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?", noteId);
        assertThat(find(noteId, retainedId)).isPresent();
    }

    @Test
    void twoNotesRacingForTheSameOperationIdHaveOnlyOneReceipt() throws Exception {
        Long ownerId = createUserId();
        Long firstNoteId = createNote(ownerId);
        Long secondNoteId = createNote(ownerId);
        UUID operationId = UUID.randomUUID();
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            List<Callable<Boolean>> claims =
                    List.of(firstNoteId, secondNoteId).stream()
                            .<Callable<Boolean>>map(
                                    noteId ->
                                            () -> {
                                                ready.countDown();
                                                if (!start.await(10, TimeUnit.SECONDS))
                                                    return false;
                                                try {
                                                    transactions.executeWithoutResult(
                                                            status ->
                                                                    receiptRepository.insert(
                                                                            receipt(
                                                                                    operationId,
                                                                                    noteId)));
                                                    return true;
                                                } catch (
                                                        DataIntegrityViolationException exception) {
                                                    return false;
                                                }
                                            })
                            .toList();
            List<Future<Boolean>> results = claims.stream().map(executor::submit).toList();
            assertThat(ready.await(10, TimeUnit.SECONDS)).isTrue();
            start.countDown();
            long successes =
                    results.stream().map(this::getResult).filter(Boolean::booleanValue).count();

            assertThat(successes).isEqualTo(1);
            assertThat(
                            jdbcTemplate.queryForObject(
                                    "SELECT COUNT(*) FROM note_image_mutation_receipt WHERE"
                                            + " operation_id = ?",
                                    Integer.class,
                                    operationId))
                    .isEqualTo(1);
        } finally {
            start.countDown();
            executor.shutdownNow();
            assertThat(executor.awaitTermination(10, TimeUnit.SECONDS)).isTrue();
        }
    }

    @Test
    void schemaEnforcesKindFingerprintVersionForeignKeyAndParentLookupIndex() {
        Long ownerId = createUserId();
        Long noteId = createNote(ownerId);
        UUID operationId = UUID.randomUUID();

        assertThatThrownBy(() -> insertRaw(operationId, noteId, "OTHER", "a".repeat(64), 1L))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThatThrownBy(
                        () -> insertRaw(UUID.randomUUID(), noteId, "FINALIZE", "not-a-digest", 1L))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThatThrownBy(
                        () -> insertRaw(UUID.randomUUID(), noteId, "REMOVE", "b".repeat(64), -1L))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThatThrownBy(
                        () ->
                                insertRaw(
                                        UUID.randomUUID(),
                                        Long.MAX_VALUE,
                                        "REMOVE",
                                        "c".repeat(64),
                                        1L))
                .isInstanceOf(DataIntegrityViolationException.class);

        assertThat(
                        jdbcTemplate.queryForObject(
                                "SELECT COUNT(*) FROM pg_indexes WHERE schemaname ="
                                        + " current_schema() AND indexname ="
                                        + " 'idx_note_image_mutation_receipt_note_id'",
                                Integer.class))
                .isEqualTo(1);
    }

    private Optional<NoteImageMutationReceipt> find(Long noteId, UUID operationId) {
        return transactions.execute(status -> receiptRepository.findForNote(noteId, operationId));
    }

    private void insertRaw(
            UUID operationId, Long noteId, String kind, String fingerprint, long committedVersion) {
        transactions.executeWithoutResult(
                status ->
                        jdbcTemplate.update(
                                "INSERT INTO note_image_mutation_receipt (operation_id, note_id,"
                                    + " kind, request_fingerprint, committed_version, created_at)"
                                    + " VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
                                operationId,
                                noteId,
                                kind,
                                fingerprint,
                                committedVersion));
    }

    private static NoteImageMutationReceipt receipt(UUID operationId, Long noteId) {
        return new NoteImageMutationReceipt(operationId, noteId, "FINALIZE", "a".repeat(64), 1L);
    }

    private Long createNote(Long ownerId) {
        return noteRepository
                .saveAndFlush(Note.create(ownerId, "Receipt", null, NoteCreationIntent.FILE_FIRST))
                .getId();
    }

    private Long createUserId() {
        String suffix = UUID.randomUUID().toString();
        return userCommandService
                .register("note-image-receipt-" + suffix + "@example.com", "StrongPassword123!")
                .id();
    }

    private boolean getResult(Future<Boolean> future) {
        try {
            return future.get(20, TimeUnit.SECONDS);
        } catch (Exception exception) {
            throw new AssertionError(exception);
        }
    }
}
