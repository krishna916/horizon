package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.RecordingObjectStorage;
import com.krishnamurti.horizon.file.application.port.ObjectNotFoundException;
import com.krishnamurti.horizon.file.application.port.ObjectStorageException;
import com.krishnamurti.horizon.file.application.port.StoredObject;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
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
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

@SpringBootTest
@AutoConfigureMockMvc
@Import({TestcontainersConfiguration.class, FileApplicationTestConfiguration.class})
class NoteAttachmentDownloadIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");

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
    void downloadStreamsOriginalBytesWithSafeAttachmentHeadersAndClosesTheObject()
            throws Exception {
        long noteId = createNote();
        String filename = "café \"chart\".webp";
        String fileId = prepareTransferAndFinalize(noteId, filename);
        storage.resetReadTracking();

        MvcResult result =
                mockMvc.perform(
                                get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                        .cookie(ownerCookie))
                        .andExpect(status().isOk())
                        .andReturn();

        assertThat(result.getResponse().getContentAsByteArray()).containsExactly(VALID_WEBP);
        assertThat(result.getResponse().getContentType()).isEqualTo("image/webp");
        assertThat(result.getResponse().getHeader("Content-Length"))
                .isEqualTo(Integer.toString(VALID_WEBP.length));
        assertThat(result.getResponse().getHeader("Content-Disposition"))
                .contains("attachment", "filename*=UTF-8''", "%22chart%22.webp");
        assertThat(result.getResponse().getHeader("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(result.getResponse().getHeader("Cache-Control")).contains("private", "no-store");
        assertThat(storage.getCount()).isEqualTo(1);
        assertThat(storage.closedReadStreamCount()).isEqualTo(1);
    }

    @Test
    void pendingRemovedForeignAndTrashedAttachmentsAreDeniedBeforeStorageRead() throws Exception {
        long noteId = createNote();
        String pending = prepare(noteId, "pending.webp");
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, pending)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());
        assertThat(storage.getCount()).isZero();

        String attached = prepareTransferAndFinalize(noteId, "attached.webp");
        String foreignEmail = UUID.randomUUID() + "@example.com";
        userCommandService.register(foreignEmail, PASSWORD);
        Cookie foreignCookie = login(foreignEmail);
        storage.resetReadTracking();
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, attached)
                                .cookie(foreignCookie))
                .andExpect(status().isNotFound());
        assertThat(storage.getCount()).isZero();

        jdbc.update(
                "UPDATE note_file SET removed_at = attached_at WHERE file_id = ?::uuid", attached);
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, attached)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());
        assertThat(storage.getCount()).isZero();

        jdbc.update("UPDATE note_file SET removed_at = NULL WHERE file_id = ?::uuid", attached);
        mockMvc.perform(
                        post("/api/v1/notes/{id}/archive", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 1))
                .andExpect(status().isOk());
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, attached)
                                .cookie(ownerCookie))
                .andExpect(status().isOk());
        assertThat(storage.getCount()).isEqualTo(1);

        storage.resetReadTracking();
        mockMvc.perform(
                        org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete(
                                        "/api/v1/notes/{id}", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 2))
                .andExpect(status().isOk());
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, attached)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());
        assertThat(storage.getCount()).isZero();
    }

    @Test
    void detachOrTrashCommittedDuringProviderOpenDeniesDownloadAndClosesStream() throws Exception {
        long detachedNoteId = createNote();
        String detachedFileId = prepareTransferAndFinalize(detachedNoteId, "detach-race.webp");
        assertProviderOpenRaceIsDenied(
                detachedNoteId,
                detachedFileId,
                delete("/api/v1/notes/{id}/files/{fileId}", detachedNoteId, detachedFileId)
                        .cookie(ownerCookie)
                        .header("X-Expected-Version", 1));

        long trashedNoteId = createNote();
        String trashedFileId = prepareTransferAndFinalize(trashedNoteId, "trash-race.webp");
        assertProviderOpenRaceIsDenied(
                trashedNoteId,
                trashedFileId,
                delete("/api/v1/notes/{id}", trashedNoteId)
                        .cookie(ownerCookie)
                        .header("X-Expected-Version", 1));
    }

    @Test
    void downloadPastFinalAdmissionMayFinishButLaterReadsAreDenied() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "admitted-stream.webp");
        storage.resetReadTracking();
        CountDownLatch firstReadStarted = new CountDownLatch(1);
        CountDownLatch allowStreamingToFinish = new CountDownLatch(1);
        AtomicInteger closeCount = new AtomicInteger();
        InputStream delayed =
                new InputStream() {
                    private final ByteArrayInputStream source =
                            new ByteArrayInputStream(VALID_WEBP);
                    private boolean firstRead = true;

                    private void awaitFirstReadRelease() throws IOException {
                        if (!firstRead) return;
                        firstRead = false;
                        firstReadStarted.countDown();
                        try {
                            if (!allowStreamingToFinish.await(10, TimeUnit.SECONDS)) {
                                throw new IOException("Timed out waiting to finish streaming");
                            }
                        } catch (InterruptedException exception) {
                            Thread.currentThread().interrupt();
                            throw new IOException(
                                    "Interrupted while waiting to finish streaming", exception);
                        }
                    }

                    @Override
                    public int read() throws IOException {
                        awaitFirstReadRelease();
                        return source.read();
                    }

                    @Override
                    public int read(byte[] bytes, int offset, int length) throws IOException {
                        awaitFirstReadRelease();
                        return source.read(bytes, offset, length);
                    }

                    @Override
                    public void close() throws IOException {
                        closeCount.incrementAndGet();
                        source.close();
                    }
                };
        storage.nextGetObject(() -> new StoredObject(delayed, VALID_WEBP.length, "image/webp"));

        try (var executor = Executors.newSingleThreadExecutor()) {
            var download =
                    executor.submit(
                            () ->
                                    mockMvc.perform(
                                                    get(
                                                                    "/api/v1/notes/{id}/files/{fileId}/download",
                                                                    noteId,
                                                                    fileId)
                                                            .cookie(ownerCookie))
                                            .andReturn());
            try {
                assertThat(firstReadStarted.await(5, TimeUnit.SECONDS)).isTrue();
                mockMvc.perform(
                                delete("/api/v1/notes/{id}/files/{fileId}", noteId, fileId)
                                        .cookie(ownerCookie)
                                        .header("X-Expected-Version", 1))
                        .andExpect(status().isOk());
            } finally {
                allowStreamingToFinish.countDown();
            }

            MvcResult admitted = download.get(5, TimeUnit.SECONDS);
            assertThat(admitted.getResponse().getStatus()).isEqualTo(200);
            assertThat(admitted.getResponse().getContentAsByteArray()).containsExactly(VALID_WEBP);
        } finally {
            allowStreamingToFinish.countDown();
        }

        assertThat(closeCount).hasValue(1);
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());
        assertThat(storage.getCount()).isEqualTo(1);
    }

    private void assertProviderOpenRaceIsDenied(
            long noteId, String fileId, MockHttpServletRequestBuilder mutation) throws Exception {
        storage.resetReadTracking();
        CountDownLatch providerOpenStarted = new CountDownLatch(1);
        CountDownLatch allowProviderOpenToFinish = new CountDownLatch(1);
        AtomicInteger closeCount = new AtomicInteger();
        storage.nextGetObject(
                () -> {
                    providerOpenStarted.countDown();
                    try {
                        if (!allowProviderOpenToFinish.await(10, TimeUnit.SECONDS)) {
                            throw new IllegalStateException(
                                    "Timed out waiting to finish provider open");
                        }
                    } catch (InterruptedException exception) {
                        Thread.currentThread().interrupt();
                        throw new IllegalStateException(
                                "Interrupted while waiting to finish provider open", exception);
                    }
                    return new StoredObject(
                            new ByteArrayInputStream(VALID_WEBP) {
                                @Override
                                public void close() throws IOException {
                                    closeCount.incrementAndGet();
                                    super.close();
                                }
                            },
                            VALID_WEBP.length,
                            "image/webp");
                });

        try (var executor = Executors.newSingleThreadExecutor()) {
            var download =
                    executor.submit(
                            () ->
                                    mockMvc.perform(
                                                    get(
                                                                    "/api/v1/notes/{id}/files/{fileId}/download",
                                                                    noteId,
                                                                    fileId)
                                                            .cookie(ownerCookie))
                                            .andReturn());
            try {
                assertThat(providerOpenStarted.await(5, TimeUnit.SECONDS)).isTrue();
                mockMvc.perform(mutation).andExpect(status().isOk());
            } finally {
                allowProviderOpenToFinish.countDown();
            }

            MvcResult denied = download.get(5, TimeUnit.SECONDS);
            assertThat(denied.getResponse().getStatus()).isEqualTo(404);
            assertThat(denied.getResponse().getHeader("Content-Disposition")).isNull();
            assertThat(denied.getResponse().getContentAsByteArray()).isNotEqualTo(VALID_WEBP);
        } finally {
            allowProviderOpenToFinish.countDown();
        }

        assertThat(closeCount).hasValue(1);

        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());
        assertThat(storage.getCount()).isEqualTo(1);
    }

    @Test
    void missingObjectAndProviderFailureAreMappedBeforeDownloadHeaders() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "missing.webp");
        storage.resetReadTracking();
        storage.nextGetObject(
                () -> {
                    throw new ObjectNotFoundException("simulated missing object", null);
                });

        MvcResult missing =
                mockMvc.perform(
                                get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                        .cookie(ownerCookie))
                        .andExpect(status().isNotFound())
                        .andReturn();
        assertThat(missing.getResponse().getHeader("Content-Disposition")).isNull();
        assertThat(missing.getResponse().getContentAsString()).doesNotContain("simulated missing");

        storage.nextGetObject(
                () -> {
                    throw new ObjectStorageException("simulated provider credential details");
                });
        MvcResult unavailable =
                mockMvc.perform(
                                get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                        .cookie(ownerCookie))
                        .andExpect(status().isServiceUnavailable())
                        .andReturn();
        assertThat(unavailable.getResponse().getHeader("Content-Disposition")).isNull();
        assertThat(unavailable.getResponse().getContentAsString())
                .doesNotContain("simulated provider credential details");
        assertThat(storage.getCount()).isEqualTo(2);
    }

    @Test
    void copyFailureClosesTheProviderStream() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "copy-failure.webp");
        AtomicInteger closeCount = new AtomicInteger();
        InputStream failed =
                new InputStream() {
                    @Override
                    public int read() throws IOException {
                        throw new IOException("simulated read failure");
                    }

                    @Override
                    public int read(byte[] bytes, int offset, int length) throws IOException {
                        throw new IOException("simulated read failure");
                    }

                    @Override
                    public void close() {
                        closeCount.incrementAndGet();
                    }
                };
        storage.nextGetObject(() -> new StoredObject(failed, VALID_WEBP.length, "image/webp"));

        MvcResult result =
                mockMvc.perform(
                                get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                        .cookie(ownerCookie))
                        .andExpect(status().isServiceUnavailable())
                        .andExpect(
                                content()
                                        .contentTypeCompatibleWith(
                                                MediaType.APPLICATION_PROBLEM_JSON))
                        .andExpect(jsonPath("$.title").value("Attachment Request Failed"))
                        .andExpect(
                                jsonPath("$.detail")
                                        .value("Attachment storage is temporarily unavailable."))
                        .andExpect(jsonPath("$.status").value(503))
                        .andExpect(jsonPath("$.code").doesNotExist())
                        .andReturn();
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain("simulated read failure");
        assertThat(closeCount).hasValue(1);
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
                                        .content("{\"title\":\"Download target\"}"))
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
                + filename.replace("\\", "\\\\").replace("\"", "\\\"")
                + "\",\"declaredContentType\":\"image/webp\",\"expectedSize\":"
                + VALID_WEBP.length
                + ",\"expectedSha256\":\""
                + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(VALID_WEBP))
                + "\"}";
    }

    private static byte[] fixture(String name) {
        try (InputStream stream =
                NoteAttachmentDownloadIntegrationTest.class.getResourceAsStream(name)) {
            if (stream == null) throw new IllegalStateException("missing fixture " + name);
            return stream.readAllBytes();
        } catch (java.io.IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        }
    }
}
