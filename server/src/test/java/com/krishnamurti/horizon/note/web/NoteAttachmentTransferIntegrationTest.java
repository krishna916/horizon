package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.ClaimFileCommand;
import com.krishnamurti.horizon.file.api.model.FileReference;
import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.file.api.query.ReadFileQuery;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.RecordingObjectStorage;
import com.krishnamurti.horizon.file.application.TestFileOwner;
import com.krishnamurti.horizon.note.application.NoteFileBinding;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest
@AutoConfigureMockMvc
@Import({TestcontainersConfiguration.class, FileApplicationTestConfiguration.class})
class NoteAttachmentTransferIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");

    @Autowired private MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private RecordingObjectStorage storage;
    @Autowired private FileService fileService;
    @Autowired private TestFileOwner testFileOwner;
    @Autowired private NoteAttachmentController attachmentController;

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
    void transferStreamsRawBytesOutsideTransactionsAndVerifiedRetryDoesNotPutAgain()
            throws Exception {
        long noteId = createNote();
        String fileId = prepare(noteId, "chart.webp", VALID_WEBP, sha256(VALID_WEBP));
        var noteBefore =
                jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);

        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.disposition").value("VERIFIED"))
                .andExpect(jsonPath("$.upload.lifecycle").value("VERIFIED"))
                .andExpect(jsonPath("$.upload.fileId").value(fileId));
        assertThat(storage.putCount()).isEqualTo(1);

        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.disposition").value("ALREADY_VERIFIED"));
        assertThat(storage.putCount()).isEqualTo(1);

        FileScope scope = NoteFileBinding.scope(ownerId, noteId, NoteFileRole.ATTACHMENT);
        FileReference reference = new FileReference(UUID.fromString(fileId), scope);
        testFileOwner.inTransaction(() -> fileService.claim(new ClaimFileCommand(reference)));
        try (var content = fileService.openRead(new ReadFileQuery(reference))) {
            assertThat(content.stream().readAllBytes()).containsExactly(VALID_WEBP);
        }
        var noteAfter =
                jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        assertThat(noteAfter.get("version")).isEqualTo(noteBefore.get("version"));
        assertThat(noteAfter.get("updated_at")).isEqualTo(noteBefore.get("updated_at"));
    }

    @Test
    void hashMismatchFailsBeforeObjectStoragePut() throws Exception {
        long noteId = createNote();
        String hashMismatch = prepare(noteId, "hash.webp", VALID_WEBP, sha256("different"));
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, hashMismatch)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isBadRequest());

        assertThat(storage.putCount()).isZero();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_transfer_attempt a"
                                        + " JOIN file_metadata f ON f.id = a.file_id"
                                        + " WHERE f.user_id = ?",
                                Long.class,
                                ownerId))
                .isZero();
    }

    @Test
    void spoofedWebpBytesFailBeforeObjectStoragePut() throws Exception {
        long noteId = createNote();
        byte[] spoofedBytes = "not a WebP image".getBytes(StandardCharsets.UTF_8);
        String fileId = prepare(noteId, "spoofed.webp", spoofedBytes, sha256(spoofedBytes));

        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(spoofedBytes))
                .andExpect(status().isBadRequest());

        assertThat(storage.putCount()).isZero();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_transfer_attempt a"
                                        + " JOIN file_metadata f ON f.id = a.file_id"
                                        + " WHERE f.user_id = ?",
                                Long.class,
                                ownerId))
                .isZero();
    }

    @Test
    void declaredContentLengthMustMatchPreparedDescriptorBeforeStoragePut() throws Exception {
        long noteId = createNote();
        String fileId = prepare(noteId, "length.webp", VALID_WEBP, sha256(VALID_WEBP));
        MockHttpServletRequest request = new ContentLengthOverrideRequest(VALID_WEBP.length + 1L);
        request.setContentType(MediaType.APPLICATION_OCTET_STREAM_VALUE);
        request.setContent(VALID_WEBP);

        SecurityContextHolder.getContext()
                .setAuthentication(
                        new UsernamePasswordAuthenticationToken(ownerId, "unused", List.of()));
        try {
            assertThatThrownBy(() -> attachmentController.transfer(noteId, fileId, request))
                    .isInstanceOf(FileOperationException.class)
                    .extracting(exception -> ((FileOperationException) exception).reason())
                    .isEqualTo(FileOperationException.Reason.INVALID_METADATA);
        } finally {
            SecurityContextHolder.clearContext();
        }

        assertThat(storage.putCount()).isZero();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_transfer_attempt a"
                                        + " JOIN file_metadata f ON f.id = a.file_id"
                                        + " WHERE f.user_id = ?",
                                Long.class,
                                ownerId))
                .isZero();
    }

    @Test
    void transferOwnerChecksHideForeignNotesAndAllowArchivedNotes() throws Exception {
        long noteId = createNote();
        String fileId = prepare(noteId, "private.webp", VALID_WEBP, sha256(VALID_WEBP));
        String foreignEmail = UUID.randomUUID() + "@example.com";
        userCommandService.register(foreignEmail, PASSWORD);
        Cookie foreignCookie = login(foreignEmail);

        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(foreignCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isNotFound());
        mockMvc.perform(
                        post("/api/v1/notes/{id}/archive", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", "0"))
                .andExpect(status().isOk());
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk());
        assertThat(storage.putCount()).isEqualTo(1);
    }

    private String prepare(long noteId, String filename, byte[] bytes, String digest)
            throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/files/prepare", noteId)
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(descriptor(filename, bytes.length, digest)))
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
                                        .content("{\"title\":\"Transfer target\"}"))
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
        return sha256(text.getBytes(StandardCharsets.UTF_8));
    }

    private static String sha256(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    private static byte[] fixture(String name) {
        try (InputStream stream =
                NoteAttachmentTransferIntegrationTest.class.getResourceAsStream(name)) {
            if (stream == null) throw new IllegalStateException("missing fixture " + name);
            return stream.readAllBytes();
        } catch (java.io.IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        }
    }

    private static final class ContentLengthOverrideRequest extends MockHttpServletRequest {
        private final long contentLength;

        private ContentLengthOverrideRequest(long contentLength) {
            this.contentLength = contentLength;
        }

        @Override
        public long getContentLengthLong() {
            return contentLength;
        }
    }
}
