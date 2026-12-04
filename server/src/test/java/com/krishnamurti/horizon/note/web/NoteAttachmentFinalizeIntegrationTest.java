package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.ClaimFileCommand;
import com.krishnamurti.horizon.file.api.model.FileReference;
import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.RecordingObjectStorage;
import com.krishnamurti.horizon.file.application.TestFileOwner;
import com.krishnamurti.horizon.note.application.NoteFileBinding;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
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
class NoteAttachmentFinalizeIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");

    @Autowired private MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private RecordingObjectStorage storage;
    @Autowired private FileService fileService;
    @Autowired private TestFileOwner testFileOwner;

    private Cookie ownerCookie;
    private Long ownerId;

    @BeforeEach
    void createOwnerSessionAndResetStorage() throws Exception {
        storage.reset();
        String email = UUID.randomUUID() + "@example.com";
        ownerId = userCommandService.register(email, PASSWORD).id();
        ownerCookie = login(email);
    }

    @Test
    void verifiedPendingAssociationFinalizesOnceAndReplayReturnsCurrentNote() throws Exception {
        long noteId = createNote("Finalize target");
        String fileId = prepareAndTransfer(noteId, "chart.webp");

        mockMvc.perform(finalizeRequest(noteId, fileId, ownerCookie, 0))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(noteId))
                .andExpect(jsonPath("$.title").value("Finalize target"))
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.attachmentCount").value(1));
        assertThat(
                        booleanQuery(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                fileId))
                .isTrue();
        assertThat(
                        booleanQuery(
                                "SELECT attached_at IS NOT NULL FROM note_file WHERE file_id ="
                                        + " ?::uuid",
                                fileId))
                .isTrue();

        mockMvc.perform(
                        patch("/api/v1/notes/{id}", noteId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"expectedVersion\":1,\"title\":\"Edited later\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2));
        Object updatedAt =
                jdbc.queryForObject(
                        "SELECT updated_at FROM note WHERE id = ?", Object.class, noteId);

        mockMvc.perform(finalizeRequest(noteId, fileId, ownerCookie, 0))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.title").value("Edited later"))
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.attachmentCount").value(1));
        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isEqualTo(2L);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT updated_at FROM note WHERE id = ?", Object.class, noteId))
                .isEqualTo(updatedAt);
        assertThat(storage.putCount()).isEqualTo(1);
    }

    @Test
    void concurrentSameFileFinalizationClaimsAndVersionsOnlyOnce() throws Exception {
        long noteId = createNote("Concurrent finalize");
        String fileId = prepareAndTransfer(noteId, "concurrent.webp");
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<MvcResult> first =
                    executor.submit(
                            () -> {
                                ready.countDown();
                                if (!start.await(10, TimeUnit.SECONDS)) {
                                    throw new IllegalStateException(
                                            "Finalize start was not released");
                                }
                                return mockMvc.perform(
                                                finalizeRequest(noteId, fileId, ownerCookie, 0))
                                        .andReturn();
                            });
            Future<MvcResult> second =
                    executor.submit(
                            () -> {
                                ready.countDown();
                                if (!start.await(10, TimeUnit.SECONDS)) {
                                    throw new IllegalStateException(
                                            "Finalize start was not released");
                                }
                                return mockMvc.perform(
                                                finalizeRequest(noteId, fileId, ownerCookie, 0))
                                        .andReturn();
                            });

            assertThat(ready.await(10, TimeUnit.SECONDS)).isTrue();
            start.countDown();
            MvcResult firstResult = first.get(20, TimeUnit.SECONDS);
            MvcResult secondResult = second.get(20, TimeUnit.SECONDS);

            assertThat(firstResult.getResponse().getStatus()).isEqualTo(200);
            assertThat(secondResult.getResponse().getStatus()).isEqualTo(200);
            assertThat(
                            JsonPath.parse(firstResult.getResponse().getContentAsString())
                                    .read("$.version", Integer.class))
                    .isEqualTo(1);
            assertThat(
                            JsonPath.parse(secondResult.getResponse().getContentAsString())
                                    .read("$.version", Integer.class))
                    .isEqualTo(1);
            assertThat(
                            jdbc.queryForObject(
                                    "SELECT version FROM note WHERE id = ?", Long.class, noteId))
                    .isEqualTo(1L);
            assertThat(
                            jdbc.queryForObject(
                                    "SELECT count(*) FROM note_file WHERE note_id = ? AND"
                                            + " attached_at IS NOT NULL",
                                    Long.class,
                                    noteId))
                    .isEqualTo(1L);
            assertThat(storage.putCount()).isEqualTo(1);
        } finally {
            executor.shutdownNow();
        }
    }

    @Test
    void unverifiedAndStaleFinalizationFailWithoutClaimingBytes() throws Exception {
        long noteId = createNote("Not verified yet");
        String unverified = prepare(noteId, "unverified.webp");
        mockMvc.perform(finalizeRequest(noteId, unverified, ownerCookie, 0))
                .andExpect(status().isConflict());
        assertThat(
                        booleanQuery(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                unverified))
                .isFalse();

        String verified = prepareAndTransfer(noteId, "verified.webp");
        String foreignEmail = UUID.randomUUID() + "@example.com";
        userCommandService.register(foreignEmail, PASSWORD);
        Cookie foreignCookie = login(foreignEmail);
        mockMvc.perform(finalizeRequest(noteId, verified, foreignCookie, 0))
                .andExpect(status().isNotFound());
        mockMvc.perform(finalizeRequest(noteId, verified, ownerCookie, 4))
                .andExpect(status().isConflict());
        assertThat(
                        booleanQuery(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                verified))
                .isFalse();

        mockMvc.perform(finalizeRequest(noteId, verified, ownerCookie, 0))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1));
    }

    @Test
    void expiredVerifiedReservationCannotBeFinalizedOrResurrectedByPrepareReplay()
            throws Exception {
        long noteId = createNote("Expired verified attachment");
        String key = UUID.randomUUID().toString();
        String descriptor = descriptor("expired-verified.webp");
        MvcResult prepared =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/files/prepare", noteId)
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", key)
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(descriptor))
                        .andExpect(status().isOk())
                        .andReturn();
        String fileId = JsonPath.read(prepared.getResponse().getContentAsString(), "$.fileId");
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk());
        Object originalUpdatedAt =
                jdbc.queryForObject(
                        "SELECT updated_at FROM note WHERE id = ?", Object.class, noteId);
        jdbc.update(
                "UPDATE file_metadata SET created_at = CURRENT_TIMESTAMP - INTERVAL '2 seconds',"
                    + " expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE id = ?::uuid",
                fileId);

        mockMvc.perform(finalizeRequest(noteId, fileId, ownerCookie, 0))
                .andExpect(status().isConflict());
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/upload", noteId, fileId)
                                .cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.lifecycle").value("EXPIRED"))
                .andExpect(jsonPath("$.attachedAt").doesNotExist())
                .andExpect(jsonPath("$.removedAt").doesNotExist());
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE file_id = ?::uuid",
                                Long.class,
                                fileId))
                .isZero();

        mockMvc.perform(finalizeRequest(noteId, fileId, ownerCookie, 0))
                .andExpect(status().isNotFound());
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
        assertThat(
                        booleanQuery(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                fileId))
                .isFalse();
        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isZero();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT updated_at FROM note WHERE id = ?", Object.class, noteId))
                .isEqualTo(originalUpdatedAt);
        assertThat(storage.putCount()).isEqualTo(1);
    }

    @Test
    void competingFilesRequireFreshVersionAndClaimOnlyOnSuccessfulFinalize() throws Exception {
        long noteId = createNote("Two files");
        String first = prepareAndTransfer(noteId, "first.webp");
        String second = prepareAndTransfer(noteId, "second.webp");

        mockMvc.perform(finalizeRequest(noteId, first, ownerCookie, 0))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1));
        mockMvc.perform(finalizeRequest(noteId, second, ownerCookie, 0))
                .andExpect(status().isConflict());
        assertThat(
                        booleanQuery(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                second))
                .isFalse();

        mockMvc.perform(finalizeRequest(noteId, second, ownerCookie, 1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.attachmentCount").value(2));
        assertThat(storage.putCount()).isEqualTo(2);
    }

    @Test
    void noteAssociationFailureAfterClaimRollsBackBothChanges() throws Exception {
        long noteId = createNote("Rollback finalize");
        String fileId = prepareAndTransfer(noteId, "rollback.webp");
        jdbc.execute(
                "CREATE OR REPLACE FUNCTION reject_note_attachment_finalize() RETURNS trigger AS $$"
                    + " BEGIN RAISE EXCEPTION 'forced Note attachment finalize failure'; END; $$"
                    + " LANGUAGE plpgsql");
        jdbc.execute(
                "CREATE TRIGGER reject_note_attachment_finalize BEFORE UPDATE OF attached_at ON"
                    + " note_file FOR EACH ROW EXECUTE FUNCTION reject_note_attachment_finalize()");
        try {
            mockMvc.perform(finalizeRequest(noteId, fileId, ownerCookie, 0))
                    .andExpect(status().isInternalServerError());
        } finally {
            jdbc.execute("DROP TRIGGER IF EXISTS reject_note_attachment_finalize ON note_file");
            jdbc.execute("DROP FUNCTION IF EXISTS reject_note_attachment_finalize()");
        }

        assertThat(
                        booleanQuery(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                fileId))
                .isFalse();
        assertThat(
                        booleanQuery(
                                "SELECT attached_at IS NOT NULL FROM note_file WHERE file_id ="
                                        + " ?::uuid",
                                fileId))
                .isFalse();
        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isZero();
    }

    @Test
    void alreadyClaimedFileWithPendingAssociationFailsClosed() throws Exception {
        long noteId = createNote("Claim invariant");
        String fileId = prepareAndTransfer(noteId, "claimed.webp");
        FileScope scope = NoteFileBinding.scope(ownerId, noteId, NoteFileRole.ATTACHMENT);
        FileReference reference = new FileReference(UUID.fromString(fileId), scope);
        testFileOwner.inTransaction(() -> fileService.claim(new ClaimFileCommand(reference)));

        mockMvc.perform(finalizeRequest(noteId, fileId, ownerCookie, 0))
                .andExpect(status().isConflict());
        assertThat(
                        booleanQuery(
                                "SELECT attached_at IS NOT NULL FROM note_file WHERE file_id ="
                                        + " ?::uuid",
                                fileId))
                .isFalse();
        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isZero();
    }

    @Test
    void noteVersionAdvancesWhenDatabaseKeepsUpdatedAtAtSamePrecision() throws Exception {
        long noteId = createNote("Timestamp precision");
        String fileId = prepareAndTransfer(noteId, "timestamp.webp");
        Object originalUpdatedAt =
                jdbc.queryForObject(
                        "SELECT updated_at FROM note WHERE id = ?", Object.class, noteId);
        jdbc.execute(
                "CREATE OR REPLACE FUNCTION retain_note_updated_at() RETURNS trigger AS $$ "
                        + "BEGIN NEW.updated_at := OLD.updated_at; RETURN NEW; END; "
                        + "$$ LANGUAGE plpgsql");
        jdbc.execute(
                "CREATE TRIGGER retain_note_updated_at BEFORE UPDATE ON note "
                        + "FOR EACH ROW EXECUTE FUNCTION retain_note_updated_at()");
        try {
            mockMvc.perform(finalizeRequest(noteId, fileId, ownerCookie, 0))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.version").value(1));
        } finally {
            jdbc.execute("DROP TRIGGER IF EXISTS retain_note_updated_at ON note");
            jdbc.execute("DROP FUNCTION IF EXISTS retain_note_updated_at()");
        }

        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isEqualTo(1L);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT updated_at FROM note WHERE id = ?", Object.class, noteId))
                .isEqualTo(originalUpdatedAt);
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder
            finalizeRequest(long noteId, String fileId, Cookie cookie, long expectedVersion) {
        return post("/api/v1/notes/{id}/files/{fileId}/finalize", noteId, fileId)
                .cookie(cookie)
                .header("X-Expected-Version", expectedVersion);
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

    private long createNote(String title) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes")
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content("{\"title\":\"" + title + "\"}"))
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

    private boolean booleanQuery(String sql, String value) {
        return jdbc.queryForObject(sql, Boolean.class, value);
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
                NoteAttachmentFinalizeIntegrationTest.class.getResourceAsStream(name)) {
            if (stream == null) throw new IllegalStateException("missing fixture " + name);
            return stream.readAllBytes();
        } catch (java.io.IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        }
    }
}
