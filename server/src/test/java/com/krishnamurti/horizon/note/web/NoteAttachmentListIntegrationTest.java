package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.query.InspectFileQuery;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.RecordingObjectStorage;
import com.krishnamurti.horizon.file.application.RecoveryClock;
import com.krishnamurti.horizon.note.infrastructure.NoteFileRepository;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
import java.io.InputStream;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@SpringBootTest
@AutoConfigureMockMvc
@Import({TestcontainersConfiguration.class, FileApplicationTestConfiguration.class})
class NoteAttachmentListIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");

    @Autowired private MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private RecordingObjectStorage storage;
    @MockitoSpyBean private NoteFileRepository noteFileRepository;
    @MockitoSpyBean private FileService fileService;
    @MockitoSpyBean private RecoveryClock recoveryClock;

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
    void listAndBrowseCountsIncludeOnlyLiveRegularAttachmentsInStableOrder() throws Exception {
        long noteId = createNote("List attachments");
        String first = prepareTransferAndFinalize(noteId, "first.webp", 0);
        String second = prepareTransferAndFinalize(noteId, "second.webp", 1);
        String tied = prepareTransferAndFinalize(noteId, "tied.webp", 2);
        String removed = prepareTransferAndFinalize(noteId, "removed.webp", 3);
        String pending = prepare(noteId, "pending.webp");

        Instant attachmentBase =
                jdbc.queryForObject("SELECT CURRENT_TIMESTAMP", java.sql.Timestamp.class)
                        .toInstant();
        List<String> preparedFiles = List.of(first, second, tied, removed);
        for (int index = 0; index < preparedFiles.size(); index++) {
            jdbc.update(
                    "UPDATE note_file SET prepared_at = ?::timestamptz - (? * INTERVAL '2 seconds')"
                            + " WHERE file_id = ?::uuid",
                    java.sql.Timestamp.from(attachmentBase),
                    preparedFiles.size() - index,
                    preparedFiles.get(index));
        }
        jdbc.update(
                "UPDATE note_file SET attached_at = ?::timestamptz + INTERVAL '2 seconds' "
                        + "WHERE file_id = ?::uuid",
                java.sql.Timestamp.from(attachmentBase),
                first);
        jdbc.update(
                "UPDATE note_file SET attached_at = ?::timestamptz + INTERVAL '1 second' "
                        + "WHERE file_id = ?::uuid",
                java.sql.Timestamp.from(attachmentBase),
                second);
        jdbc.update(
                "UPDATE note_file SET attached_at = ?::timestamptz + INTERVAL '2 seconds' "
                        + "WHERE file_id = ?::uuid",
                java.sql.Timestamp.from(attachmentBase),
                tied);
        jdbc.update(
                "UPDATE note_file SET attached_at = ?::timestamptz + INTERVAL '3 seconds' "
                        + "WHERE file_id = ?::uuid",
                java.sql.Timestamp.from(attachmentBase),
                removed);
        jdbc.update(
                "UPDATE note_file SET removed_at = attached_at WHERE file_id = ?::uuid", removed);
        storage.resetReadTracking();

        List<String> tieOrder = new ArrayList<>(List.of(first, tied));
        tieOrder.sort(Comparator.naturalOrder());
        List<String> expectedFileOrder = new ArrayList<>(List.of(second));
        expectedFileOrder.addAll(tieOrder);
        MvcResult attachmentList =
                mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.items.length()").value(3))
                        .andExpect(jsonPath("$.items[0].fileId").value(second))
                        .andExpect(jsonPath("$.items[0].originalFilename").value("second.webp"))
                        .andExpect(jsonPath("$.items[0].format").value("WEBP"))
                        .andExpect(jsonPath("$.items[0].sizeBytes").value(VALID_WEBP.length))
                        .andReturn();
        assertThat(
                        JsonPath.<List<String>>read(
                                attachmentList.getResponse().getContentAsString(),
                                "$.items[*].fileId"))
                .containsExactlyElementsOf(expectedFileOrder);

        mockMvc.perform(get("/api/v1/notes").cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].attachmentCount").value(3));
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE file_id = ?::uuid",
                                Long.class,
                                pending))
                .isEqualTo(1L);
        assertThat(storage.getCount()).isZero();

        String foreignEmail = UUID.randomUUID() + "@example.com";
        userCommandService.register(foreignEmail, PASSWORD);
        Cookie foreignCookie = login(foreignEmail);
        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(foreignCookie))
                .andExpect(status().isNotFound());
    }

    @Test
    void detachDuringMetadataInspectionDoesNotFailListOrReturnDetachedAttachment()
            throws Exception {
        long noteId = createNote("Detach during list");
        String detached = prepareTransferAndFinalize(noteId, "detached.webp", 0);
        String remaining = prepareTransferAndFinalize(noteId, "remaining.webp", 1);
        CountDownLatch inspectStarted = new CountDownLatch(1);
        CountDownLatch allowInspect = new CountDownLatch(1);
        UUID detachedId = UUID.fromString(detached);

        doAnswer(
                        invocation -> {
                            InspectFileQuery query = invocation.getArgument(0);
                            if (query.file().fileId().equals(detachedId)) {
                                inspectStarted.countDown();
                                if (!allowInspect.await(10, TimeUnit.SECONDS)) {
                                    throw new IllegalStateException(
                                            "Timed out waiting for concurrent detach");
                                }
                            }
                            return invocation.callRealMethod();
                        })
                .when(fileService)
                .inspect(any(InspectFileQuery.class));

        CompletableFuture<MvcResult> listing =
                CompletableFuture.supplyAsync(
                        () -> {
                            try {
                                return mockMvc.perform(
                                                get("/api/v1/notes/{id}/files", noteId)
                                                        .cookie(ownerCookie))
                                        .andReturn();
                            } catch (Exception exception) {
                                throw new java.util.concurrent.CompletionException(exception);
                            }
                        });

        try {
            assertThat(inspectStarted.await(10, TimeUnit.SECONDS)).isTrue();
            mockMvc.perform(
                            delete("/api/v1/notes/{id}/files/{fileId}", noteId, detached)
                                    .cookie(ownerCookie)
                                    .header("X-Expected-Version", 2))
                    .andExpect(status().isOk());
        } finally {
            allowInspect.countDown();
        }

        MvcResult result = listing.get(10, TimeUnit.SECONDS);
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        assertThat(
                        JsonPath.<List<String>>read(
                                result.getResponse().getContentAsString(), "$.items[*].fileId"))
                .containsExactly(remaining);
    }

    @Test
    void metadataFailureForStillLiveAttachmentFailsClosed() throws Exception {
        long noteId = createNote("Live metadata failure");
        prepareTransferAndFinalize(noteId, "unavailable.webp", 0);
        doThrow(
                        new FileOperationException(
                                FileOperationException.Reason.NOT_FOUND_OR_FORBIDDEN,
                                "Attachment metadata is unavailable"))
                .when(fileService)
                .inspect(any(InspectFileQuery.class));

        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                .andExpect(status().isNotFound());
    }

    @Test
    void repeatedListAccessPrunesTerminalPendingRowsInBoundedPages() throws Exception {
        long noteId = createNote("Prune pending uploads");
        Instant createdAt = Instant.parse("2026-01-01T00:00:00Z");
        doReturn(createdAt).when(recoveryClock).now();
        List<String> pendingFileIds = new ArrayList<>();
        for (int index = 0; index < 19; index++) {
            String fileId = prepare(noteId, "pending-" + index + ".webp");
            pendingFileIds.add(fileId);
            jdbc.update(
                    "UPDATE note_file SET prepared_at = TIMESTAMPTZ '2000-01-01 00:00:00+00' "
                            + "+ (? * INTERVAL '1 second') WHERE file_id = ?::uuid",
                    index,
                    fileId);
        }
        for (int index = 0; index < 16; index++) {
            jdbc.update(
                    "UPDATE file_metadata SET expires_at = created_at + INTERVAL '30 days' "
                            + "WHERE id = ?::uuid",
                    pendingFileIds.get(index));
        }
        String expired = pendingFileIds.get(16);
        String cleanupRequested = pendingFileIds.get(17);
        String purged = pendingFileIds.get(18);
        jdbc.update(
                "UPDATE file_metadata SET expires_at = created_at + INTERVAL '1 second' "
                        + "WHERE id = ?::uuid",
                expired);
        jdbc.update(
                "UPDATE file_metadata SET cleanup_requested_at = created_at + INTERVAL '1 second' "
                        + "WHERE id = ?::uuid",
                cleanupRequested);
        jdbc.update(
                "UPDATE file_metadata SET purged_at = created_at + INTERVAL '1 second', "
                        + "original_filename = NULL, declared_content_type = NULL, "
                        + "validated_format = NULL, expected_size_bytes = NULL, "
                        + "expected_sha256 = NULL, selected_attempt_id = NULL "
                        + "WHERE id = ?::uuid",
                purged);
        doReturn(createdAt.plusSeconds(2)).when(recoveryClock).now();
        var noteBefore =
                jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        storage.resetReadTracking();
        clearInvocations(fileService);
        doAnswer(
                        invocation -> {
                            assertThat(
                                            TransactionSynchronizationManager
                                                    .isActualTransactionActive())
                                    .isFalse();
                            return invocation.callRealMethod();
                        })
                .when(fileService)
                .inspect(any(InspectFileQuery.class));

        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(0));
        assertThat(pendingCount(noteId)).isEqualTo(19L);
        verify(fileService, times(16)).inspect(any(InspectFileQuery.class));

        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(0));

        for (String terminal : List.of(expired, cleanupRequested, purged)) {
            assertThat(
                            jdbc.queryForObject(
                                    "SELECT COUNT(*) FROM note_file WHERE note_id = ? AND file_id ="
                                            + " ?::uuid",
                                    Long.class,
                                    noteId,
                                    terminal))
                    .isZero();
        }
        verify(fileService, times(19)).inspect(any(InspectFileQuery.class));
        assertThat(pendingCount(noteId)).isEqualTo(16L);
        assertThat(storage.getCount()).isZero();
        assertThat(jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId))
                .containsExactlyInAnyOrderEntriesOf(noteBefore);
    }

    @Test
    void pendingPruneCandidatesStayScopedToOwnerAndNote() throws Exception {
        long firstNoteId = createNote("First pending note");
        String firstFileId = prepare(firstNoteId, "owned-pending.webp");
        long secondNoteId = createNote("Second pending note");
        String secondFileId = prepare(secondNoteId, "other-note-pending.webp");
        clearInvocations(fileService);

        mockMvc.perform(get("/api/v1/notes/{id}/files", secondNoteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(0));
        verify(fileService)
                .inspect(
                        argThat(
                                query ->
                                        query.file()
                                                .fileId()
                                                .equals(UUID.fromString(secondFileId))));
        verify(fileService, never())
                .inspect(
                        argThat(
                                query ->
                                        query.file()
                                                .fileId()
                                                .equals(UUID.fromString(firstFileId))));

        clearInvocations(fileService);
        mockMvc.perform(get("/api/v1/notes/{id}/files", firstNoteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(0));
        verify(fileService)
                .inspect(
                        argThat(
                                query ->
                                        query.file()
                                                .fileId()
                                                .equals(UUID.fromString(firstFileId))));
        verify(fileService, never())
                .inspect(
                        argThat(
                                query ->
                                        query.file()
                                                .fileId()
                                                .equals(UUID.fromString(secondFileId))));

        String foreignEmail = UUID.randomUUID() + "@example.com";
        userCommandService.register(foreignEmail, PASSWORD);
        Cookie foreignCookie = login(foreignEmail);
        clearInvocations(fileService);
        mockMvc.perform(get("/api/v1/notes/{id}/files", firstNoteId).cookie(foreignCookie))
                .andExpect(status().isNotFound());
        verify(fileService, never()).inspect(any(InspectFileQuery.class));
    }

    @Test
    void notePageLoadsAttachmentCountsWithOneBatchQuery() throws Exception {
        long firstNoteId = createNote("First page count");
        long secondNoteId = createNote("Second page count");
        prepareTransferAndFinalize(firstNoteId, "first-count.webp", 0);
        prepareTransferAndFinalize(secondNoteId, "second-count.webp", 0);
        clearInvocations(noteFileRepository);

        mockMvc.perform(get("/api/v1/notes?size=100").cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(2))
                .andExpect(jsonPath("$.items[0].attachmentCount").value(1))
                .andExpect(jsonPath("$.items[1].attachmentCount").value(1));

        verify(noteFileRepository, times(1)).countLiveByNoteIds(eq(ownerId), anyCollection());
    }

    private String prepareTransferAndFinalize(long noteId, String filename, long version)
            throws Exception {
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
                                .header("X-Expected-Version", version))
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

    private long pendingCount(long noteId) {
        return jdbc.queryForObject(
                "SELECT COUNT(*) FROM note_file WHERE note_id = ? AND attached_at IS NULL",
                Long.class,
                noteId);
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
                NoteAttachmentListIntegrationTest.class.getResourceAsStream(name)) {
            if (stream == null) throw new IllegalStateException("missing fixture " + name);
            return stream.readAllBytes();
        } catch (java.io.IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        }
    }
}
