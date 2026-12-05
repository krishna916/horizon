package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.api.FileCapabilities;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.RecordingObjectStorage;
import com.krishnamurti.horizon.file.application.port.WriteResult;
import com.krishnamurti.horizon.file.infrastructure.FileProperties;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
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
import org.springframework.util.unit.DataSize;

@SpringBootTest
@AutoConfigureMockMvc
@Import({TestcontainersConfiguration.class, FileApplicationTestConfiguration.class})
class NoteImageUploadIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");

    @Autowired private MockMvc mockMvc;
    @Autowired private NoteInlineImageController imageController;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private FileCapabilities fileCapabilities;
    @Autowired private FileProperties fileProperties;
    @Autowired private RecordingObjectStorage storage;

    private Cookie ownerCookie;
    private Long ownerId;

    @BeforeEach
    void createOwnerSessionAndResetStorage() throws Exception {
        storage.reset();
        fileProperties.setMaxFileSize(DataSize.ofBytes(FileProperties.DEFAULT_MAX_FILE_SIZE_BYTES));
        String email = UUID.randomUUID() + "@example.com";
        ownerId = userCommandService.register(email, PASSWORD).id();
        ownerCookie = login(email);
    }

    @Test
    void imagePolicyIsAuthenticatedAndContainsOnlyEffectiveImageFormats() throws Exception {
        mockMvc.perform(get("/api/v1/notes/images/policy")).andExpect(status().isUnauthorized());

        MvcResult policy =
                mockMvc.perform(get("/api/v1/notes/images/policy").cookie(ownerCookie))
                        .andExpect(status().isOk())
                        .andExpect(
                                jsonPath("$.maxFileSizeBytes")
                                        .value(
                                                fileCapabilities
                                                        .getUploadPolicy()
                                                        .maxFileSizeBytes()))
                        .andReturn();
        List<String> supportedFormats =
                JsonPath.read(policy.getResponse().getContentAsString(), "$.supportedFormats");
        assertThat(supportedFormats).containsExactly("GIF", "JPEG", "PNG", "WEBP");
    }

    @Test
    void prepareIsRoleScopedIdempotentAndDoesNotMutateNoteMetadata() throws Exception {
        long noteId = createNote();
        var before = jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        String key = UUID.randomUUID().toString();
        String descriptor = descriptor("chart.webp", "image/webp", VALID_WEBP);

        MvcResult first = prepare(noteId, key, descriptor, 200, ownerCookie);
        String fileId = JsonPath.read(first.getResponse().getContentAsString(), "$.fileId");
        MvcResult replay = prepare(noteId, key, descriptor, 200, ownerCookie);

        String replayedFileId =
                JsonPath.read(replay.getResponse().getContentAsString(), "$.fileId");
        assertThat(replayedFileId).isEqualTo(fileId);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT role FROM note_file WHERE note_id = ? AND file_id = ?",
                                String.class,
                                noteId,
                                UUID.fromString(fileId)))
                .isEqualTo("INLINE_IMAGE");

        prepare(noteId, key, descriptor("other.webp", "image/webp", VALID_WEBP), 409, ownerCookie);
        var after = jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        assertThat(after.get("version")).isEqualTo(before.get("version"));
        assertThat(after.get("updated_at")).isEqualTo(before.get("updated_at"));
    }

    @Test
    void unsupportedImageDescriptorsAreRejectedBeforeFileReservation() throws Exception {
        long noteId = createNote();
        assertUnsupported(noteId, "diagram.pdf", "application/pdf", "pdf");
        assertUnsupported(noteId, "image.svg", "image/svg+xml", "svg");
        assertUnsupported(noteId, "page.html", "text/html", "html");
        assertUnsupported(noteId, "image.png", "image/jpeg", "mismatch");

        Long ownerFileCount =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM file_metadata WHERE user_id = ?",
                        Long.class,
                        ownerId);
        Long noteFileCount =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM note_file WHERE note_id = ?", Long.class, noteId);
        assertThat(ownerFileCount).isZero();
        assertThat(noteFileCount).isZero();
    }

    @Test
    void transferUsesFileByteValidationSupportsVerifiedRetryAndLeavesNoteVersionAlone()
            throws Exception {
        long noteId = createNote();
        String fileId =
                JsonPath.read(
                        prepare(
                                        noteId,
                                        UUID.randomUUID().toString(),
                                        descriptor("chart.webp", "image/webp", VALID_WEBP),
                                        200,
                                        ownerCookie)
                                .getResponse()
                                .getContentAsString(),
                        "$.fileId");
        var before = jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);

        mockMvc.perform(
                        put("/api/v1/notes/{id}/images/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.disposition").value("VERIFIED"))
                .andExpect(jsonPath("$.upload.lifecycle").value("VERIFIED"));

        mockMvc.perform(
                        put("/api/v1/notes/{id}/images/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.disposition").value("ALREADY_VERIFIED"));

        assertThat(storage.putCount()).isEqualTo(1);
        var after = jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        assertThat(after.get("version")).isEqualTo(before.get("version"));
        assertThat(after.get("updated_at")).isEqualTo(before.get("updated_at"));
    }

    @Test
    void spoofedImageBytesAreRejectedByFileValidationBeforeStoragePut() throws Exception {
        long noteId = createNote();
        byte[] spoofed = "not an image".getBytes(StandardCharsets.UTF_8);
        String fileId =
                JsonPath.read(
                        prepare(
                                        noteId,
                                        UUID.randomUUID().toString(),
                                        descriptor("spoofed.webp", "image/webp", spoofed),
                                        200,
                                        ownerCookie)
                                .getResponse()
                                .getContentAsString(),
                        "$.fileId");

        mockMvc.perform(
                        put("/api/v1/notes/{id}/images/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(spoofed))
                .andExpect(status().isBadRequest());

        assertThat(storage.putCount()).isZero();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_transfer_attempt WHERE file_id = ?",
                                Long.class,
                                UUID.fromString(fileId)))
                .isZero();
    }

    @Test
    void imagePolicyTracksDeploymentLimitAndOversizedImageIsRejectedBeforeReservation()
            throws Exception {
        long noteId = createNote();
        long reducedLimit = VALID_WEBP.length - 1L;
        fileProperties.setMaxFileSize(DataSize.ofBytes(reducedLimit));

        MvcResult policy =
                mockMvc.perform(get("/api/v1/notes/images/policy").cookie(ownerCookie))
                        .andExpect(status().isOk())
                        .andReturn();
        Number maxFileSizeBytes =
                JsonPath.read(policy.getResponse().getContentAsString(), "$.maxFileSizeBytes");
        assertThat(maxFileSizeBytes.longValue()).isEqualTo(reducedLimit);

        prepare(
                noteId,
                UUID.randomUUID().toString(),
                descriptor("large.webp", "image/webp", VALID_WEBP),
                413,
                ownerCookie);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_metadata WHERE user_id = ?",
                                Long.class,
                                ownerId))
                .isZero();
    }

    @Test
    void archivedNoteAllowsImagePrepareAndTransferWithoutAnotherNoteVersionChange()
            throws Exception {
        long noteId = createNote();
        mockMvc.perform(
                        post("/api/v1/notes/{id}/archive", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", "0"))
                .andExpect(status().isOk());
        var archived =
                jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);

        String fileId =
                JsonPath.read(
                        prepare(
                                        noteId,
                                        UUID.randomUUID().toString(),
                                        descriptor("archived.webp", "image/webp", VALID_WEBP),
                                        200,
                                        ownerCookie)
                                .getResponse()
                                .getContentAsString(),
                        "$.fileId");
        mockMvc.perform(
                        put("/api/v1/notes/{id}/images/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.disposition").value("VERIFIED"));

        var after = jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        assertThat(after.get("version")).isEqualTo(archived.get("version"));
        assertThat(after.get("updated_at")).isEqualTo(archived.get("updated_at"));
    }

    @Test
    void settledAndUnknownProviderOutcomesRemainUnclaimedAndDoNotTouchTheNote() throws Exception {
        long noteId = createNote();
        var before = jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        String failedFileId =
                JsonPath.read(
                        prepare(
                                        noteId,
                                        UUID.randomUUID().toString(),
                                        descriptor("retry.webp", "image/webp", VALID_WEBP),
                                        200,
                                        ownerCookie)
                                .getResponse()
                                .getContentAsString(),
                        "$.fileId");
        storage.nextPutResult(WriteResult.FAILED_SETTLED);
        mockMvc.perform(
                        put("/api/v1/notes/{id}/images/{fileId}/content", noteId, failedFileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.disposition").value("RETRYABLE_FAILURE"))
                .andExpect(jsonPath("$.upload.lifecycle").value("PREPARED"));

        String unknownFileId =
                JsonPath.read(
                        prepare(
                                        noteId,
                                        UUID.randomUUID().toString(),
                                        descriptor("uncertain.webp", "image/webp", VALID_WEBP),
                                        200,
                                        ownerCookie)
                                .getResponse()
                                .getContentAsString(),
                        "$.fileId");
        storage.nextPutResult(WriteResult.UNKNOWN);
        mockMvc.perform(
                        put("/api/v1/notes/{id}/images/{fileId}/content", noteId, unknownFileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.disposition").value("OUTCOME_UNKNOWN"))
                .andExpect(jsonPath("$.upload.lifecycle").value("PREPARED"));

        var after = jdbc.queryForMap("SELECT version, updated_at FROM note WHERE id = ?", noteId);
        assertThat(after.get("version")).isEqualTo(before.get("version"));
        assertThat(after.get("updated_at")).isEqualTo(before.get("updated_at"));
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM note_file WHERE note_id = ? AND attached_at"
                                        + " IS NOT NULL",
                                Long.class,
                                noteId))
                .isZero();
    }

    @Test
    void unknownTransferLengthIsRejectedBeforeFileTransfer() throws Exception {
        long noteId = createNote();
        String fileId =
                JsonPath.read(
                        prepare(
                                        noteId,
                                        UUID.randomUUID().toString(),
                                        descriptor("length.webp", "image/webp", VALID_WEBP),
                                        200,
                                        ownerCookie)
                                .getResponse()
                                .getContentAsString(),
                        "$.fileId");
        MockHttpServletRequest request = new UnknownContentLengthRequest();
        request.setContentType(MediaType.APPLICATION_OCTET_STREAM_VALUE);
        request.setContent(VALID_WEBP);
        SecurityContextHolder.getContext()
                .setAuthentication(
                        new UsernamePasswordAuthenticationToken(ownerId, "unused", List.of()));
        try {
            assertThatThrownBy(() -> imageController.transfer(noteId, fileId, request))
                    .isInstanceOf(NoteRequestValidationException.class);
        } finally {
            SecurityContextHolder.clearContext();
        }
        assertThat(storage.putCount()).isZero();
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_transfer_attempt WHERE file_id = ?",
                                Long.class,
                                UUID.fromString(fileId)))
                .isZero();
    }

    private void assertUnsupported(long noteId, String filename, String contentType, String seed)
            throws Exception {
        prepare(
                noteId,
                UUID.randomUUID().toString(),
                descriptor(filename, contentType, seed.getBytes(StandardCharsets.UTF_8)),
                415,
                ownerCookie);
    }

    private long createNote() throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes")
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content("{\"title\":\"Image upload\"}"))
                        .andExpect(status().isCreated())
                        .andReturn();
        Number id = JsonPath.read(result.getResponse().getContentAsString(), "$.id");
        return id.longValue();
    }

    private MvcResult prepare(
            long noteId, String key, String descriptor, int expectedStatus, Cookie cookie)
            throws Exception {
        return mockMvc.perform(
                        post("/api/v1/notes/{id}/images/prepare", noteId)
                                .cookie(cookie)
                                .header("Idempotency-Key", key)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(descriptor))
                .andExpect(status().is(expectedStatus))
                .andReturn();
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

    private static String descriptor(String filename, String contentType, byte[] content)
            throws Exception {
        return "{\"originalFilename\":\""
                + filename
                + "\",\"declaredContentType\":\""
                + contentType
                + "\",\"expectedSize\":"
                + content.length
                + ",\"expectedSha256\":\""
                + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(content))
                + "\"}";
    }

    private static byte[] fixture(String resource) {
        try (var input = NoteImageUploadIntegrationTest.class.getResourceAsStream(resource)) {
            if (input == null) throw new IllegalArgumentException("missing fixture: " + resource);
            return input.readAllBytes();
        } catch (Exception exception) {
            throw new IllegalStateException("unable to load fixture: " + resource, exception);
        }
    }

    private static final class UnknownContentLengthRequest extends MockHttpServletRequest {
        @Override
        public long getContentLengthLong() {
            return -1;
        }
    }
}
