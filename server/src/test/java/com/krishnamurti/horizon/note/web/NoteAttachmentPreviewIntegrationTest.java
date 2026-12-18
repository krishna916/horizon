package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.RecordingObjectStorage;
import com.krishnamurti.horizon.file.application.port.ObjectStorageException;
import com.krishnamurti.horizon.file.application.port.StoredObject;
import com.krishnamurti.horizon.file.infrastructure.FileProperties;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Random;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;
import javax.imageio.ImageIO;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.assertj.core.api.SoftAssertions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "server.tomcat.keep-alive-timeout=2s")
@AutoConfigureMockMvc
@Import({TestcontainersConfiguration.class, FileApplicationTestConfiguration.class})
class NoteAttachmentPreviewIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");
    private static final HttpClient HTTP =
            HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    @Autowired private MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private RecordingObjectStorage storage;
    @Autowired private FileProperties fileProperties;
    @LocalServerPort private int serverPort;

    private Cookie ownerCookie;

    @BeforeEach
    void createOwnerSessionAndResetStorage() throws Exception {
        storage.reset();
        String email = UUID.randomUUID() + "@example.com";
        userCommandService.register(email, PASSWORD);
        ownerCookie = login(email);
    }

    @ParameterizedTest
    @MethodSource("previewableFixtures")
    void previewReturnsVerifiedBytesAndSafeFormatHeaders(FileFixture file) throws Exception {
        long noteId = createNote("Preview target");
        String fileId = uploadAndFinalize(noteId, file);
        storage.resetReadTracking();

        MvcResult result =
                preview(noteId, fileId, ownerCookie).andExpect(status().isOk()).andReturn();

        assertThat(result.getResponse().getContentAsByteArray()).containsExactly(file.bytes());
        assertThat(result.getResponse().getHeader("Content-Length"))
                .isEqualTo(Integer.toString(file.bytes().length));
        assertThat(
                        MediaType.parseMediaType(result.getResponse().getContentType())
                                .isCompatibleWith(
                                        MediaType.parseMediaType(file.previewMediaType())))
                .isTrue();
        if (file.previewMediaType().startsWith("text/")) {
            assertThat(MediaType.parseMediaType(result.getResponse().getContentType()).getCharset())
                    .isEqualTo(StandardCharsets.UTF_8);
        }
        assertThat(result.getResponse().getHeader("Content-Disposition"))
                .contains(file.disposition(), "filename*=UTF-8''");
        assertThat(result.getResponse().getHeader("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(result.getResponse().getHeader("Cache-Control")).contains("private", "no-store");
        assertThat(storage.getCount()).isEqualTo(1);
        assertThat(storage.closedReadStreamCount()).isEqualTo(1);
    }

    @Test
    void previewEncodesUnicodeAndQuotedFilenamesWithoutHeaderInjection() throws Exception {
        FileFixture file =
                new FileFixture(
                        "café \"chart\".png",
                        "image/png",
                        imageBytes("png", 1, 1),
                        "image/png",
                        "inline");
        long noteId = createNote("Safe filename");
        String fileId = uploadAndFinalize(noteId, file);
        storage.resetReadTracking();

        MvcResult result =
                preview(noteId, fileId, ownerCookie).andExpect(status().isOk()).andReturn();

        assertThat(result.getResponse().getContentAsByteArray()).containsExactly(file.bytes());
        assertThat(result.getResponse().getHeader("Content-Disposition"))
                .contains("filename*=UTF-8''caf%C3%A9%20%22chart%22.png")
                .doesNotContain("\r", "\n");
    }

    @ParameterizedTest
    @MethodSource("downloadOnlyFixtures")
    void downloadOnlyFormatsReturnTypedGeneric422WithoutOpeningStorage(FileFixture file)
            throws Exception {
        long noteId = createNote("Download only");
        String fileId = uploadAndFinalize(noteId, file);
        storage.resetReadTracking();

        MvcResult result =
                preview(noteId, fileId, ownerCookie)
                        .andExpect(status().isUnprocessableEntity())
                        .andReturn();

        assertPreviewProblem(result, "PREVIEW_FORMAT_UNSUPPORTED");
        assertThat(storage.getCount()).isZero();
    }

    @ParameterizedTest
    @MethodSource("oversizedPreviewFixtures")
    void previewOverBudgetReturnsTypedGeneric422WithoutOpeningStorage(FileFixture file)
            throws Exception {
        long noteId = createNote("Oversized preview");
        String fileId = uploadAndFinalize(noteId, file);
        storage.resetReadTracking();

        MvcResult result =
                preview(noteId, fileId, ownerCookie)
                        .andExpect(status().isUnprocessableEntity())
                        .andReturn();

        assertPreviewProblem(result, "PREVIEW_SIZE_LIMIT_EXCEEDED");
        assertThat(storage.getCount()).isZero();
    }

    @Test
    void previewRejectsInvalidIdsAndRequiresAuthentication() throws Exception {
        long noteId = createNote("Invalid route input");
        String fileId = uploadAndFinalize(noteId, fixtureWebp());
        storage.resetReadTracking();

        MvcResult invalidNoteId =
                mockMvc.perform(
                                get("/api/v1/notes/not-a-number/files/{fileId}/preview", fileId)
                                        .cookie(ownerCookie))
                        .andExpect(status().isBadRequest())
                        .andReturn();
        String invalidNoteIdBody = invalidNoteId.getResponse().getContentAsString();
        assertThat(invalidNoteId.getResponse().getContentType())
                .contains("application/problem+json");
        assertThat(JsonPath.<Integer>read(invalidNoteIdBody, "$.status")).isEqualTo(400);
        assertThat(JsonPath.<String>read(invalidNoteIdBody, "$.title"))
                .isEqualTo("Validation Failed");
        assertThat(JsonPath.<String>read(invalidNoteIdBody, "$.instance"))
                .isEqualTo("/api/v1/notes");
        assertThat(JsonPath.<String>read(invalidNoteIdBody, "$.errors.id"))
                .isEqualTo("Must be a 64-bit integer.");
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/not-a-canonical-uuid/preview", noteId)
                                .cookie(ownerCookie))
                .andExpect(status().isBadRequest());
        MvcResult anonymous =
                preview(noteId, fileId, null).andExpect(status().isUnauthorized()).andReturn();

        assertNoSuccessHeaders(anonymous);
        assertThat(storage.getCount()).isZero();
    }

    @Test
    void previewHidesForeignOtherNotePendingExpiredRemovedTrashedAndMissingAttachments()
            throws Exception {
        long attachedNote = createNote("Attachment owner");
        String attachedFile = uploadAndFinalize(attachedNote, fixtureWebp());
        String foreignEmail = UUID.randomUUID() + "@example.com";
        userCommandService.register(foreignEmail, PASSWORD);
        Cookie foreignCookie = login(foreignEmail);
        long otherNote = createNote("Different Note");
        long inlineNote = createNote("Inline image role");
        String inlineFile = uploadAndFinalize(inlineNote, fixtureWebp());
        jdbc.update(
                "UPDATE note_file SET role = 'INLINE_IMAGE' WHERE file_id = ?::uuid", inlineFile);

        long pendingNote = createNote("Pending file");
        String pendingFile = prepare(pendingNote, fixtureWebp());

        long expiredNote = createNote("Expired file");
        String expiredFile = uploadAndFinalize(expiredNote, fixtureWebp());
        jdbc.update(
                "UPDATE file_metadata SET claimed_at = NULL, selected_attempt_id = NULL,"
                        + " expires_at = created_at + INTERVAL '1 microsecond'"
                        + " WHERE id = ?::uuid",
                expiredFile);

        long removedNote = createNote("Removed file");
        String removedFile = uploadAndFinalize(removedNote, fixtureWebp());
        jdbc.update(
                "UPDATE note_file SET removed_at = attached_at WHERE file_id = ?::uuid",
                removedFile);

        long trashedNote = createNote("Trashed file");
        String trashedFile = uploadAndFinalize(trashedNote, fixtureWebp());
        mockMvc.perform(
                        delete("/api/v1/notes/{id}", trashedNote)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 1))
                .andExpect(status().isOk());

        // Upload finalization verifies the stored object. Exclude those setup reads from the
        // provider-open assertion so it measures only the denied preview requests below.
        storage.resetReadTracking();

        assertNotFound(preview(attachedNote, attachedFile, foreignCookie).andReturn());
        assertNotFound(preview(otherNote, attachedFile, ownerCookie).andReturn());
        assertNotFound(preview(inlineNote, inlineFile, ownerCookie).andReturn());
        assertNotFound(preview(pendingNote, pendingFile, ownerCookie).andReturn());
        assertNotFound(preview(expiredNote, expiredFile, ownerCookie).andReturn());
        assertNotFound(preview(removedNote, removedFile, ownerCookie).andReturn());
        assertNotFound(preview(trashedNote, trashedFile, ownerCookie).andReturn());
        assertNotFound(
                preview(attachedNote, UUID.randomUUID().toString(), ownerCookie).andReturn());
        assertThat(storage.getCount()).isZero();
    }

    @Test
    void archiveAndInboxNotesAllowAttachmentPreview() throws Exception {
        long archivedNote = createNote("Archived attachment");
        String archivedFile = uploadAndFinalize(archivedNote, fixtureWebp());
        mockMvc.perform(
                        post("/api/v1/notes/{id}/archive", archivedNote)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 1))
                .andExpect(status().isOk());

        long inboxNote = createNote("Inbox attachment");
        String inboxFile = uploadAndFinalize(inboxNote, fixtureWebp());
        jdbc.update("UPDATE note SET inbox = TRUE WHERE id = ?", inboxNote);
        storage.resetReadTracking();

        preview(archivedNote, archivedFile, ownerCookie).andExpect(status().isOk());
        preview(inboxNote, inboxFile, ownerCookie).andExpect(status().isOk());
        assertThat(storage.getCount()).isEqualTo(2);
    }

    @Test
    void storageUnavailableReturnsSanitized503BeforeSuccessHeaders() throws Exception {
        long noteId = createNote("Unavailable provider");
        String fileId = uploadAndFinalize(noteId, fixtureWebp());
        storage.resetReadTracking();
        storage.nextGetObject(
                () -> {
                    throw new ObjectStorageException("provider credential details");
                });

        MvcResult result =
                preview(noteId, fileId, ownerCookie)
                        .andExpect(status().isServiceUnavailable())
                        .andReturn();

        assertNoSuccessHeaders(result);
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain("provider credential details");
        assertThat(storage.getCount()).isEqualTo(1);
    }

    @Test
    void previewAndDownloadDoNotChangeNoteVersionOrUpdatedAtAndDownloadRemainsOriginal()
            throws Exception {
        FileFixture markdown = markdownFixture("notes.md", "# Original\nOriginal Markdown bytes");
        long noteId = createNote("No metadata mutation");
        String fileId = uploadAndFinalize(noteId, markdown);
        NoteState before = noteState(noteId);
        storage.resetReadTracking();

        MvcResult previewResult =
                preview(noteId, fileId, ownerCookie).andExpect(status().isOk()).andReturn();
        MvcResult downloadResult =
                mockMvc.perform(
                                get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                        .cookie(ownerCookie))
                        .andExpect(status().isOk())
                        .andReturn();

        assertThat(previewResult.getResponse().getContentAsByteArray())
                .containsExactly(markdown.bytes());
        assertThat(
                        MediaType.parseMediaType(previewResult.getResponse().getContentType())
                                .isCompatibleWith(MediaType.TEXT_PLAIN))
                .isTrue();
        assertThat(previewResult.getResponse().getHeader("Content-Disposition"))
                .contains("attachment");
        assertThat(downloadResult.getResponse().getContentAsByteArray())
                .containsExactly(markdown.bytes());
        assertThat(
                        MediaType.parseMediaType(downloadResult.getResponse().getContentType())
                                .isCompatibleWith(MediaType.parseMediaType("text/markdown")))
                .isTrue();
        assertThat(downloadResult.getResponse().getHeader("Content-Disposition"))
                .contains("attachment");
        assertThat(noteState(noteId)).isEqualTo(before);
    }

    @Test
    void verifiedOriginalRemainsReadableWhenCurrentUploadLimitIsLowered() throws Exception {
        long noteId = createNote("Historical verified original");
        String fileId = uploadAndFinalize(noteId, fixtureWebp());
        long oldLimit = fileProperties.getMaxFileSizeBytes();
        fileProperties.setMaxFileSize(org.springframework.util.unit.DataSize.ofBytes(1));
        storage.resetReadTracking();
        try {
            preview(noteId, fileId, ownerCookie).andExpect(status().isOk());
            mockMvc.perform(
                            get("/api/v1/notes/{id}/files/{fileId}/download", noteId, fileId)
                                    .cookie(ownerCookie))
                    .andExpect(status().isOk());
        } finally {
            fileProperties.setMaxFileSize(org.springframework.util.unit.DataSize.ofBytes(oldLimit));
        }
    }

    @Test
    void existingValidatorsRejectSpoofedMimeAndUnattachedSpoofCannotBePreviewed() throws Exception {
        long noteId = createNote("Spoofed image");
        FileFixture spoofed =
                new FileFixture("spoofed.png", "image/png", VALID_WEBP, "image/png", "inline");
        String fileId = prepare(noteId, spoofed);
        MvcResult transfer =
                mockMvc.perform(
                                put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                        .cookie(ownerCookie)
                                        .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                        .content(spoofed.bytes()))
                        .andReturn();
        storage.resetReadTracking();

        assertThat(transfer.getResponse().getStatus()).isBetween(400, 499);
        assertNotFound(preview(noteId, fileId, ownerCookie).andReturn());
        assertThat(storage.getCount()).isZero();
    }

    @Test
    void detachOrTrashCommittedDuringProviderOpenDeniesPreviewAndClosesStream() throws Exception {
        long detachedNote = createNote("Preview detach race");
        String detachedFile = uploadAndFinalize(detachedNote, fixtureWebp());
        assertPreviewProviderOpenRaceIsDenied(
                detachedNote,
                detachedFile,
                delete("/api/v1/notes/{id}/files/{fileId}", detachedNote, detachedFile)
                        .cookie(ownerCookie)
                        .header("X-Expected-Version", 1));

        long trashedNote = createNote("Preview trash race");
        String trashedFile = uploadAndFinalize(trashedNote, fixtureWebp());
        assertPreviewProviderOpenRaceIsDenied(
                trashedNote,
                trashedFile,
                delete("/api/v1/notes/{id}", trashedNote)
                        .cookie(ownerCookie)
                        .header("X-Expected-Version", 1));
    }

    @Test
    void archiveCommittedDuringProviderOpenStillAllowsPreview() throws Exception {
        long noteId = createNote("Preview archive race");
        String fileId = uploadAndFinalize(noteId, fixtureWebp());
        storage.resetReadTracking();
        CountDownLatch providerOpenStarted = new CountDownLatch(1);
        CountDownLatch allowProviderOpenToFinish = new CountDownLatch(1);
        storage.nextGetObject(
                () -> {
                    await(providerOpenStarted, allowProviderOpenToFinish);
                    return new StoredObject(
                            new ByteArrayInputStream(VALID_WEBP), VALID_WEBP.length, "image/webp");
                });

        try (var executor = Executors.newSingleThreadExecutor()) {
            var request = executor.submit(() -> preview(noteId, fileId, ownerCookie).andReturn());
            assertThat(providerOpenStarted.await(5, TimeUnit.SECONDS)).isTrue();
            mockMvc.perform(
                            post("/api/v1/notes/{id}/archive", noteId)
                                    .cookie(ownerCookie)
                                    .header("X-Expected-Version", 1))
                    .andExpect(status().isOk());
            allowProviderOpenToFinish.countDown();
            MvcResult result = request.get(10, TimeUnit.SECONDS);
            assertThat(result.getResponse().getStatus()).isEqualTo(200);
            assertThat(result.getResponse().getContentAsByteArray()).containsExactly(VALID_WEBP);
        } finally {
            allowProviderOpenToFinish.countDown();
        }
    }

    @Test
    void previewPastFinalAdmissionMayFinishButLaterReadsAreDenied() throws Exception {
        long noteId = createNote("Admitted preview stream");
        String fileId = uploadAndFinalize(noteId, fixtureWebp());
        storage.resetReadTracking();
        CountDownLatch firstReadStarted = new CountDownLatch(1);
        CountDownLatch allowStreamingToFinish = new CountDownLatch(1);
        AtomicInteger closeCount = new AtomicInteger();
        InputStream delayed =
                delayedStream(VALID_WEBP, firstReadStarted, allowStreamingToFinish, closeCount);
        storage.nextGetObject(() -> new StoredObject(delayed, VALID_WEBP.length, "image/webp"));

        try (var executor = Executors.newSingleThreadExecutor()) {
            var request = executor.submit(() -> preview(noteId, fileId, ownerCookie).andReturn());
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
            MvcResult result = request.get(10, TimeUnit.SECONDS);
            assertThat(result.getResponse().getStatus()).isEqualTo(200);
            assertThat(result.getResponse().getContentAsByteArray()).containsExactly(VALID_WEBP);
            assertThat(closeCount).hasValue(1);
        } finally {
            allowStreamingToFinish.countDown();
        }

        assertNotFound(preview(noteId, fileId, ownerCookie).andReturn());
    }

    @Test
    void copyFailureClosesProviderStreamWithoutExposingProviderDetails() throws Exception {
        long noteId = createNote("Copy failure");
        String fileId = uploadAndFinalize(noteId, fixtureWebp());
        AtomicInteger closeCount = new AtomicInteger();
        InputStream failed =
                new InputStream() {
                    @Override
                    public int read() throws IOException {
                        throw new IOException("provider stream secret");
                    }

                    @Override
                    public int read(byte[] bytes, int offset, int length) throws IOException {
                        throw new IOException("provider stream secret");
                    }

                    @Override
                    public void close() {
                        closeCount.incrementAndGet();
                    }
                };
        storage.nextGetObject(() -> new StoredObject(failed, VALID_WEBP.length, "image/webp"));

        MvcResult result = preview(noteId, fileId, ownerCookie).andReturn();

        assertThat(result.getResponse().getStatus()).isEqualTo(503);
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain("provider stream secret");
        assertThat(result.getResponse().getContentAsString())
                .contains(
                        "Attachment Request Failed",
                        "Attachment storage is temporarily unavailable.");
        assertThat(result.getResponse().getHeader("Content-Disposition")).isNull();
        assertThat(closeCount).hasValue(1);
    }

    @Test
    void truncatedAndOverlongProviderStreamsTerminateTheRealHttpResponse() throws Exception {
        FileFixture verified =
                new FileFixture(
                        "wire-integrity.png", "image/png", largePngBytes(), "image/png", "inline");
        byte[] verifiedBytes = verified.bytes();
        long noteId = createNote("Wire integrity");
        String fileId = uploadAndFinalize(noteId, verified);

        AtomicInteger truncatedCloseCount = new AtomicInteger();
        InputStream truncated =
                trackedStream(
                        new ByteArrayInputStream(
                                java.util.Arrays.copyOf(verifiedBytes, verifiedBytes.length - 1)),
                        truncatedCloseCount);
        storage.nextGetObject(() -> new StoredObject(truncated, verifiedBytes.length, "image/png"));
        assertIncompleteWirePreview(noteId, fileId);
        assertThat(truncatedCloseCount).hasValue(1);

        AtomicInteger overlongCloseCount = new AtomicInteger();
        byte[] overlongBytes = java.util.Arrays.copyOf(verifiedBytes, verifiedBytes.length + 1);
        overlongBytes[overlongBytes.length - 1] = 1;
        InputStream overlong =
                trackedStream(new ByteArrayInputStream(overlongBytes), overlongCloseCount);
        storage.nextGetObject(() -> new StoredObject(overlong, verifiedBytes.length, "image/png"));
        assertIncompleteWirePreview(noteId, fileId);
        assertThat(overlongCloseCount).hasValue(1);
    }

    @Test
    void clientDisconnectClosesTheProviderStreamOverRealHttp() throws Exception {
        FileFixture largePng =
                new FileFixture(
                        "disconnect.png", "image/png", largePngBytes(), "image/png", "inline");
        long noteId = createNote("Client disconnect");
        String fileId = uploadAndFinalize(noteId, largePng);
        CountDownLatch providerPaused = new CountDownLatch(1);
        CountDownLatch continueProviderRead = new CountDownLatch(1);
        CountDownLatch providerClosed = new CountDownLatch(1);
        AtomicInteger closeCount = new AtomicInteger();
        InputStream source =
                pausingStream(
                        largePng.bytes(),
                        16 * 1024,
                        providerPaused,
                        continueProviderRead,
                        providerClosed,
                        closeCount);
        storage.nextGetObject(() -> new StoredObject(source, largePng.bytes().length, "image/png"));

        try {
            HttpResponse<InputStream> response =
                    HTTP.send(
                            httpPreviewRequest(noteId, fileId),
                            HttpResponse.BodyHandlers.ofInputStream());
            assertThat(response.statusCode()).isEqualTo(200);
            try (InputStream body = response.body()) {
                assertThat(body.readNBytes(64)).isNotEmpty();
                assertThat(providerPaused.await(5, TimeUnit.SECONDS)).isTrue();
            } finally {
                continueProviderRead.countDown();
            }
            assertThat(providerClosed.await(10, TimeUnit.SECONDS)).isTrue();
            assertThat(closeCount).hasValue(1);
        } finally {
            continueProviderRead.countDown();
        }
    }

    private void assertPreviewProviderOpenRaceIsDenied(
            long noteId, String fileId, MockHttpServletRequestBuilder mutation) throws Exception {
        storage.resetReadTracking();
        CountDownLatch providerOpenStarted = new CountDownLatch(1);
        CountDownLatch allowProviderOpenToFinish = new CountDownLatch(1);
        AtomicInteger closeCount = new AtomicInteger();
        storage.nextGetObject(
                () -> {
                    await(providerOpenStarted, allowProviderOpenToFinish);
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
            var request = executor.submit(() -> preview(noteId, fileId, ownerCookie).andReturn());
            try {
                assertThat(providerOpenStarted.await(5, TimeUnit.SECONDS)).isTrue();
                mockMvc.perform(mutation).andExpect(status().isOk());
            } finally {
                allowProviderOpenToFinish.countDown();
            }
            MvcResult result = request.get(10, TimeUnit.SECONDS);
            assertThat(result.getResponse().getStatus()).isEqualTo(404);
            assertThat(result.getResponse().getContentAsByteArray()).isNotEqualTo(VALID_WEBP);
            assertNoSuccessHeaders(result);
            assertThat(closeCount).hasValue(1);
        } finally {
            allowProviderOpenToFinish.countDown();
        }

        assertNotFound(preview(noteId, fileId, ownerCookie).andReturn());
    }

    private void assertIncompleteWirePreview(long noteId, String fileId) throws Exception {
        assertThatThrownBy(
                        () ->
                                HTTP.send(
                                        httpPreviewRequest(noteId, fileId),
                                        HttpResponse.BodyHandlers.ofByteArray()))
                .isInstanceOf(IOException.class);
    }

    private HttpRequest httpPreviewRequest(long noteId, String fileId) {
        return HttpRequest.newBuilder(
                        URI.create(
                                "http://localhost:"
                                        + serverPort
                                        + "/api/v1/notes/"
                                        + noteId
                                        + "/files/"
                                        + fileId
                                        + "/preview"))
                .header("Cookie", "SESSION=" + ownerCookie.getValue())
                .timeout(Duration.ofSeconds(20))
                .GET()
                .build();
    }

    private ResultActions preview(long noteId, String fileId, Cookie cookie) throws Exception {
        MockHttpServletRequestBuilder request =
                get("/api/v1/notes/{id}/files/{fileId}/preview", noteId, fileId);
        if (cookie != null) request.cookie(cookie);
        return mockMvc.perform(request);
    }

    private void assertNotFound(MvcResult result) {
        assertThat(result.getResponse().getStatus()).isEqualTo(404);
        assertNoSuccessHeaders(result);
        assertThat(new String(result.getResponse().getContentAsByteArray(), StandardCharsets.UTF_8))
                .doesNotContain("provider", "credential", "bucket", "storage key");
    }

    private void assertNoSuccessHeaders(MvcResult result) {
        assertThat(result.getResponse().getHeader("Content-Disposition")).isNull();
    }

    private void assertPreviewProblem(MvcResult result, String code) {
        String body =
                new String(result.getResponse().getContentAsByteArray(), StandardCharsets.UTF_8);
        SoftAssertions.assertSoftly(
                softly -> {
                    softly.assertThat(result.getResponse().getContentType())
                            .contains("application/problem+json");
                    softly.assertThat(JsonPath.<Integer>read(body, "$.status")).isEqualTo(422);
                    softly.assertThat(JsonPath.<String>read(body, "$.title"))
                            .isEqualTo("Attachment Preview Unavailable");
                    softly.assertThat(JsonPath.<String>read(body, "$.code")).isEqualTo(code);
                    softly.assertThat(JsonPath.<String>read(body, "$.detail"))
                            .isEqualTo("Attachment preview unavailable.");
                    softly.assertThat(JsonPath.<String>read(body, "$.instance"))
                            .isEqualTo("/api/v1/notes");
                    softly.assertThat(result.getResponse().getHeader("Content-Disposition"))
                            .isNull();
                });
    }

    private NoteState noteState(long noteId) throws Exception {
        MvcResult result =
                mockMvc.perform(get("/api/v1/notes/{id}", noteId).cookie(ownerCookie))
                        .andExpect(status().isOk())
                        .andReturn();
        String json = result.getResponse().getContentAsString();
        return new NoteState(
                JsonPath.<Integer>read(json, "$.version"),
                JsonPath.<String>read(json, "$.updatedAt"));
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

    private String uploadAndFinalize(long noteId, FileFixture file) throws Exception {
        String fileId = prepare(noteId, file);
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(file.bytes()))
                .andExpect(status().isOk());
        mockMvc.perform(
                        post("/api/v1/notes/{id}/files/{fileId}/finalize", noteId, fileId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 0))
                .andExpect(status().isOk());
        return fileId;
    }

    private String prepare(long noteId, FileFixture file) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/files/prepare", noteId)
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(descriptor(file)))
                        .andExpect(status().isOk())
                        .andReturn();
        return JsonPath.read(result.getResponse().getContentAsString(), "$.fileId");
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

    private static String descriptor(FileFixture file) throws Exception {
        return "{\"originalFilename\":\""
                + jsonEscape(file.filename())
                + "\",\"declaredContentType\":\""
                + file.declaredContentType()
                + "\",\"expectedSize\":"
                + file.bytes().length
                + ",\"expectedSha256\":\""
                + HexFormat.of()
                        .formatHex(MessageDigest.getInstance("SHA-256").digest(file.bytes()))
                + "\"}";
    }

    private static String jsonEscape(String value) {
        return value.replace("\\", "\\\\").replace("\"", "\\\"");
    }

    private static FileFixture fixtureWebp() {
        return new FileFixture("photo.webp", "image/webp", VALID_WEBP, "image/webp", "inline");
    }

    private static FileFixture markdownFixture(String filename, String markdown) {
        return new FileFixture(
                filename,
                "text/markdown",
                markdown.getBytes(StandardCharsets.UTF_8),
                "text/plain",
                "attachment");
    }

    private static FileFixture mermaidFixture(String filename, byte[] source) {
        return new FileFixture(filename, "text/vnd.mermaid", source, "text/plain", "attachment");
    }

    private static Stream<Arguments> previewableFixtures() throws Exception {
        return Stream.of(
                Arguments.of(
                        new FileFixture(
                                "photo.jpg",
                                "image/jpeg",
                                imageBytes("jpg", 2, 2),
                                "image/jpeg",
                                "inline")),
                Arguments.of(
                        new FileFixture(
                                "photo.png",
                                "image/png",
                                imageBytes("png", 2, 2),
                                "image/png",
                                "inline")),
                Arguments.of(fixtureWebp()),
                Arguments.of(
                        new FileFixture(
                                "animated.gif",
                                "image/gif",
                                fixture("/file/fixtures/animated.gif"),
                                "image/gif",
                                "inline")),
                Arguments.of(
                        new FileFixture(
                                "document.pdf",
                                "application/pdf",
                                pdfBytes(),
                                "application/pdf",
                                "inline")),
                Arguments.of(markdownFixture("notes.md", "# Preview\nMarkdown source bytes")),
                Arguments.of(
                        new FileFixture(
                                "diagram.mmd",
                                "text/vnd.mermaid",
                                "flowchart LR\nA-->B\n".getBytes(StandardCharsets.UTF_8),
                                "text/plain",
                                "attachment")));
    }

    private static Stream<Arguments> downloadOnlyFixtures() throws Exception {
        return Stream.of(
                Arguments.of(
                        new FileFixture(
                                "document.docx",
                                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                                officePackage(
                                        "word/document.xml",
                                        "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"),
                                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                                "attachment")),
                Arguments.of(
                        new FileFixture(
                                "sheet.xlsx",
                                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                officePackage(
                                        "xl/workbook.xml",
                                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"),
                                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                "attachment")),
                Arguments.of(
                        new FileFixture(
                                "slides.pptx",
                                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                                officePackage(
                                        "ppt/presentation.xml",
                                        "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"),
                                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                                "attachment")),
                Arguments.of(
                        new FileFixture(
                                "readme.txt",
                                "text/plain",
                                "plain text file".getBytes(StandardCharsets.UTF_8),
                                "text/plain",
                                "attachment")),
                Arguments.of(
                        new FileFixture(
                                "table.csv",
                                "text/csv",
                                "name,value\nfirst,1\n".getBytes(StandardCharsets.UTF_8),
                                "text/csv",
                                "attachment")));
    }

    private static Stream<Arguments> oversizedPreviewFixtures() {
        return Stream.of(
                Arguments.of(markdownFixture("oversized.md", "x".repeat(1_048_577))),
                Arguments.of(
                        mermaidFixture(
                                "oversized.mmd",
                                "x".repeat(200_001).getBytes(StandardCharsets.UTF_8))));
    }

    private static byte[] officePackage(String mainPart, String contentType) throws IOException {
        Map<String, byte[]> entries = new LinkedHashMap<>();
        entries.put(
                "[Content_Types].xml",
                ("<?xml version=\"1.0\"?><Types"
                     + " xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default"
                     + " Extension=\"rels\""
                     + " ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Override"
                     + " PartName=\"/"
                                + mainPart
                                + "\" ContentType=\""
                                + contentType
                                + "\"/></Types>")
                        .getBytes(StandardCharsets.UTF_8));
        entries.put(
                "_rels/.rels",
                ("<?xml version=\"1.0\"?><Relationships"
                     + " xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship"
                     + " Id=\"rId1\""
                     + " Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\""
                     + " Target=\""
                                + mainPart
                                + "\"/></Relationships>")
                        .getBytes(StandardCharsets.UTF_8));
        String root =
                switch (mainPart) {
                    case "word/document.xml" ->
                            "<?xml version=\"1.0\"?><w:document"
                                + " xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"/>";
                    case "xl/workbook.xml" ->
                            "<?xml version=\"1.0\"?><workbook"
                                + " xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"/>";
                    case "ppt/presentation.xml" ->
                            "<?xml version=\"1.0\"?><p:presentation"
                                + " xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\"/>";
                    default -> throw new IllegalArgumentException("Unknown Office main part");
                };
        entries.put(mainPart, root.getBytes(StandardCharsets.UTF_8));
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        try (var zip = new java.util.zip.ZipOutputStream(output)) {
            for (Map.Entry<String, byte[]> entry : entries.entrySet()) {
                zip.putNextEntry(new java.util.zip.ZipEntry(entry.getKey()));
                zip.write(entry.getValue());
                zip.closeEntry();
            }
        }
        return output.toByteArray();
    }

    private static byte[] pdfBytes() throws IOException {
        try (PDDocument document = new PDDocument();
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            document.addPage(new PDPage());
            document.save(output);
            return output.toByteArray();
        }
    }

    private static byte[] imageBytes(String format, int width, int height) throws IOException {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        image.setRGB(0, 0, 0x884422);
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        if (!ImageIO.write(image, format, output)) {
            throw new IllegalStateException("Image writer unavailable for " + format);
        }
        return output.toByteArray();
    }

    private static byte[] largePngBytes() throws IOException {
        int side = 1_024;
        BufferedImage image = new BufferedImage(side, side, BufferedImage.TYPE_INT_RGB);
        Random random = new Random(80);
        for (int y = 0; y < side; y++) {
            for (int x = 0; x < side; x++) {
                image.setRGB(x, y, random.nextInt(1 << 24));
            }
        }
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        if (!ImageIO.write(image, "png", output)) {
            throw new IllegalStateException("PNG writer unavailable");
        }
        return output.toByteArray();
    }

    private static byte[] fixture(String name) {
        try (InputStream stream =
                NoteAttachmentPreviewIntegrationTest.class.getResourceAsStream(name)) {
            if (stream == null) throw new IllegalStateException("missing fixture " + name);
            return stream.readAllBytes();
        } catch (IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        }
    }

    private static void await(CountDownLatch started, CountDownLatch release) {
        started.countDown();
        try {
            if (!release.await(10, TimeUnit.SECONDS)) {
                throw new IllegalStateException("Timed out waiting to release provider open");
            }
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(
                    "Interrupted while waiting for provider open", exception);
        }
    }

    private static InputStream delayedStream(
            byte[] bytes,
            CountDownLatch firstReadStarted,
            CountDownLatch allowStreamingToFinish,
            AtomicInteger closeCount) {
        return new InputStream() {
            private final ByteArrayInputStream source = new ByteArrayInputStream(bytes);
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
    }

    private static InputStream trackedStream(InputStream source, AtomicInteger closeCount) {
        return new FilterInputStream(source) {
            @Override
            public void close() throws IOException {
                closeCount.incrementAndGet();
                super.close();
            }
        };
    }

    private static InputStream pausingStream(
            byte[] bytes,
            int pauseAfterBytes,
            CountDownLatch paused,
            CountDownLatch release,
            CountDownLatch closed,
            AtomicInteger closeCount) {
        return new InputStream() {
            private final ByteArrayInputStream source = new ByteArrayInputStream(bytes);
            private int bytesRead;
            private boolean pausedOnce;

            private void pauseIfNeeded() throws IOException {
                if (pausedOnce || bytesRead < pauseAfterBytes) return;
                pausedOnce = true;
                paused.countDown();
                try {
                    if (!release.await(10, TimeUnit.SECONDS)) {
                        throw new IOException("Timed out waiting after client disconnect");
                    }
                } catch (InterruptedException exception) {
                    Thread.currentThread().interrupt();
                    throw new IOException(
                            "Interrupted while waiting after client disconnect", exception);
                }
            }

            @Override
            public int read() throws IOException {
                byte[] one = new byte[1];
                int count = read(one, 0, 1);
                return count < 0 ? -1 : one[0] & 0xff;
            }

            @Override
            public int read(byte[] target, int offset, int length) throws IOException {
                pauseIfNeeded();
                int count = source.read(target, offset, Math.min(length, 8_192));
                if (count > 0) bytesRead += count;
                return count;
            }

            @Override
            public void close() throws IOException {
                closeCount.incrementAndGet();
                closed.countDown();
                source.close();
            }
        };
    }

    private record FileFixture(
            String filename,
            String declaredContentType,
            byte[] bytes,
            String previewMediaType,
            String disposition) {}

    private record NoteState(Integer version, String updatedAt) {}
}
