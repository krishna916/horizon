package com.krishnamurti.horizon.note.infrastructure;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.PrepareFileCommand;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.note.domain.NoteFile;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.IllegalTransactionStateException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(properties = "spring.jpa.hibernate.ddl-auto=validate")
@Import(TestcontainersConfiguration.class)
class NoteFilePersistenceIntegrationTest {

    @Autowired private JdbcTemplate jdbcTemplate;
    @Autowired private NoteFileRepository noteFileRepository;
    @Autowired private FileService fileService;
    @Autowired private PlatformTransactionManager transactionManager;

    @Test
    void migrationCreatesAssociationTableAndLookupIndexes() {
        assertThat(tableExists("note_file")).isTrue();
        assertThat(constraintExists("pk_note_file")).isTrue();
        assertThat(constraintExists("fk_note_file_file")).isTrue();
        assertThat(constraintExists("fk_note_file_note")).isTrue();
        assertThat(restrictiveForeignKeyTargets("fk_note_file_file", "file_metadata")).isTrue();
        assertThat(constraintExists("ck_note_file_role")).isTrue();
        assertThat(constraintExists("ck_note_file_attached_at")).isTrue();
        assertThat(constraintExists("ck_note_file_removed_at")).isTrue();
        assertThat(indexExists("idx_note_file_live")).isTrue();
        assertThat(indexExists("idx_note_file_pending")).isTrue();
    }

    @Test
    void databaseRejectsDuplicateFileIdsMissingParentsInvalidRolesAndImpossibleTimes() {
        Long ownerId = createUserId();
        Long noteId = insertNote(ownerId);
        UUID linkedFileId = prepareFile(ownerId);
        UUID unlinkedFileId = prepareFile(ownerId);
        Instant preparedAt = Instant.parse("2026-11-29T10:00:00Z");

        insertAssociation(linkedFileId, noteId, NoteFileRole.ATTACHMENT, preparedAt, null, null);
        assertThatThrownBy(
                        () ->
                                insertAssociation(
                                        linkedFileId,
                                        insertNote(ownerId),
                                        NoteFileRole.INLINE_IMAGE,
                                        preparedAt,
                                        null,
                                        null))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThatThrownBy(
                        () ->
                                insertAssociation(
                                        unlinkedFileId,
                                        Long.MAX_VALUE,
                                        NoteFileRole.ATTACHMENT,
                                        preparedAt,
                                        null,
                                        null))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThatThrownBy(
                        () ->
                                insertRaw(
                                        UUID.randomUUID(),
                                        noteId,
                                        "ATTACHMENT",
                                        preparedAt,
                                        null,
                                        null))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThatThrownBy(
                        () ->
                                insertRaw(
                                        unlinkedFileId,
                                        noteId,
                                        "UNSUPPORTED",
                                        preparedAt,
                                        null,
                                        null))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThatThrownBy(
                        () ->
                                insertRaw(
                                        unlinkedFileId,
                                        noteId,
                                        "ATTACHMENT",
                                        preparedAt,
                                        preparedAt.minusSeconds(1),
                                        null))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThatThrownBy(
                        () ->
                                insertRaw(
                                        unlinkedFileId,
                                        noteId,
                                        "ATTACHMENT",
                                        preparedAt,
                                        null,
                                        preparedAt))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThatThrownBy(
                        () ->
                                insertRaw(
                                        unlinkedFileId,
                                        noteId,
                                        "ATTACHMENT",
                                        preparedAt,
                                        preparedAt.plusSeconds(1),
                                        preparedAt))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void ownerScopedReadsExcludePendingAndRemovedFromOrderedResultsAndCounts() {
        Long ownerId = createUserId();
        Long otherOwnerId = createUserId();
        Long firstNoteId = insertNote(ownerId);
        Long secondNoteId = insertNote(ownerId);
        Long foreignNoteId = insertNote(otherOwnerId);
        Long deletedNoteId = insertNote(ownerId);
        jdbcTemplate.update("UPDATE note SET deleted_at = ? WHERE id = ?", now(), deletedNoteId);

        Instant preparedAt = Instant.parse("2026-11-29T10:00:00Z");
        Instant firstAttachedAt = preparedAt.plusSeconds(10);
        Instant secondAttachedAt = preparedAt.plusSeconds(20);
        UUID pendingFileId = prepareFile(ownerId);
        UUID firstLiveFileId = prepareFile(ownerId);
        UUID secondLiveFileId = prepareFile(ownerId);
        UUID inlineImageFileId = prepareFile(ownerId);
        UUID removedFileId = prepareFile(ownerId);
        UUID secondNoteFileId = prepareFile(ownerId);
        UUID foreignFileId = prepareFile(otherOwnerId);
        UUID deletedNoteFileId = prepareFile(ownerId);

        insertAssociation(
                pendingFileId, firstNoteId, NoteFileRole.ATTACHMENT, preparedAt, null, null);
        insertAssociation(
                firstLiveFileId,
                firstNoteId,
                NoteFileRole.ATTACHMENT,
                preparedAt,
                firstAttachedAt,
                null);
        insertAssociation(
                secondLiveFileId,
                firstNoteId,
                NoteFileRole.ATTACHMENT,
                preparedAt,
                secondAttachedAt,
                null);
        insertAssociation(
                inlineImageFileId,
                firstNoteId,
                NoteFileRole.INLINE_IMAGE,
                preparedAt,
                firstAttachedAt,
                null);
        insertAssociation(
                removedFileId,
                firstNoteId,
                NoteFileRole.ATTACHMENT,
                preparedAt,
                firstAttachedAt,
                secondAttachedAt);
        insertAssociation(
                secondNoteFileId,
                secondNoteId,
                NoteFileRole.ATTACHMENT,
                preparedAt,
                firstAttachedAt,
                null);
        insertAssociation(
                foreignFileId,
                foreignNoteId,
                NoteFileRole.ATTACHMENT,
                preparedAt,
                firstAttachedAt,
                null);
        insertAssociation(
                deletedNoteFileId,
                deletedNoteId,
                NoteFileRole.ATTACHMENT,
                preparedAt,
                firstAttachedAt,
                null);

        assertThat(noteFileRepository.findLive(ownerId, firstNoteId))
                .extracting(NoteFile::getFileId)
                .containsExactly(firstLiveFileId, secondLiveFileId);
        assertThat(
                        noteFileRepository.countLiveByNoteIds(
                                ownerId,
                                List.of(firstNoteId, secondNoteId, foreignNoteId, deletedNoteId)))
                .containsExactlyInAnyOrderEntriesOf(Map.of(firstNoteId, 2L, secondNoteId, 1L));
        assertThat(noteFileRepository.findOwned(ownerId, firstNoteId, pendingFileId))
                .get()
                .extracting(NoteFile::getAttachedAt)
                .isNull();
        assertThat(noteFileRepository.findOwned(ownerId, firstNoteId, removedFileId))
                .get()
                .extracting(NoteFile::getRemovedAt)
                .isEqualTo(secondAttachedAt);
        assertThat(noteFileRepository.findOwned(otherOwnerId, firstNoteId, firstLiveFileId))
                .isEmpty();
        assertThat(noteFileRepository.findLive(ownerId, deletedNoteId)).isEmpty();
        assertThat(
                        jdbcTemplate.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE file_id = ?",
                                Long.class,
                                removedFileId))
                .isEqualTo(1L);
    }

