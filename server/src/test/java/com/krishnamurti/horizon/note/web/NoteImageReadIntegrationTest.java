package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.RecordingObjectStorage;
import com.krishnamurti.horizon.file.application.port.ObjectNotFoundException;
import com.krishnamurti.horizon.file.application.port.StoredObject;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
import java.awt.image.BufferedImage;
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
import javax.imageio.ImageIO;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;

@SpringBootTest
@AutoConfigureMockMvc
@Import({TestcontainersConfiguration.class, FileApplicationTestConfiguration.class})
class NoteImageReadIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");
    private static final String EMPTY_DOCUMENT = "{\"content\":{\"type\":\"doc\",\"content\":[]}}";

    @Autowired private MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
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
    void streamsOriginalBytesWithPrivateInlineHeadersAndArchivedNotesRemainReadable()
            throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "caf\u00e9 \"chart\".webp");
        storage.resetReadTracking();

        MvcResult result =
                mockMvc.perform(imageContent(noteId, fileId, ownerCookie))
                        .andExpect(status().isOk())
                        .andReturn();

        assertThat(result.getResponse().getContentAsByteArray()).containsExactly(VALID_WEBP);
        assertThat(result.getResponse().getContentType()).isEqualTo("image/webp");
        assertThat(result.getResponse().getHeader("Content-Length"))
                .isEqualTo(Integer.toString(VALID_WEBP.length));
        assertThat(result.getResponse().getHeader("Content-Disposition"))
                .contains("inline", "filename*=UTF-8''", "%22chart%22.webp");
        assertThat(result.getResponse().getHeader("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(result.getResponse().getHeader("Cache-Control")).contains("private", "no-store");
        assertThat(storage.getCount()).isEqualTo(1);
        assertThat(storage.closedReadStreamCount()).isEqualTo(1);

        mockMvc.perform(
                        post("/api/v1/notes/{id}/archive", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 1))
                .andExpect(status().isOk());
        mockMvc.perform(imageContent(noteId, fileId, ownerCookie)).andExpect(status().isOk());
        assertThat(storage.getCount()).isEqualTo(2);
    }

    @Test
    void servesAnEphemeralGeneratedPngThumbnailWithoutChangingTheNoteOrStorage() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "thumbnail.webp");
        int putCount = storage.putCount();
        storage.resetReadTracking();

        MvcResult result =
                mockMvc.perform(imageThumbnail(noteId, fileId, ownerCookie))
                        .andExpect(status().isOk())
                        .andReturn();

        byte[] thumbnail = result.getResponse().getContentAsByteArray();
        assertThat(result.getResponse().getContentType()).isEqualTo("image/png");
        assertThat(result.getResponse().getHeader("Content-Length"))
                .isEqualTo(Integer.toString(thumbnail.length));
        assertThat(result.getResponse().getHeader("Content-Disposition"))
                .contains("inline", "note-image-thumbnail.png");
        assertThat(result.getResponse().getHeader("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(result.getResponse().getHeader("Cache-Control")).contains("private", "no-store");
        assertThat(thumbnail).startsWith((byte) 0x89, (byte) 'P', (byte) 'N', (byte) 'G');
        BufferedImage decoded = ImageIO.read(new ByteArrayInputStream(thumbnail));
        assertThat(decoded).isNotNull();
        assertThat(decoded.getWidth()).isLessThanOrEqualTo(480);
        assertThat(decoded.getHeight()).isLessThanOrEqualTo(360);
        assertThat(thumbnail).isNotEqualTo(VALID_WEBP);
        assertThat(storage.getCount()).isEqualTo(1);
        assertThat(storage.putCount()).isEqualTo(putCount);

        MvcResult note =
                mockMvc.perform(get("/api/v1/notes/{id}", noteId).cookie(ownerCookie))
                        .andExpect(status().isOk())
                        .andReturn();
        assertThat(JsonPath.<Integer>read(note.getResponse().getContentAsString(), "$.version"))
                .isEqualTo(1);
    }

    @Test
    void deniesPendingForeignWrongRoleDetachedAndTrashedImagesBeforeReturningBytes()
            throws Exception {
        long noteId = createNote();
        String pending = prepareImage(noteId, "pending.webp");
        storage.resetReadTracking();
        mockMvc.perform(imageContent(noteId, pending, ownerCookie))
                .andExpect(status().isNotFound());
        mockMvc.perform(imageThumbnail(noteId, pending, ownerCookie))
                .andExpect(status().isNotFound());
        assertThat(storage.getCount()).isZero();

        String imageId = prepareTransferAndFinalize(noteId, "live.webp");
        String attachmentId = prepareTransferAndFinalizeAttachment(noteId, "ordinary.webp");
        mockMvc.perform(imageContent(noteId, attachmentId, ownerCookie))
                .andExpect(status().isNotFound());
        mockMvc.perform(imageThumbnail(noteId, attachmentId, ownerCookie))
                .andExpect(status().isNotFound());

        String foreignEmail = UUID.randomUUID() + "@example.com";
        userCommandService.register(foreignEmail, PASSWORD);
        Cookie foreignCookie = login(foreignEmail);
        mockMvc.perform(imageContent(noteId, imageId, foreignCookie))
                .andExpect(status().isNotFound());
        mockMvc.perform(imageThumbnail(noteId, imageId, foreignCookie))
                .andExpect(status().isNotFound());

        mockMvc.perform(removeImages(noteId, 2)).andExpect(status().isOk());
        mockMvc.perform(imageContent(noteId, imageId, ownerCookie))
                .andExpect(status().isNotFound());

        long trashedNoteId = createNote();
        String trashedImageId = prepareTransferAndFinalize(trashedNoteId, "trashed.webp");
        mockMvc.perform(
                        MockMvcRequestBuilders.delete("/api/v1/notes/{id}", trashedNoteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 1))
                .andExpect(status().isOk());
        storage.resetReadTracking();
        mockMvc.perform(imageContent(trashedNoteId, trashedImageId, ownerCookie))
                .andExpect(status().isNotFound());
        mockMvc.perform(imageThumbnail(trashedNoteId, trashedImageId, ownerCookie))
                .andExpect(status().isNotFound());
        assertThat(storage.getCount()).isZero();
    }

    @Test
    void rechecksDocumentAndAssociationAfterOpeningStorageAndClosesDeniedStream() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "detach-race.webp");
        CountDownLatch storageReadStarted = new CountDownLatch(1);
        CountDownLatch allowStorageReadToFinish = new CountDownLatch(1);
        storage.nextGetObject(
                () -> {
                    storageReadStarted.countDown();
                    try {
                        if (!allowStorageReadToFinish.await(5, TimeUnit.SECONDS)) {
                            throw new IllegalStateException("Timed out waiting to finish the read");
                        }
                    } catch (InterruptedException exception) {
                        Thread.currentThread().interrupt();
                        throw new IllegalStateException(
                                "Interrupted while waiting to finish the read", exception);
                    }
                    return new StoredObject(
                            new ByteArrayInputStream(VALID_WEBP), VALID_WEBP.length, "image/webp");
                });

        try (var executor = Executors.newSingleThreadExecutor()) {
            var read =
                    executor.submit(
                            () ->
                                    mockMvc.perform(imageContent(noteId, fileId, ownerCookie))
                                            .andReturn());
            try {
                assertThat(storageReadStarted.await(5, TimeUnit.SECONDS)).isTrue();
                mockMvc.perform(removeImages(noteId, 1)).andExpect(status().isOk());
            } finally {
                allowStorageReadToFinish.countDown();
            }

            MvcResult denied = read.get(5, TimeUnit.SECONDS);
            assertThat(denied.getResponse().getStatus()).isEqualTo(404);
            assertThat(denied.getResponse().getHeader("Content-Disposition")).isNull();
            assertThat(denied.getResponse().getContentAsByteArray()).isNotEqualTo(VALID_WEBP);
        } finally {
            allowStorageReadToFinish.countDown();
        }
        assertThat(storage.closedReadStreamCount()).isEqualTo(1);
    }

    @Test
    void rechecksImageAdmissionAfterThumbnailGenerationAndDoesNotReturnDetachedBytes()
            throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "thumbnail-detach-race.webp");
        CountDownLatch storageReadStarted = new CountDownLatch(1);
        CountDownLatch allowStorageReadToFinish = new CountDownLatch(1);
        storage.nextGetObject(
                () -> {
                    storageReadStarted.countDown();
                    try {
                        if (!allowStorageReadToFinish.await(5, TimeUnit.SECONDS)) {
                            throw new IllegalStateException("Timed out waiting to finish the read");
                        }
                    } catch (InterruptedException exception) {
                        Thread.currentThread().interrupt();
                        throw new IllegalStateException(
                                "Interrupted while waiting to finish the read", exception);
                    }
                    return new StoredObject(
                            new ByteArrayInputStream(VALID_WEBP), VALID_WEBP.length, "image/webp");
                });

        try (var executor = Executors.newSingleThreadExecutor()) {
            var read =
                    executor.submit(
                            () ->
                                    mockMvc.perform(imageThumbnail(noteId, fileId, ownerCookie))
                                            .andReturn());
            try {
                assertThat(storageReadStarted.await(5, TimeUnit.SECONDS)).isTrue();
                mockMvc.perform(removeImages(noteId, 1)).andExpect(status().isOk());
            } finally {
                allowStorageReadToFinish.countDown();
            }

            MvcResult denied = read.get(5, TimeUnit.SECONDS);
            assertThat(denied.getResponse().getStatus()).isEqualTo(404);
            assertThat(denied.getResponse().getHeader("Content-Disposition")).isNull();
            assertThat(denied.getResponse().getContentAsByteArray()).isNotEqualTo(VALID_WEBP);
            assertThat(denied.getResponse().getContentAsString())
                    .doesNotContain(fileId, "thumbnail-detach-race.webp");
        } finally {
            allowStorageReadToFinish.countDown();
        }
        assertThat(storage.closedReadStreamCount()).isEqualTo(1);
    }

    @Test
    void admittedStreamFinishesAcrossLaterDetachWhileNewReadsAreDenied() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "admitted-stream.webp");
        CountDownLatch streamingStarted = new CountDownLatch(1);
        CountDownLatch allowStreamingToFinish = new CountDownLatch(1);
        InputStream delayed =
                new InputStream() {
                    private boolean sent;

                    @Override
                    public int read() throws IOException {
                        byte[] single = new byte[1];
                        int read = read(single, 0, 1);
                        return read == -1 ? -1 : Byte.toUnsignedInt(single[0]);
                    }

                    @Override
                    public int read(byte[] bytes, int offset, int length) {
                        streamingStarted.countDown();
                        try {
                            if (!allowStreamingToFinish.await(5, TimeUnit.SECONDS)) {
                                throw new IllegalStateException(
                                        "Timed out waiting to finish streaming");
                            }
                        } catch (InterruptedException exception) {
                            Thread.currentThread().interrupt();
                            throw new IllegalStateException(
                                    "Interrupted while waiting to finish streaming", exception);
                        }
                        if (sent) return -1;
                        sent = true;
                        int copied = Math.min(length, VALID_WEBP.length);
                        System.arraycopy(VALID_WEBP, 0, bytes, offset, copied);
                        return copied;
                    }
                };
        storage.nextGetObject(() -> new StoredObject(delayed, VALID_WEBP.length, "image/webp"));

        try (var executor = Executors.newSingleThreadExecutor()) {
            var read =
                    executor.submit(
                            () ->
                                    mockMvc.perform(imageContent(noteId, fileId, ownerCookie))
                                            .andReturn());
            try {
                assertThat(streamingStarted.await(5, TimeUnit.SECONDS)).isTrue();
                mockMvc.perform(removeImages(noteId, 1)).andExpect(status().isOk());
            } finally {
                allowStreamingToFinish.countDown();
            }

            MvcResult admitted = read.get(5, TimeUnit.SECONDS);
            assertThat(admitted.getResponse().getStatus()).isEqualTo(200);
            assertThat(admitted.getResponse().getContentAsByteArray()).containsExactly(VALID_WEBP);
        } finally {
            allowStreamingToFinish.countDown();
        }

        storage.resetReadTracking();
        mockMvc.perform(imageContent(noteId, fileId, ownerCookie)).andExpect(status().isNotFound());
        assertThat(storage.getCount()).isZero();
    }

    @Test
    void closesProviderStreamWhenCopyFails() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "read-error.webp");
        AtomicInteger closeCount = new AtomicInteger();
        InputStream failing =
                new InputStream() {
                    @Override
                    public int read() throws IOException {
                        throw new IOException("simulated image read failure");
                    }

                    @Override
                    public int read(byte[] bytes, int offset, int length) throws IOException {
                        throw new IOException("simulated image read failure");
                    }

                    @Override
                    public void close() {
                        closeCount.incrementAndGet();
                    }
                };
        storage.nextGetObject(() -> new StoredObject(failing, VALID_WEBP.length, "image/webp"));

        MvcResult result = mockMvc.perform(imageContent(noteId, fileId, ownerCookie)).andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(500);
        assertThat(closeCount).hasValue(1);
    }

    @Test
    void missingStoredObjectReturnsSanitizedNotFoundWithoutInlineHeaders() throws Exception {
        long noteId = createNote();
        String fileId = prepareTransferAndFinalize(noteId, "missing.webp");
        storage.nextGetObject(
                () -> {
                    throw new ObjectNotFoundException("private provider object key", null);
                });

        MvcResult result =
                mockMvc.perform(imageContent(noteId, fileId, ownerCookie))
                        .andExpect(status().isNotFound())
                        .andReturn();
        assertThat(result.getResponse().getHeader("Content-Disposition")).isNull();
        assertThat(result.getResponse().getContentAsString())
                .doesNotContain("private provider object key");

        storage.nextGetObject(
                () ->
                        new StoredObject(
                                new ByteArrayInputStream(VALID_WEBP),
                                VALID_WEBP.length - 1,
                                "image/webp"));
        MvcResult corrupt =
                mockMvc.perform(imageContent(noteId, fileId, ownerCookie))
                        .andExpect(status().isNotFound())
                        .andReturn();
        assertThat(corrupt.getResponse().getHeader("Content-Disposition")).isNull();
        assertThat(corrupt.getResponse().getContentAsByteArray()).isNotEqualTo(VALID_WEBP);
    }

    private MockHttpServletRequestBuilder imageContent(long noteId, String fileId, Cookie cookie) {
        return get("/api/v1/notes/{id}/images/{fileId}/content", noteId, fileId).cookie(cookie);
    }

    private MockHttpServletRequestBuilder imageThumbnail(
            long noteId, String fileId, Cookie cookie) {
        return get("/api/v1/notes/{id}/images/{fileId}/thumbnail", noteId, fileId).cookie(cookie);
    }

    private MockHttpServletRequestBuilder removeImages(long noteId, long expectedVersion) {
        return post("/api/v1/notes/{id}/images/remove", noteId)
                .cookie(ownerCookie)
                .header("Idempotency-Key", UUID.randomUUID().toString())
                .header("X-Expected-Version", expectedVersion)
                .contentType(MediaType.APPLICATION_JSON)
                .content(EMPTY_DOCUMENT);
    }

    private String prepareTransferAndFinalize(long noteId, String filename) throws Exception {
        String fileId = prepareImage(noteId, filename);
        mockMvc.perform(
                        put("/api/v1/notes/{id}/images/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk());
        mockMvc.perform(
                        post("/api/v1/notes/{id}/images/{fileId}/finalize", noteId, fileId)
                                .cookie(ownerCookie)
                                .header("Idempotency-Key", UUID.randomUUID().toString())
                                .header("X-Expected-Version", 0)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        "{\"content\":{\"type\":\"doc\",\"content\":[{\"type\":\"image\",\"attrs\":{\"fileId\":\""
                                                + fileId
                                                + "\",\"alt\":\"chart\"}}]}}"))
                .andExpect(status().isOk());
        return fileId;
    }

    private String prepareTransferAndFinalizeAttachment(long noteId, String filename)
            throws Exception {
        String fileId = prepareAttachment(noteId, filename);
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk());
        mockMvc.perform(
                        post("/api/v1/notes/{id}/files/{fileId}/finalize", noteId, fileId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 1))
                .andExpect(status().isOk());
        return fileId;
    }

    private String prepareImage(long noteId, String filename) throws Exception {
        return prepare(noteId, filename, "/images/prepare");
    }

    private String prepareAttachment(long noteId, String filename) throws Exception {
        return prepare(noteId, filename, "/files/prepare");
    }

    private String prepare(long noteId, String filename, String route) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes/{id}" + route, noteId)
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
                                        .content("{\"title\":\"Inline image read\"}"))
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

    private static byte[] fixture(String resource) {
        try (InputStream input = NoteImageReadIntegrationTest.class.getResourceAsStream(resource)) {
            if (input == null) throw new IllegalArgumentException("missing fixture: " + resource);
            return input.readAllBytes();
        } catch (Exception exception) {
            throw new IllegalStateException("unable to load fixture: " + resource, exception);
        }
    }
}
