package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.api.command.PrepareFileCommand;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.TestFileOwner;
import com.krishnamurti.horizon.note.application.NoteFileBinding;
import com.krishnamurti.horizon.note.domain.NoteFile;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.note.infrastructure.NoteFileRepository;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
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
class NoteImageRoleIsolationIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");

    @Autowired private MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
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
    void imageUploadAuthorizationIsBoundToTheLiveOwnedNote() throws Exception {
        long noteId = createNote(ownerCookie);
        long otherNoteId = createNote(ownerCookie);
        String fileId = prepare(noteId, UUID.randomUUID().toString(), ownerCookie);
        String foreignEmail = UUID.randomUUID() + "@example.com";
        userCommandService.register(foreignEmail, PASSWORD);
        Cookie foreignCookie = login(foreignEmail);

        inspect(noteId, fileId, ownerCookie, 200);
        inspect(otherNoteId, fileId, ownerCookie, 404);
        inspect(noteId, fileId, foreignCookie, 404);
        mockMvc.perform(
                        delete("/api/v1/notes/{id}", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", "0"))
                .andExpect(status().isOk());
        inspect(noteId, fileId, ownerCookie, 404);

        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE note_id = ? AND file_id = ?",
                                Long.class,
                                noteId,
                                UUID.fromString(fileId)))
                .isEqualTo(1L);
    }

    @Test
    void inlineImageRoutesCannotInspectOrAdoptAnAttachmentRoleFile() throws Exception {
        long noteId = createNote(ownerCookie);
        UUID key = UUID.randomUUID();
        var scope = NoteFileBinding.scope(ownerId, noteId, NoteFileRole.ATTACHMENT);
        var snapshot =
                testFileOwner.prepare(
                        new PrepareFileCommand(
                                key,
                                scope,
                                new FileDescriptor(
                                        "chart.webp", "image/webp", VALID_WEBP.length, sha256())));
        testFileOwner.inTransaction(
                () -> {
                    noteFileRepository.insert(
                            NoteFile.prepare(
                                    snapshot.fileId(),
                                    noteId,
                                    NoteFileRole.ATTACHMENT,
                                    snapshot.createdAt()));
                    return null;
                });

        mockMvc.perform(
                        get("/api/v1/notes/{id}/images/{fileId}/upload", noteId, snapshot.fileId())
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/upload", noteId, snapshot.fileId())
                                .cookie(ownerCookie))
                .andExpect(status().isOk());

        assertThat(
                        jdbc.queryForObject(
                                "SELECT role FROM note_file WHERE note_id = ? AND file_id = ?",
                                String.class,
                                noteId,
                                snapshot.fileId()))
                .isEqualTo("ATTACHMENT");
    }

    @Test
    void expiredSameKeyReplayReturnsSnapshotWithoutResurrectingInlineAssociation()
            throws Exception {
        long noteId = createNote(ownerCookie);
        String key = UUID.randomUUID().toString();
        String requestDescriptor = descriptor();
        String fileId = prepare(noteId, key, ownerCookie);
        jdbc.update(
                "UPDATE file_metadata SET created_at = CURRENT_TIMESTAMP - INTERVAL '2 seconds',"
                    + " expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE id = ?::uuid",
                fileId);

        MvcResult inspection =
                mockMvc.perform(
                                get("/api/v1/notes/{id}/images/{fileId}/upload", noteId, fileId)
                                        .cookie(ownerCookie))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.lifecycle").value("EXPIRED"))
                        .andReturn();
        String inspectedFileId =
                JsonPath.read(inspection.getResponse().getContentAsString(), "$.fileId");
        assertThat(inspectedFileId).isEqualTo(fileId);
        assertAssociationCount(noteId, fileId, 0L);

        MvcResult replay =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/images/prepare", noteId)
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", key)
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(requestDescriptor))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.lifecycle").value("EXPIRED"))
                        .andReturn();
        String replayedFileId =
                JsonPath.read(replay.getResponse().getContentAsString(), "$.fileId");
        assertThat(replayedFileId).isEqualTo(fileId);
        assertAssociationCount(noteId, fileId, 0L);
    }

    @Test
    void failedInlineAssociationInsertRollsBackTheFileReservation() throws Exception {
        long noteId = createNote(ownerCookie);
        String key = UUID.randomUUID().toString();
        jdbc.execute(
                "CREATE OR REPLACE FUNCTION reject_note_file_insert() RETURNS trigger AS $$ "
                        + "BEGIN RAISE EXCEPTION 'forced Note file insert failure'; END; "
                        + "$$ LANGUAGE plpgsql");
        jdbc.execute(
                "CREATE TRIGGER reject_note_file_insert BEFORE INSERT ON note_file "
                        + "FOR EACH ROW EXECUTE FUNCTION reject_note_file_insert()");
        try {
            mockMvc.perform(
                            post("/api/v1/notes/{id}/images/prepare", noteId)
                                    .cookie(ownerCookie)
                                    .header("Idempotency-Key", key)
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content(descriptor()))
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

    private String prepare(long noteId, String key, Cookie cookie) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/images/prepare", noteId)
                                        .cookie(cookie)
                                        .header("Idempotency-Key", key)
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(descriptor()))
                        .andExpect(status().isOk())
                        .andReturn();
        return JsonPath.read(result.getResponse().getContentAsString(), "$.fileId");
    }

    private void inspect(long noteId, String fileId, Cookie cookie, int expectedStatus)
            throws Exception {
        mockMvc.perform(
                        get("/api/v1/notes/{id}/images/{fileId}/upload", noteId, fileId)
                                .cookie(cookie))
                .andExpect(status().is(expectedStatus));
    }

    private void assertAssociationCount(long noteId, String fileId, long expected) {
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE note_id = ? AND file_id ="
                                        + " ?::uuid",
                                Long.class,
                                noteId,
                                fileId))
                .isEqualTo(expected);
    }

    private long createNote(Cookie cookie) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes")
                                        .cookie(cookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content("{\"title\":\"Image role\"}"))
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

    private static String descriptor() throws Exception {
        return "{\"originalFilename\":\"chart.webp\",\"declaredContentType\":\"image/webp\","
                + "\"expectedSize\":"
                + VALID_WEBP.length
                + ",\"expectedSha256\":\""
                + sha256()
                + "\"}";
    }

    private static String sha256() throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(VALID_WEBP));
    }

    private static byte[] fixture(String resource) {
        try (var input =
                NoteImageRoleIsolationIntegrationTest.class.getResourceAsStream(resource)) {
            if (input == null) throw new IllegalArgumentException("missing fixture: " + resource);
            return input.readAllBytes();
        } catch (Exception exception) {
            throw new IllegalStateException("unable to load fixture: " + resource, exception);
        }
    }
}