    @Test
    void associationForeignKeysRestrictParentAndFileDeletion() {
        Long ownerId = createUserId();
        Long noteId = insertNote(ownerId);
        UUID fileId = prepareFile(ownerId);
        Instant now = Instant.parse("2026-11-29T10:00:00Z");
        insertAssociation(fileId, noteId, NoteFileRole.ATTACHMENT, now, now, null);

        assertThatThrownBy(() -> jdbcTemplate.update("DELETE FROM note WHERE id = ?", noteId))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void mutationLocksRequireCallerTransaction() {
        assertThatThrownBy(() -> noteFileRepository.lockOwned(1L, 1L, UUID.randomUUID()))
                .isInstanceOf(IllegalTransactionStateException.class);
    }

    private void insertAssociation(
            UUID fileId,
            Long noteId,
            NoteFileRole role,
            Instant preparedAt,
            Instant attachedAt,
            Instant removedAt) {
        NoteFile association = NoteFile.prepare(fileId, noteId, role, preparedAt);
        if (attachedAt != null) {
            association.attach(attachedAt);
        }
        if (removedAt != null) {
            association.remove(removedAt);
        }
        new TransactionTemplate(transactionManager)
                .executeWithoutResult(status -> noteFileRepository.insert(association));
    }

    private void insertRaw(
            UUID fileId,
            Long noteId,
            String role,
            Instant preparedAt,
            Instant attachedAt,
            Instant removedAt) {
        jdbcTemplate.update(
                "INSERT INTO note_file (file_id, note_id, role, prepared_at, attached_at,"
                        + " removed_at) VALUES (?, ?, ?, ?, ?, ?)",
                fileId,
                noteId,
                role,
                Timestamp.from(preparedAt),
                attachedAt == null ? null : Timestamp.from(attachedAt),
                removedAt == null ? null : Timestamp.from(removedAt));
    }

    private UUID prepareFile(Long ownerId) {
        return new TransactionTemplate(transactionManager)
                .execute(
                        status ->
                                fileService
                                        .prepare(
                                                new PrepareFileCommand(
                                                        UUID.randomUUID(),
                                                        new FileScope(
                                                                ownerId, "note", "0".repeat(64)),
                                                        new FileDescriptor(
                                                                "attachment.txt",
                                                                "text/plain",
                                                                1,
                                                                "a".repeat(64))))
                                        .fileId());
    }

    private Long createUserId() {
        return jdbcTemplate.queryForObject(
                "INSERT INTO users (email, password_hash, first_name, last_name, created_at,"
                    + " updated_at) VALUES (?, 'test-hash', 'Test', 'Owner', ?, ?) RETURNING id",
                Long.class,
                UUID.randomUUID() + "@example.com",
                now(),
                now());
    }

    private Long insertNote(Long ownerId) {
        return jdbcTemplate.queryForObject(
                "INSERT INTO note (user_id, inbox, created_at, updated_at) VALUES (?, FALSE, ?, ?)"
                        + " RETURNING id",
                Long.class,
                ownerId,
                now(),
                now());
    }

    private static OffsetDateTime now() {
        return OffsetDateTime.now(ZoneOffset.UTC);
    }

    private boolean constraintExists(String name) {
        return Boolean.TRUE.equals(
                jdbcTemplate.queryForObject(
                        "SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = ?)",
                        Boolean.class,
                        name));
    }

    private boolean indexExists(String name) {
        return Boolean.TRUE.equals(
                jdbcTemplate.queryForObject(
                        "SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = ?)",
                        Boolean.class,
                        name));
    }

    private boolean restrictiveForeignKeyTargets(String name, String table) {
        return Boolean.TRUE.equals(
                jdbcTemplate.queryForObject(
                        "SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = ? "
                                + "AND contype = 'f' AND confrelid = to_regclass(?) "
                                + "AND confdeltype = 'r')",
                        Boolean.class,
                        name,
                        table));
    }

    private boolean tableExists(String table) {
        return Boolean.TRUE.equals(
                jdbcTemplate.queryForObject(
                        "SELECT to_regclass(?) IS NOT NULL", Boolean.class, table));
    }
}
