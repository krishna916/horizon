package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.RecordingObjectStorage;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest(properties = "horizon.file.recovery.enabled=false")
@AutoConfigureMockMvc
@Import({TestcontainersConfiguration.class, FileApplicationTestConfiguration.class})
class NoteAttachmentLifecycleIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");
    private static final String VALID_WEBP_SHA256 = sha256(VALID_WEBP);

    @Autowired private MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private RecordingObjectStorage storage;

    private Cookie ownerCookie;

    @BeforeEach
    void createOwnerSessionAndResetStorage() throws Exception {
        storage.reset();
        String email = UUID.randomUUID() + "@example.com";
        userCommandService.register(email, PASSWORD);
        ownerCookie = login(email);
    }

    @Test
    void archivedAttachmentCanBeEditedAndTrashRestorePreservesArchiveAndExactFile()
            throws Exception {
        long noteId = createNote();
        String attached = prepareTransferAndFinalize(noteId, "archive-restore.webp");

        mockMvc.perform(
                        post("/api/v1/notes/{id}/archive", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.attachmentCount").value(1));
        assertThat(
                        jdbc.queryForObject(
                                "SELECT archived_at IS NOT NULL FROM note WHERE id = ?",
                                Boolean.class,
                                noteId))
                .isTrue();
        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].fileId").value(attached));
        assertOriginalBytes(attached, noteId);

        mockMvc.perform(
                        patch("/api/v1/notes/{id}", noteId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"expectedVersion\":2,\"title\":\"Edited archived\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.title").value("Edited archived"))
                .andExpect(jsonPath("$.version").value(3))
                .andExpect(jsonPath("$.attachmentCount").value(1));

        String pending = prepare(noteId, "pending-before-trash.webp");
        mockMvc.perform(
                        delete("/api/v1/notes/{id}", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 3))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(4));
        assertThat(storage.deleteCount()).isZero();
        assertThat(cleanupRequested(attached)).isFalse();
        assertThat(cleanupRequested(pending)).isFalse();

        mockMvc.perform(
                        post("/api/v1/notes/{id}/files/prepare", noteId)
                                .cookie(ownerCookie)
                                .header("Idempotency-Key", UUID.randomUUID().toString())
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(descriptor("after-trash.webp")))
                .andExpect(status().isNotFound());
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, pending)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isNotFound());
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/upload", noteId, pending)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());
        mockMvc.perform(
                        post("/api/v1/notes/{id}/files/{fileId}/finalize", noteId, pending)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 3))
                .andExpect(status().isNotFound());
        mockMvc.perform(
                        delete("/api/v1/notes/{id}/files/{fileId}", noteId, attached)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 3))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                .andExpect(status().isNotFound());
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, attached)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());

        mockMvc.perform(
                        post("/api/v1/notes/{id}/restore-deleted", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 4))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(5))
                .andExpect(jsonPath("$.attachmentCount").value(1));
        assertThat(
                        jdbc.queryForObject(
                                "SELECT archived_at IS NOT NULL AND deleted_at IS NULL FROM note"
                                        + " WHERE id = ?",
                                Boolean.class,
                                noteId))
                .isTrue();
        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].fileId").value(attached));
        assertOriginalBytes(attached, noteId);

        mockMvc.perform(
                        post("/api/v1/notes/{id}/restore", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 5))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(6))
                .andExpect(jsonPath("$.attachmentCount").value(1));
        assertThat(
                        jdbc.queryForObject(
                                "SELECT archived_at IS NULL AND deleted_at IS NULL FROM note WHERE"
                                        + " id = ?",
                                Boolean.class,
                                noteId))
                .isTrue();
        assertThat(cleanupRequested(attached)).isFalse();
        assertThat(storage.deleteCount()).isZero();
    }

    @Test
    void activeSoftDeleteRestoreRetainsLiveAttachmentAndDoesNotScheduleCleanup() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "active-restore.webp");

        mockMvc.perform(
                        delete("/api/v1/notes/{id}", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2));
        assertThat(cleanupRequested(fileId)).isFalse();
        assertThat(storage.deleteCount()).isZero();

        mockMvc.perform(
                        post("/api/v1/notes/{id}/restore-deleted", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 2))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(3))
                .andExpect(jsonPath("$.attachmentCount").value(1));
        assertThat(
                        jdbc.queryForObject(
                                "SELECT archived_at IS NULL AND deleted_at IS NULL FROM note WHERE"
                                        + " id = ?",
                                Boolean.class,
                                noteId))
                .isTrue();
        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].fileId").value(fileId));
        assertOriginalBytes(fileId, noteId);
        assertThat(cleanupRequested(fileId)).isFalse();
        assertThat(storage.deleteCount()).isZero();
    }

    @Test
    void staleArchiveAndRestoreVersionsAreConflicts() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "stale-lifecycle.webp");

        mockMvc.perform(
                        post("/api/v1/notes/{id}/archive", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 0))
                .andExpect(status().isConflict());
        mockMvc.perform(
                        post("/api/v1/notes/{id}/archive", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2));
        mockMvc.perform(
                        post("/api/v1/notes/{id}/restore", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 1))
                .andExpect(status().isConflict());
        assertThat(
                        jdbc.queryForObject(
                                "SELECT attached_at IS NOT NULL AND removed_at IS NULL FROM"
                                        + " note_file WHERE file_id = ?::uuid",
                                Boolean.class,
                                fileId))
                .isTrue();
        assertThat(cleanupRequested(fileId)).isFalse();
    }

    private void assertOriginalBytes(String fileId, long noteId) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                        .cookie(ownerCookie))
                        .andExpect(status().isOk())
                        .andReturn();
        byte[] bytes = result.getResponse().getContentAsByteArray();
        assertThat(bytes).containsExactly(VALID_WEBP);
        assertThat(sha256(bytes)).isEqualTo(VALID_WEBP_SHA256);
    }

    private String prepareTransferAndFinalize(long noteId, String filename) throws Exception {
        String fileId = prepare(noteId, filename);
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk());
        mockMvc.perform(
                        post("/api/v1/notes/{id}/files/{fileId}/finalize", noteId, fileId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 0))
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
                                        .content("{\"title\":\"Attachment lifecycle\"}"))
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
                + VALID_WEBP_SHA256
                + "\"}";
    }

    private static String sha256(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (java.security.NoSuchAlgorithmException exception) {
            throw new IllegalStateException(exception);
        }
    }

    private static byte[] fixture(String name) {
        try (InputStream stream =
                NoteAttachmentLifecycleIntegrationTest.class.getResourceAsStream(name)) {
            if (stream == null) throw new IllegalStateException("missing fixture " + name);
            return stream.readAllBytes();
        } catch (java.io.IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        }
    }
}
