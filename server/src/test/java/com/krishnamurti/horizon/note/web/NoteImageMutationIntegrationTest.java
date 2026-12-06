package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.nullValue;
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
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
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
class NoteImageMutationIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");

    @Autowired private MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private RecordingObjectStorage storage;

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
    void verifiedFinalizeClaimsFileAndCommitsExactlyOneDocumentOccurrence() throws Exception {
        long noteId = createNote();
        String fileId = prepareAndTransfer(noteId, UUID.randomUUID().toString());
        String operationId = UUID.randomUUID().toString();

        mockMvc.perform(finalizeRequest(noteId, fileId, operationId, 0, imageDocument(fileId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.committedVersion").value(1))
                .andExpect(jsonPath("$.note.id").value(noteId))
                .andExpect(jsonPath("$.note.version").value(1))
                .andExpect(jsonPath("$.note.content.content.length()").value(1))
                .andExpect(jsonPath("$.note.content.content[0].attrs.fileId").value(fileId));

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
        assertThat(
                        jdbc.queryForObject(
                                "SELECT committed_version FROM note_image_mutation_receipt"
                                        + " WHERE operation_id = ?::uuid",
                                Long.class,
                                operationId))
                .isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isEqualTo(1L);
        assertThat(storage.putCount()).isEqualTo(1);
    }

    @Test
    void finalizeRejectsUnverifiedStaleAndNonIncrementingCandidatesWithoutClaiming()
            throws Exception {
        long noteId = createNote();
        String unverified = prepare(noteId, UUID.randomUUID().toString());
        mockMvc.perform(
                        finalizeRequest(
                                noteId,
                                unverified,
                                UUID.randomUUID().toString(),
                                0,
                                imageDocument(unverified)))
                .andExpect(status().isConflict());
        assertThat(
                        booleanQuery(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                unverified))
                .isFalse();

        String verified = prepareAndTransfer(noteId, UUID.randomUUID().toString());
        mockMvc.perform(
                        finalizeRequest(
                                noteId,
                                verified,
                                UUID.randomUUID().toString(),
                                7,
                                imageDocument(verified)))
                .andExpect(status().isConflict());
        mockMvc.perform(
                        finalizeRequest(
                                noteId, verified, UUID.randomUUID().toString(), 0, emptyDocument()))
                .andExpect(status().isConflict());
        assertThat(
                        booleanQuery(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                verified))
                .isFalse();
        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isZero();
    }

    @Test
    void removalKeepsRepeatedFileLiveUntilItsFinalOccurrenceIsRemoved() throws Exception {
        long noteId = createNote();
        String fileId = prepareAndTransfer(noteId, UUID.randomUUID().toString());
        finalizeImage(noteId, fileId, UUID.randomUUID().toString(), 0, imageDocument(fileId));

        mockMvc.perform(
                        patch("/api/v1/notes/{id}", noteId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        "{\"expectedVersion\":1,\"content\":"
                                                + duplicateImageDocument(fileId)
                                                + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2));

        mockMvc.perform(
                        removeRequest(
                                noteId, UUID.randomUUID().toString(), 2, imageDocument(fileId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.committedVersion").value(3))
                .andExpect(jsonPath("$.note.content.content.length()").value(1));
        assertThat(
                        booleanQuery(
                                "SELECT removed_at IS NULL FROM note_file WHERE file_id = ?::uuid",
                                fileId))
                .isTrue();
        assertThat(
                        booleanQuery(
                                "SELECT cleanup_requested_at IS NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                fileId))
                .isTrue();

        mockMvc.perform(removeRequest(noteId, UUID.randomUUID().toString(), 3, emptyDocument()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.committedVersion").value(4))
                .andExpect(jsonPath("$.note.content").value(nullValue()));
        assertThat(
                        booleanQuery(
                                "SELECT removed_at IS NOT NULL FROM note_file WHERE file_id ="
                                        + " ?::uuid",
                                fileId))
                .isTrue();
        assertThat(
                        booleanQuery(
                                "SELECT cleanup_requested_at IS NOT NULL FROM file_metadata WHERE"
                                        + " id = ?::uuid",
                                fileId))
                .isTrue();
        assertThat(storage.deleteCount()).isZero();
    }

    @Test
    void exactRemovalReplayReturnsOriginalCommitVersionAndLatestNoteWithoutRepeatingCleanup()
            throws Exception {
        long noteId = createNote();
        String fileId = prepareAndTransfer(noteId, UUID.randomUUID().toString());
        finalizeImage(noteId, fileId, UUID.randomUUID().toString(), 0, imageDocument(fileId));
        String operationId = UUID.randomUUID().toString();
        String requestContent = emptyDocument();

        mockMvc.perform(removeRequest(noteId, operationId, 1, requestContent))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.committedVersion").value(2))
                .andExpect(jsonPath("$.note.version").value(2));
        mockMvc.perform(
                        patch("/api/v1/notes/{id}", noteId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"expectedVersion\":2,\"title\":\"Edited later\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(3));

        mockMvc.perform(removeRequest(noteId, operationId, 1, requestContent))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.committedVersion").value(2))
                .andExpect(jsonPath("$.note.version").value(3))
                .andExpect(jsonPath("$.note.title").value("Edited later"));
        mockMvc.perform(removeRequest(noteId, operationId, 1, imageDocument(fileId)))
                .andExpect(status().isConflict());

        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isEqualTo(3L);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_image_mutation_receipt"
                                        + " WHERE operation_id = ?::uuid",
                                Long.class,
                                operationId))
                .isEqualTo(1L);
        assertThat(
                        booleanQuery(
                                "SELECT cleanup_requested_at IS NOT NULL FROM file_metadata WHERE"
                                        + " id = ?::uuid",
                                fileId))
                .isTrue();
    }

    @Test
    void exactFinalizeReplayReturnsOriginalVersionAndLatestNoteWithoutReclaimingFile()
            throws Exception {
        long noteId = createNote();
        String fileId = prepareAndTransfer(noteId, UUID.randomUUID().toString());
        String operationId = UUID.randomUUID().toString();
        String requestContent = imageDocument(fileId);
        finalizeImage(noteId, fileId, operationId, 0, requestContent);

        mockMvc.perform(
                        patch("/api/v1/notes/{id}", noteId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"expectedVersion\":1,\"title\":\"Edited later\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2));

        mockMvc.perform(finalizeRequest(noteId, fileId, operationId, 0, requestContent))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.committedVersion").value(1))
                .andExpect(jsonPath("$.note.version").value(2))
                .andExpect(jsonPath("$.note.title").value("Edited later"));
        mockMvc.perform(finalizeRequest(noteId, fileId, operationId, 1, requestContent))
                .andExpect(status().isConflict());

        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isEqualTo(2L);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_image_mutation_receipt"
                                        + " WHERE operation_id = ?::uuid",
                                Long.class,
                                operationId))
                .isEqualTo(1L);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE file_id = ?::uuid"
                                        + " AND attached_at IS NOT NULL AND removed_at IS NULL",
                                Long.class,
                                fileId))
                .isEqualTo(1L);
        assertThat(storage.putCount()).isEqualTo(1);
    }

    @Test
    void concurrentExactFinalizeRequestsCommitOneMutationAndBothReplaySuccessfully()
            throws Exception {
        long noteId = createNote();
        String fileId = prepareAndTransfer(noteId, UUID.randomUUID().toString());
        String operationId = UUID.randomUUID().toString();
        String content = imageDocument(fileId);
        var executor = Executors.newFixedThreadPool(2);
        var start = new CountDownLatch(1);
        try {
            var first =
                    executor.submit(
                            () ->
                                    performAfter(
                                            start,
                                            finalizeRequest(
                                                    noteId, fileId, operationId, 0, content)));
            var second =
                    executor.submit(
                            () ->
                                    performAfter(
                                            start,
                                            finalizeRequest(
                                                    noteId, fileId, operationId, 0, content)));
            start.countDown();
            var firstResult = first.get(30, TimeUnit.SECONDS);
            var secondResult = second.get(30, TimeUnit.SECONDS);

            assertThat(
                            List.of(
                                    firstResult.getResponse().getStatus(),
                                    secondResult.getResponse().getStatus()))
                    .containsOnly(200);
            assertThat(
                            (Number)
                                    JsonPath.read(
                                            firstResult.getResponse().getContentAsString(),
                                            "$.committedVersion"))
                    .isEqualTo(1);
            assertThat(
                            (Number)
                                    JsonPath.read(
                                            secondResult.getResponse().getContentAsString(),
                                            "$.committedVersion"))
                    .isEqualTo(1);
        } finally {
            executor.shutdownNow();
        }

        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isEqualTo(1L);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_image_mutation_receipt"
                                        + " WHERE operation_id = ?::uuid",
                                Long.class,
                                operationId))
                .isEqualTo(1L);
        assertThat(storage.putCount()).isEqualTo(1);
    }

    @Test
    void differentFinalizeKeysAtOneVersionHaveOneWinnerAndNoPartialLosingEffect() throws Exception {
        long noteId = createNote();
        String fileId = prepareAndTransfer(noteId, UUID.randomUUID().toString());
        var executor = Executors.newFixedThreadPool(2);
        var start = new CountDownLatch(1);
        try {
            var first =
                    executor.submit(
                            () ->
                                    performAfter(
                                            start,
                                            finalizeRequest(
                                                    noteId,
                                                    fileId,
                                                    UUID.randomUUID().toString(),
                                                    0,
                                                    imageDocument(fileId))));
            var second =
                    executor.submit(
                            () ->
                                    performAfter(
                                            start,
                                            finalizeRequest(
                                                    noteId,
                                                    fileId,
                                                    UUID.randomUUID().toString(),
                                                    0,
                                                    imageDocument(fileId))));
            start.countDown();
            var results =
                    List.of(first.get(30, TimeUnit.SECONDS), second.get(30, TimeUnit.SECONDS));

            assertThat(results.stream().map(result -> result.getResponse().getStatus()).toList())
                    .withFailMessage(
                            "Unexpected concurrent responses: %s; resolved exceptions: %s",
                            results.stream()
                                    .map(
                                            result ->
                                                    new String(
                                                            result.getResponse()
                                                                    .getContentAsByteArray(),
                                                            StandardCharsets.UTF_8))
                                    .toList(),
                            results.stream().map(MvcResult::getResolvedException).toList())
                    .containsExactlyInAnyOrder(200, 409);
        } finally {
            executor.shutdownNow();
        }

        assertThat(jdbc.queryForObject("SELECT version FROM note WHERE id = ?", Long.class, noteId))
                .isEqualTo(1L);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_image_mutation_receipt"
                                        + " WHERE note_id = ?",
                                Long.class,
                                noteId))
                .isEqualTo(1L);
        assertThat(
                        booleanQuery(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                fileId))
                .isTrue();
    }

    @Test
    void globalReceiptKeyCollisionRollsBackSecondNotesClaimAndDocumentMutation() throws Exception {
        long firstNoteId = createNote();
        String firstFileId = prepareAndTransfer(firstNoteId, UUID.randomUUID().toString());
        finalizeImage(
                firstNoteId,
                firstFileId,
                UUID.randomUUID().toString(),
                0,
                imageDocument(firstFileId));
        String sharedOperationId = UUID.randomUUID().toString();
        mockMvc.perform(removeRequest(firstNoteId, sharedOperationId, 1, emptyDocument()))
                .andExpect(status().isOk());

        long secondNoteId = createNote();
        String secondFileId = prepareAndTransfer(secondNoteId, UUID.randomUUID().toString());
        mockMvc.perform(
                        finalizeRequest(
                                secondNoteId,
                                secondFileId,
                                sharedOperationId,
                                0,
                                imageDocument(secondFileId)))
                .andExpect(status().isConflict());

        assertThat(
                        jdbc.queryForObject(
                                "SELECT version FROM note WHERE id = ?", Long.class, secondNoteId))
                .isZero();
        assertThat(booleanQuery("SELECT content IS NULL FROM note WHERE id = ?", secondNoteId))
                .isTrue();
        assertThat(
                        booleanQuery(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                secondFileId))
                .isFalse();
        assertThat(
                        booleanQuery(
                                "SELECT attached_at IS NOT NULL FROM note_file WHERE file_id ="
                                        + " ?::uuid",
                                secondFileId))
                .isFalse();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_image_mutation_receipt"
                                        + " WHERE operation_id = ?::uuid",
                                Long.class,
                                sharedOperationId))
                .isEqualTo(1L);
    }

    @Test
    void imageMutationBodiesRejectUnknownFieldsAndRequestsOverTheNoteJsonLimit() throws Exception {
        long noteId = createNote();
        String fileId = prepareAndTransfer(noteId, UUID.randomUUID().toString());
        String operationId = UUID.randomUUID().toString();
        mockMvc.perform(
                        finalizeRequest(noteId, fileId, operationId, 0, imageDocument(fileId))
                                .content(
                                        "{\"content\":"
                                                + imageDocumentValue(fileId)
                                                + ",\"unexpected\":true}"))
                .andExpect(status().isBadRequest());

        String oversized =
                "{\"content\":"
                        + emptyDocumentValue()
                        + ",\"padding\":\""
                        + "x".repeat((int) NoteRequestBodyLimitAdvice.MAX_REQUEST_BYTES + 1)
                        + "\"}";
        mockMvc.perform(
                        post("/api/v1/notes/{id}/images/remove", noteId)
                                .cookie(ownerCookie)
                                .header("Idempotency-Key", UUID.randomUUID().toString())
                                .header("X-Expected-Version", "0")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(oversized))
                .andExpect(status().is(413));
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_metadata WHERE id = ?::uuid"
                                        + " AND user_id = ?",
                                Long.class,
                                fileId,
                                ownerId))
                .isEqualTo(1L);
        assertThat(
                        booleanQuery(
                                "SELECT claimed_at IS NOT NULL FROM file_metadata WHERE id ="
                                        + " ?::uuid",
                                fileId))
                .isFalse();
    }

    private void finalizeImage(
            long noteId, String fileId, String operationId, long expectedVersion, String content)
            throws Exception {
        mockMvc.perform(finalizeRequest(noteId, fileId, operationId, expectedVersion, content))
                .andExpect(status().isOk());
    }

    private MvcResult performAfter(
            CountDownLatch start,
            org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder request)
            throws Exception {
        assertThat(start.await(10, TimeUnit.SECONDS)).isTrue();
        return mockMvc.perform(request).andReturn();
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder
            finalizeRequest(
                    long noteId,
                    String fileId,
                    String operationId,
                    long expectedVersion,
                    String content) {
        return post("/api/v1/notes/{id}/images/{fileId}/finalize", noteId, fileId)
                .cookie(ownerCookie)
                .header("Idempotency-Key", operationId)
                .header("X-Expected-Version", expectedVersion)
                .contentType(MediaType.APPLICATION_JSON)
                .content(content);
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder
            removeRequest(long noteId, String operationId, long expectedVersion, String content) {
        return post("/api/v1/notes/{id}/images/remove", noteId)
                .cookie(ownerCookie)
                .header("Idempotency-Key", operationId)
                .header("X-Expected-Version", expectedVersion)
                .contentType(MediaType.APPLICATION_JSON)
                .content(content);
    }

    private String prepareAndTransfer(long noteId, String requestKey) throws Exception {
        String fileId = prepare(noteId, requestKey);
        mockMvc.perform(
                        put("/api/v1/notes/{id}/images/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.disposition").value("VERIFIED"));
        return fileId;
    }

    private String prepare(long noteId, String requestKey) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/images/prepare", noteId)
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", requestKey)
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(descriptor(requestKey + ".webp")))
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
                                        .content("{\"title\":\"Inline image mutation\"}"))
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

    private static String descriptor(String filename) throws Exception {
        return "{\"originalFilename\":\""
                + filename
                + "\",\"declaredContentType\":\"image/webp\",\"expectedSize\":"
                + VALID_WEBP.length
                + ",\"expectedSha256\":\""
                + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(VALID_WEBP))
                + "\"}";
    }

    private static String imageDocument(String fileId) {
        return "{\"content\":" + imageDocumentValue(fileId) + "}";
    }

    private static String imageDocumentValue(String fileId) {
        return "{\"type\":\"doc\",\"content\":[{\"type\":\"image\",\"attrs\":{"
                + "\"fileId\":\""
                + fileId
                + "\",\"alt\":\"chart\"}}]}";
    }

    private static String duplicateImageDocument(String fileId) {
        String image =
                imageDocumentValue(fileId)
                        .substring(
                                "{\"type\":\"doc\",\"content\":[".length(),
                                imageDocumentValue(fileId).length() - 2);
        return "{\"type\":\"doc\",\"content\":[" + image + "," + image + "]}";
    }

    private static String emptyDocument() {
        return "{\"content\":" + emptyDocumentValue() + "}";
    }

    private static String emptyDocumentValue() {
        return "{\"type\":\"doc\",\"content\":[]}";
    }

    private Boolean booleanQuery(String sql, String fileId) {
        return jdbc.queryForObject(sql, Boolean.class, fileId);
    }

    private Boolean booleanQuery(String sql, Long noteId) {
        return jdbc.queryForObject(sql, Boolean.class, noteId);
    }

    private static byte[] fixture(String resource) {
        try (var input = NoteImageMutationIntegrationTest.class.getResourceAsStream(resource)) {
            if (input == null) throw new IllegalArgumentException("missing fixture: " + resource);
            return input.readAllBytes();
        } catch (Exception exception) {
            throw new IllegalStateException("unable to load fixture: " + resource, exception);
        }
    }
}
