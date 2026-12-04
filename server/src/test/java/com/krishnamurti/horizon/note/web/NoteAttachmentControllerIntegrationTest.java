package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Locale;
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
class NoteAttachmentControllerIntegrationTest {

    private static final String PASSWORD = "Password123!";

    @Autowired private MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;

    private Cookie ownerCookie;
    private Long ownerId;

    @BeforeEach
    void createOwnerSession() throws Exception {
        String email = UUID.randomUUID() + "@example.com";
        ownerId = userCommandService.register(email, PASSWORD).id();
        ownerCookie = login(email);
    }

    @Test
    void prepareRejectsUnknownFieldsInvalidDescriptorsAndNoncanonicalKeys() throws Exception {
        long noteId = createNote();
        String valid = descriptor("chart.webp", 4, sha256("RIFF"));
        mockMvc.perform(
                        post("/api/v1/notes/{id}/files/prepare", noteId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(valid))
                .andExpect(status().isBadRequest());
        postPrepare(
                noteId,
                UUID.randomUUID().toString(),
                "{\"originalFilename\":\"../bad.webp\",\"declaredContentType\":\"image/webp\",\"expectedSize\":4,\"expectedSha256\":\""
                        + sha256("RIFF")
                        + "\"}",
                400);
        postPrepare(
                noteId,
                UUID.randomUUID().toString(),
                "{\"originalFilename\":\"bad.webp\",\"declaredContentType\":\"image/webp\",\"expectedSize\":0,\"expectedSha256\":\""
                        + sha256("RIFF")
                        + "\"}",
                400);
        postPrepare(
                noteId,
                UUID.randomUUID().toString(),
                "{\"originalFilename\":\"bad.webp\",\"declaredContentType\":\"image/webp\",\"expectedSize\":4,\"expectedSha256\":\""
                        + sha256("RIFF").toUpperCase(Locale.ROOT)
                        + "\"}",
                400);
        postPrepare(
                noteId,
                UUID.randomUUID().toString(),
                valid.substring(0, valid.length() - 1) + ",\"extra\":true}",
                400);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_metadata WHERE user_id = ?",
                                Long.class,
                                ownerId))
                .isZero();
    }

    @Test
    void contentMustBeKnownLengthOctetStreamAndIsNotSubjectToJsonBodyLimit() throws Exception {
        long noteId = createNote();
        byte[] bytes = "not a supported webp".getBytes(StandardCharsets.UTF_8);
        String fileId = prepareAndGetFileId(noteId, bytes, sha256(bytes));

        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.TEXT_PLAIN)
                                .content(bytes))
                .andExpect(status().isUnsupportedMediaType());
        byte[] largerThanJsonLimit =
                new byte[(int) NoteRequestBodyLimitAdvice.MAX_REQUEST_BYTES + 1];
        String secondFileId =
                prepareAndGetFileId(noteId, largerThanJsonLimit, sha256(largerThanJsonLimit));
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, secondFileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(largerThanJsonLimit))
                .andExpect(status().isBadRequest());
        assertThat(
                        jdbc.queryForObject(
                                "SELECT COUNT(*) FROM file_transfer_attempt WHERE file_id IN (?,"
                                        + " ?)",
                                Long.class,
                                UUID.fromString(fileId),
                                UUID.fromString(secondFileId)))
                .isZero();
    }

    @Test
    void uploadInspectionRejectsNoncanonicalFileIds() throws Exception {
        long noteId = createNote();
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/upload", noteId, "NOT-A-UUID")
                                .cookie(ownerCookie))
                .andExpect(status().isBadRequest());
    }

    private String prepareAndGetFileId(long noteId, byte[] bytes, String digest) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/files/prepare", noteId)
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(descriptor("raw.webp", bytes.length, digest)))
                        .andExpect(status().isOk())
                        .andReturn();
        return JsonPath.read(result.getResponse().getContentAsString(), "$.fileId");
    }

    private void postPrepare(long noteId, String key, String body, int expectedStatus)
            throws Exception {
        mockMvc.perform(
                        post("/api/v1/notes/{id}/files/prepare", noteId)
                                .cookie(ownerCookie)
                                .header("Idempotency-Key", key)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(body))
                .andExpect(status().is(expectedStatus));
    }

    private long createNote() throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/notes")
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content("{\"title\":\"Upload target\"}"))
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

    private static String sha256(String value) throws Exception {
        return sha256(value.getBytes(StandardCharsets.UTF_8));
    }

    private static String sha256(byte[] value) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value));
    }
}
