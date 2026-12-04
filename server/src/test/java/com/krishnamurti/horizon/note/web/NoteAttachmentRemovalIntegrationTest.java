package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.FileRecoveryWorker;
import com.krishnamurti.horizon.file.application.RecordingObjectStorage;
import com.krishnamurti.horizon.file.application.port.ObjectKey;
import com.krishnamurti.horizon.file.application.port.ObjectStorageException;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest(properties = "horizon.file.recovery.enabled=false")
@AutoConfigureMockMvc
@Import({TestcontainersConfiguration.class, FileApplicationTestConfiguration.class})
@DirtiesContext(classMode = DirtiesContext.ClassMode.BEFORE_CLASS)
class NoteAttachmentRemovalIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");

    @Autowired private MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private RecordingObjectStorage storage;
    @Autowired private FileRecoveryWorker recoveryWorker;

    private Cookie ownerCookie;

    @BeforeEach
    void createOwnerSessionAndResetStorage() throws Exception {
        storage.reset();
        String email = UUID.randomUUID() + "@example.com";
        userCommandService.register(email, PASSWORD);
        ownerCookie = login(email);
    }

    @Test
    void detachUsesExpectedVersionAndExactReplayDoesNotAdvanceAgain() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "detach.webp");

        mockMvc.perform(removeRequest(noteId, fileId, ownerCookie, 1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(noteId))
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.attachmentCount").value(0));
        assertThat(
                        jdbc.queryForObject(
                                "SELECT removed_at IS NOT NULL FROM note_file WHERE file_id ="
                                        + " ?::uuid",
                                Boolean.class,
                                fileId))
                .isTrue();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT cleanup_requested_at IS NOT NULL FROM file_metadata WHERE"
                                        + " id = ?::uuid",
                                Boolean.class,
                                fileId))
                .isTrue();

        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items").isEmpty());
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());

        mockMvc.perform(removeRequest(noteId, fileId, ownerCookie, 1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.attachmentCount").value(0));
        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isEqualTo(2L);
        assertThat(storage.deleteCount()).isZero();

        String nextFile = prepareTransferAndFinalize(noteId, "stale-detach.webp", 2);
        mockMvc.perform(removeRequest(noteId, nextFile, ownerCookie, 1))
                .andExpect(status().isConflict());
        assertThat(
                        jdbc.queryForObject(
                                "SELECT removed_at IS NULL FROM note_file WHERE file_id ="
                                        + " ?::uuid",
                                Boolean.class,
                                nextFile))
                .isTrue();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT cleanup_requested_at IS NULL FROM file_metadata WHERE"
                                        + " id = ?::uuid",
                                Boolean.class,
                                nextFile))
                .isTrue();
    }

    @Test
    void pendingForeignAndWrongRoleFilesCannotBeDetached() throws Exception {
        long noteId = createNote();
        String pending = prepare(noteId, "pending.webp");
        mockMvc.perform(removeRequest(noteId, pending, ownerCookie, 0))
                .andExpect(status().isNotFound());
        assertThat(cleanupRequested(pending)).isFalse();

        String attached = prepareTransferAndFinalize(noteId, "owned.webp");
        String foreignEmail = UUID.randomUUID() + "@example.com";
        userCommandService.register(foreignEmail, PASSWORD);
        Cookie foreignCookie = login(foreignEmail);
        mockMvc.perform(removeRequest(noteId, attached, foreignCookie, 1))
                .andExpect(status().isNotFound());
        assertThat(cleanupRequested(attached)).isFalse();

        jdbc.update("UPDATE note_file SET role = 'INLINE_IMAGE' WHERE file_id = ?::uuid", attached);
        mockMvc.perform(removeRequest(noteId, attached, ownerCookie, 1))
                .andExpect(status().isNotFound());
        assertThat(cleanupRequested(attached)).isFalse();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT removed_at IS NULL FROM note_file WHERE file_id ="
                                        + " ?::uuid",
                                Boolean.class,
                                attached))
                .isTrue();
    }

    @Test
    void fileCleanupAndDetachRollBackTogetherWhenNoteMutationFails() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "rollback.webp");
        jdbc.execute(
                "CREATE OR REPLACE FUNCTION reject_note_attachment_detach() RETURNS trigger AS $$"
                        + " BEGIN IF NEW.version > OLD.version THEN RAISE EXCEPTION 'forced detach"
                        + " failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql");
        jdbc.execute(
                "CREATE TRIGGER reject_note_attachment_detach BEFORE UPDATE ON note FOR EACH ROW"
                        + " EXECUTE FUNCTION reject_note_attachment_detach()");
        try {
            mockMvc.perform(removeRequest(noteId, fileId, ownerCookie, 1))
                    .andExpect(status().isInternalServerError());
        } finally {
            jdbc.execute("DROP TRIGGER IF EXISTS reject_note_attachment_detach ON note");
            jdbc.execute("DROP FUNCTION IF EXISTS reject_note_attachment_detach()");
        }

        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isEqualTo(1L);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT removed_at IS NULL FROM note_file WHERE file_id ="
                                        + " ?::uuid",
                                Boolean.class,
                                fileId))
                .isTrue();
        assertThat(cleanupRequested(fileId)).isFalse();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                Boolean.class,
                                fileId))
                .isTrue();
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                .cookie(ownerCookie))
                .andExpect(status().isOk());
        assertThat(storage.deleteCount()).isZero();
    }

    @Test
    void committedDetachStaysPrivateAcrossWorkerFailureAndRetry() throws Exception {
        long noteId = createNote();
        String previousFileId = prepareTransferAndFinalize(noteId, "previous-cleanup.webp");
        String previousObjectKey = storage.lastPut().key().value();
        mockMvc.perform(removeRequest(noteId, previousFileId, ownerCookie, 1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2));
        jdbc.update(
                "UPDATE file_transfer_attempt SET next_cleanup_at = now() - interval '1 minute'"
                        + " WHERE file_id = ?::uuid",
                previousFileId);

        String fileId = prepareTransferAndFinalize(noteId, "retry-cleanup.webp", 2);
        String targetObjectKey = storage.lastPut().key().value();
        mockMvc.perform(removeRequest(noteId, fileId, ownerCookie, 3))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(4));
        assertThat(storage.deleteCount()).isZero();

        AtomicBoolean failOnce = new AtomicBoolean(true);
        AtomicInteger targetDeleteAttempts = new AtomicInteger();
        storage.deleteHook(
                key -> {
                    if (key.value().equals(targetObjectKey)) {
                        targetDeleteAttempts.incrementAndGet();
                    }
                    if (key.value().equals(targetObjectKey) && failOnce.getAndSet(false)) {
                        throw new ObjectStorageException("simulated cleanup provider failure");
                    }
                });
        recoveryWorker.runCycle();
        assertThat(targetDeleteAttempts).hasValue(1);
        assertThat(storage.head(new ObjectKey(previousObjectKey)).found()).isFalse();
        assertThat(storage.head(new ObjectKey(targetObjectKey)).found()).isTrue();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT cleanup_confirmed_at IS NOT NULL FROM"
                                        + " file_transfer_attempt WHERE file_id = ?::uuid",
                                Boolean.class,
                                previousFileId))
                .isTrue();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT last_cleanup_error_code = 'STORAGE_UNAVAILABLE' AND"
                                        + " object_key IS NOT NULL AND cleanup_confirmed_at IS NULL"
                                        + " FROM file_transfer_attempt WHERE file_id = ?::uuid",
                                Boolean.class,
                                fileId))
                .isTrue();
        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items").isEmpty());
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());

        jdbc.update(
                "UPDATE file_transfer_attempt SET next_cleanup_at = now() - interval '1 second'"
                        + " WHERE file_id = ?::uuid",
                fileId);
        recoveryWorker.runCycle();
        assertThat(targetDeleteAttempts).hasValue(2);
        assertThat(storage.head(new ObjectKey(targetObjectKey)).found()).isFalse();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT cleanup_confirmed_at IS NOT NULL FROM"
                                        + " file_transfer_attempt WHERE file_id = ?::uuid",
                                Boolean.class,
                                fileId))
                .isTrue();
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());
    }

    @Test
    void finalizeAndSoftDeleteSerializeWithoutLeavingAClaimedOrphan() throws Exception {
        long noteId = createNote();
        String fileId = prepareAndTransfer(noteId, "race.webp");
        CountDownLatch start = new CountDownLatch(1);

        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var finalize =
                    executor.submit(
                            () -> {
                                start.await();
                                return mockMvc.perform(finalizeRequest(noteId, fileId, 0))
                                        .andReturn();
                            });
            var deleteNote =
                    executor.submit(
                            () -> {
                                start.await();
                                return mockMvc.perform(
                                                delete("/api/v1/notes/{id}", noteId)
                                                        .cookie(ownerCookie)
                                                        .header("X-Expected-Version", 0))
                                        .andReturn();
                            });
            start.countDown();
            MvcResult finalized = finalize.get();
            MvcResult deleted = deleteNote.get();

            if (deleted.getResponse().getStatus() == 200) {
                assertThat(finalized.getResponse().getStatus()).isEqualTo(404);
                assertThat(
                                jdbc.queryForObject(
                                        "SELECT deleted_at IS NOT NULL FROM note WHERE id = ?",
                                        Boolean.class,
                                        noteId))
                        .isTrue();
                assertThat(
                                jdbc.queryForObject(
                                        "SELECT claimed_at IS NULL FROM file_metadata WHERE id ="
                                                + " ?::uuid",
                                        Boolean.class,
                                        fileId))
                        .isTrue();
                assertThat(
                                jdbc.queryForObject(
                                        "SELECT attached_at IS NULL FROM note_file WHERE file_id ="
                                                + " ?::uuid",
                                        Boolean.class,
                                        fileId))
                        .isTrue();
            } else {
                assertThat(deleted.getResponse().getStatus()).isEqualTo(409);
                assertThat(finalized.getResponse().getStatus()).isEqualTo(200);
                assertThat(
                                jdbc.queryForObject(
                                        "SELECT deleted_at IS NULL FROM note WHERE id = ?",
                                        Boolean.class,
                                        noteId))
                        .isTrue();
                assertThat(
                                jdbc.queryForObject(
                                        "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE"
                                                + " id = ?::uuid",
                                        Boolean.class,
                                        fileId))
                        .isTrue();
                assertThat(
                                jdbc.queryForObject(
                                        "SELECT attached_at IS NOT NULL AND removed_at IS NULL"
                                                + " FROM note_file WHERE file_id = ?::uuid",
                                        Boolean.class,
                                        fileId))
                        .isTrue();
            }
            assertThat(storage.deleteCount()).isZero();
        }
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder
            removeRequest(long noteId, String fileId, Cookie cookie, long expectedVersion) {
        return delete("/api/v1/notes/{id}/files/{fileId}", noteId, fileId)
                .cookie(cookie)
                .header("X-Expected-Version", expectedVersion);
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder
            finalizeRequest(long noteId, String fileId, long expectedVersion) {
        return post("/api/v1/notes/{id}/files/{fileId}/finalize", noteId, fileId)
                .cookie(ownerCookie)
                .header("X-Expected-Version", expectedVersion);
    }

    private String prepareTransferAndFinalize(long noteId, String filename) throws Exception {
        return prepareTransferAndFinalize(noteId, filename, 0);
    }

    private String prepareTransferAndFinalize(long noteId, String filename, long expectedVersion)
            throws Exception {
        String fileId = prepare(noteId, filename);
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk());
        mockMvc.perform(finalizeRequest(noteId, fileId, expectedVersion))
                .andExpect(status().isOk());
        return fileId;
    }

    private String prepareAndTransfer(long noteId, String filename) throws Exception {
        String fileId = prepare(noteId, filename);
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk());
        return fileId;
    }

    private String prepare(long noteId, String filename) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/files/prepare", noteId)
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(descriptor(filename)))
                        .andExpect(status().isOk())
                        .andReturn();
        return JsonPath.read(result.getResponse().getContentAsString(), "$.fileId");
    }

    private long createNote() throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes")
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content("{\"title\":\"Attachment removal\"}"))
                        .andExpect(status().isCreated())
                        .andReturn();
        Number id = JsonPath.read(result.getResponse().getContentAsString(), "$.id");
        return id.longValue();
    }

    private boolean cleanupRequested(String fileId) {
        return jdbc.queryForObject(
                "SELECT cleanup_requested_at IS NOT NULL FROM file_metadata WHERE id = ?::uuid",
                Boolean.class,
                fileId);
    }

    private Cookie login(String email) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/auth/login")
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(
                                                "{\"email\":\""
                                                        + email
                                                        + "\",\"password\":\""
                                                        + PASSWORD
                                                        + "\"}"))
                        .andExpect(status().isOk())
                        .andReturn();
        return result.getResponse().getCookie("SESSION");
    }

    private static String descriptor(String filename) throws Exception {
        return "{\"originalFilename\":\""
                + filename
                + "\",\"declaredContentType\":\"image/webp\",\"expectedSize\":"
                + VALID_WEBP.length
                + ",\"expectedSha256\":\""
                + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(VALID_WEBP))
                + "\"}";
    }

    private static byte[] fixture(String name) {
        try (InputStream stream =
                NoteAttachmentRemovalIntegrationTest.class.getResourceAsStream(name)) {
            if (stream == null) throw new IllegalStateException("missing fixture " + name);
            return stream.readAllBytes();
        } catch (java.io.IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        }
    }
}
