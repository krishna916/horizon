package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.api.FileCapabilities;
import com.krishnamurti.horizon.file.api.command.PrepareFileCommand;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.TestFileOwner;
import com.krishnamurti.horizon.note.application.NoteFileBinding;
import com.krishnamurti.horizon.note.domain.NoteFile;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.note.infrastructure.NoteFileRepository;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
import java.nio.charset.StandardCharsets;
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

@SpringBootTest
@AutoConfigureMockMvc
@Import({TestcontainersConfiguration.class, FileApplicationTestConfiguration.class})
class NoteAttachmentPreparationIntegrationTest {

    private static final String PASSWORD = "Password123!";

    @Autowired private MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private FileCapabilities fileCapabilities;
    @Autowired private TestFileOwner testFileOwner;
    @Autowired private NoteFileRepository noteFileRepository;

    private Cookie ownerCookie;
    private Long ownerId;

    @BeforeEach
    void createOwnerSession() throws Exception {
        String email = UUID.randomUUID() + "@example.com";
        ownerId = userCommandService.register(email, PASSWORD).id();
        ownerCookie = login(email);
    }

    @Test
    void uploadPolicyIsAuthenticatedAndReflectsEffectiveFileCapabilities() throws Exception {
        mockMvc.perform(get("/api/v1/notes/files/policy")).andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/v1/notes/files/policy").cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(
                        jsonPath("$.maxFileSizeBytes")
                                .value(fileCapabilities.getUploadPolicy().maxFileSizeBytes()))
                .andExpect(jsonPath("$.supportedFormats").isArray())
                .andExpect(jsonPath("$.supportedFormats").isNotEmpty());
    }

    @Test
    void prepareIsOwnerScopedIdempotentAndDoesNotMutateNoteMetadata() throws Exception {
        long noteId = createNote("{\"title\":\"Prepared\"}");
        var before = jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        String key = UUID.randomUUID().toString();
        String descriptor = descriptor("chart.webp", 4, sha256("RIFF"));

        MvcResult first = prepare(noteId, key, descriptor, 200);
        String fileId = JsonPath.read(first.getResponse().getContentAsString(), "$.fileId");
        mockMvc.perform(
                        post("/api/v1/notes/{id}/files/prepare", noteId)
                                .cookie(ownerCookie)
                                .header("Idempotency-Key", key)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(descriptor))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.fileId").value(fileId))
                .andExpect(jsonPath("$.lifecycle").value("PREPARED"));

        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE note_id = ?",
                                Long.class,
                                noteId))
                .isEqualTo(1L);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_metadata WHERE id = ?::uuid",
                                Long.class,
                                fileId))
                .isEqualTo(1L);
        var after = jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        assertThat(after.get("version")).isEqualTo(before.get("version"));
        assertThat(after.get("updated_at")).isEqualTo(before.get("updated_at"));

        prepare(noteId, key, descriptor("other.webp", 4, sha256("RIFF")), 409);
        long anotherNote = createNote("{\"title\":\"Other\"}");
        prepare(anotherNote, key, descriptor, 409);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE note_id = ?",
                                Long.class,
                                noteId))
                .isEqualTo(1L);
    }

    @Test
    void archivedNotesCanPrepareButForeignMissingAndTrashedNotesCannot() throws Exception {
        long archivedId = createNote("{\"title\":\"Archived\"}");
        mockMvc.perform(
                        post("/api/v1/notes/{id}/archive", archivedId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", "0"))
                .andExpect(status().isOk());
        prepare(
                archivedId,
                UUID.randomUUID().toString(),
                descriptor("a.webp", 1, sha256("a")),
                200);

        long trashedId = createNote("{\"title\":\"Trashed\"}");
        mockMvc.perform(
                        delete("/api/v1/notes/{id}", trashedId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", "0"))
                .andExpect(status().isOk());

        String foreignEmail = UUID.randomUUID() + "@example.com";
        Long foreignOwner = userCommandService.register(foreignEmail, PASSWORD).id();
        Cookie foreignCookie = login(foreignEmail);
        prepare(
                archivedId,
                UUID.randomUUID().toString(),
                descriptor("b.webp", 1, sha256("b")),
                404,
                foreignCookie);
        prepare(
                Long.MAX_VALUE,
                UUID.randomUUID().toString(),
                descriptor("c.webp", 1, sha256("c")),
                404);
        prepare(trashedId, UUID.randomUUID().toString(), descriptor("d.webp", 1, sha256("d")), 404);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_metadata WHERE user_id = ?",
                                Long.class,
                                foreignOwner))
                .isZero();
    }

    @Test
    void wrongAssociationRoleIsHiddenFromUploadInspection() throws Exception {
        long noteId = createNote("{\"title\":\"Role\"}");
        UUID key = UUID.randomUUID();
        FileScope scope = NoteFileBinding.scope(ownerId, noteId, NoteFileRole.INLINE_IMAGE);
        var snapshot =
                testFileOwner.prepare(
                        new PrepareFileCommand(
                                key,
                                scope,
                                new FileDescriptor("inline.webp", "image/webp", 1, sha256("x"))));
        testFileOwner.inTransaction(
                () -> {
                    noteFileRepository.insert(
                            NoteFile.prepare(
                                    snapshot.fileId(),
                                    noteId,
                                    NoteFileRole.INLINE_IMAGE,
                                    snapshot.createdAt()));
                    return null;
                });

        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/upload", noteId, snapshot.fileId())
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());
    }

    @Test
    void terminalPendingReservationIsPrunedButIdenticalPrepareReplayDoesNotResurrectIt()
            throws Exception {
        long noteId = createNote("{\"title\":\"Terminal\"}");
        String key = UUID.randomUUID().toString();
        String descriptor = descriptor("expired.webp", 1, sha256("x"));
        MvcResult prepared = prepare(noteId, key, descriptor, 200);
        String fileId = JsonPath.read(prepared.getResponse().getContentAsString(), "$.fileId");
        jdbc.update(
                "UPDATE file_metadata SET created_at = CURRENT_TIMESTAMP - INTERVAL '2 seconds',"
                    + " expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE id = ?::uuid",
                fileId);

        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/upload", noteId, fileId)
                                .cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.lifecycle").value("EXPIRED"));
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE file_id = ?::uuid",
                                Long.class,
                                fileId))
                .isZero();

        mockMvc.perform(
                        post("/api/v1/notes/{id}/files/prepare", noteId)
                                .cookie(ownerCookie)
                                .header("Idempotency-Key", key)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(descriptor))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.fileId").value(fileId))
                .andExpect(jsonPath("$.lifecycle").value("EXPIRED"));
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE file_id = ?::uuid",
                                Long.class,
                                fileId))
                .isZero();

        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/upload", noteId, fileId)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());
    }

    @Test
    void terminalInspectionPreservesAttachedAndRemovedAssociationFacts() throws Exception {
        long noteId = createNote("{\"title\":\"Retained facts\"}");
        var originalNote =
                jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        String key = UUID.randomUUID().toString();
        String descriptor = descriptor("retained.webp", 1, sha256("x"));
        MvcResult prepared = prepare(noteId, key, descriptor, 200);
        String fileId = JsonPath.read(prepared.getResponse().getContentAsString(), "$.fileId");
        jdbc.update(
                "UPDATE note_file SET attached_at = prepared_at WHERE file_id = ?::uuid", fileId);
        jdbc.update(
                "UPDATE file_metadata SET created_at = CURRENT_TIMESTAMP - INTERVAL '2 seconds',"
                    + " expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE id = ?::uuid",
                fileId);

        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/upload", noteId, fileId)
                                .cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.lifecycle").value("EXPIRED"))
                .andExpect(jsonPath("$.attachedAt").isNotEmpty());
        assertThat(
                        jdbc.queryForObject(
                                "SELECT removed_at FROM note_file WHERE file_id = ?::uuid",
                                java.sql.Timestamp.class,
                                fileId))
                .isNull();

        jdbc.update(
                "UPDATE note_file SET removed_at = attached_at WHERE file_id = ?::uuid", fileId);
        jdbc.update(
                "UPDATE file_metadata SET cleanup_requested_at = CURRENT_TIMESTAMP"
                        + " WHERE id = ?::uuid",
                fileId);
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/upload", noteId, fileId)
                                .cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.lifecycle").value("CLEANUP_REQUESTED"))
                .andExpect(jsonPath("$.attachedAt").isNotEmpty())
                .andExpect(jsonPath("$.removedAt").isNotEmpty());
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE file_id = ?::uuid",
                                Long.class,
                                fileId))
                .isEqualTo(1L);

        mockMvc.perform(
                        post("/api/v1/notes/{id}/files/prepare", noteId)
                                .cookie(ownerCookie)
                                .header("Idempotency-Key", key)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(descriptor))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.fileId").value(fileId))
                .andExpect(jsonPath("$.lifecycle").value("CLEANUP_REQUESTED"))
                .andExpect(jsonPath("$.attachedAt").isNotEmpty())
                .andExpect(jsonPath("$.removedAt").isNotEmpty());

        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE file_id = ?::uuid",
                                Long.class,
                                fileId))
                .isEqualTo(1L);
        var currentNote =
                jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        assertThat(currentNote.get("version")).isEqualTo(originalNote.get("version"));
        assertThat(currentNote.get("updated_at")).isEqualTo(originalNote.get("updated_at"));
    }

    @Test
    void failedAssociationInsertRollsBackFileReservation() throws Exception {
        long noteId = createNote("{\"title\":\"Rollback prepare\"}");
        String key = UUID.randomUUID().toString();
        String requestDescriptor = descriptor("rollback.webp", 1, sha256("x"));
        jdbc.execute(
                "CREATE OR REPLACE FUNCTION reject_note_file_insert() RETURNS trigger AS $$ "
                        + "BEGIN RAISE EXCEPTION 'forced Note attachment insert failure'; END; "
                        + "$$ LANGUAGE plpgsql");
        jdbc.execute(
                "CREATE TRIGGER reject_note_file_insert BEFORE INSERT ON note_file "
                        + "FOR EACH ROW EXECUTE FUNCTION reject_note_file_insert()");
        try {
            mockMvc.perform(
                            post("/api/v1/notes/{id}/files/prepare", noteId)
                                    .cookie(ownerCookie)
                                    .header("Idempotency-Key", key)
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content(requestDescriptor))
                    .andExpect(status().isInternalServerError());
        } finally {
            jdbc.execute("DROP TRIGGER IF EXISTS reject_note_file_insert ON note_file");
            jdbc.execute("DROP FUNCTION IF EXISTS reject_note_file_insert()");
        }

        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE note_id = ?",
                                Long.class,
                                noteId))
                .isZero();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_metadata WHERE user_id = ?",
                                Long.class,
                                ownerId))
                .isZero();
    }

    private MvcResult prepare(long noteId, String key, String descriptor, int status)
            throws Exception {
        return prepare(noteId, key, descriptor, status, ownerCookie);
    }

    private MvcResult prepare(
            long noteId, String key, String descriptor, int expectedStatus, Cookie cookie)
            throws Exception {
        return mockMvc.perform(
                        post("/api/v1/notes/{id}/files/prepare", noteId)
                                .cookie(cookie)
                                .header("Idempotency-Key", key)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(descriptor))
                .andExpect(status().is(expectedStatus))
                .andReturn();
    }

    private long createNote(String body) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes")
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(body))
                        .andExpect(status().isCreated())
                        .andReturn();
        Number id = JsonPath.read(result.getResponse().getContentAsString(), "$.id");
        return id.longValue();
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

    private static String descriptor(String name, long size, String digest) {
        return "{\"originalFilename\":\""
                + name
                + "\",\"declaredContentType\":\"image/webp\",\"expectedSize\":"
                + size
                + ",\"expectedSha256\":\""
                + digest
                + "\"}";
    }

    private static String sha256(String text) throws Exception {
        return HexFormat.of()
                .formatHex(
                        MessageDigest.getInstance("SHA-256")
                                .digest(text.getBytes(StandardCharsets.UTF_8)));
    }
}
