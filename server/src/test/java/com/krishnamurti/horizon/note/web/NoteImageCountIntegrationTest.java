package com.krishnamurti.horizon.note.web;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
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
import java.io.InputStream;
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
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest
@AutoConfigureMockMvc
@Import({TestcontainersConfiguration.class, FileApplicationTestConfiguration.class})
class NoteImageCountIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");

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
    void detailAndSummaryCountEveryOccurrenceAcrossTheWholeDocumentAndKeepAttachmentCountsSeparate()
            throws Exception {
        long noteId = createNote();
        assertCounts(noteId, 0, 0);

        String imageId = finalizeImage(noteId, 0, 1);
        assertCounts(noteId, 1, 0);
        String duplicateDocument =
                "{\"type\":\"doc\",\"content\":["
                        + imageNode(imageId)
                        + ","
                        + imageNode(imageId)
                        + "]}";
        mockMvc.perform(
                        patch("/api/v1/notes/{id}", noteId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        "{\"expectedVersion\":1,\"content\":"
                                                + duplicateDocument
                                                + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.imageCount").value(2));
        assertCounts(noteId, 2, 0);

        finalizeImage(noteId, 2, 3, imageId, imageId);
        assertCounts(noteId, 3, 0);
        String attachmentId = finalizeAttachment(noteId, 3);
        assertCounts(noteId, 3, 1);
        MvcResult current =
                mockMvc.perform(get("/api/v1/notes/{id}", noteId).cookie(ownerCookie))
                        .andExpect(status().isOk())
                        .andReturn();
        Number version = JsonPath.read(current.getResponse().getContentAsString(), "$.version");
        long expectedVersion = version.longValue();

        mockMvc.perform(
                        delete("/api/v1/notes/{id}/files/{fileId}", noteId, attachmentId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", expectedVersion))
                .andExpect(status().isOk());
        assertCounts(noteId, 3, 0);

        mockMvc.perform(
                        post("/api/v1/notes/{id}/archive", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", currentVersion(noteId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.imageCount").value(3));
        mockMvc.perform(get("/api/v1/notes?collection=archived").cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].imageCount").value(3));

        mockMvc.perform(
                        post("/api/v1/notes/{id}/restore", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", currentVersion(noteId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.imageCount").value(3));
        assertCounts(noteId, 3, 0);
    }

    private void assertCounts(long noteId, int imageCount, int attachmentCount) throws Exception {
        mockMvc.perform(get("/api/v1/notes/{id}", noteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.imageCount").value(imageCount))
                .andExpect(jsonPath("$.attachmentCount").value(attachmentCount));
        mockMvc.perform(get("/api/v1/notes").cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].imageCount").value(imageCount))
                .andExpect(jsonPath("$.items[0].attachmentCount").value(attachmentCount));
    }

    private long currentVersion(long noteId) throws Exception {
        MvcResult current =
                mockMvc.perform(get("/api/v1/notes/{id}", noteId).cookie(ownerCookie))
                        .andExpect(status().isOk())
                        .andReturn();
        Number version = JsonPath.read(current.getResponse().getContentAsString(), "$.version");
        return version.longValue();
    }

    private String finalizeImage(
            long noteId, long expectedVersion, int imageCount, String... existingFileIds)
            throws Exception {
        String fileId = prepare(noteId, "inline.webp", "/images/prepare");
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
                                .header("X-Expected-Version", expectedVersion)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        imageMutationBody(
                                                imageCount == 1
                                                        ? new String[] {fileId}
                                                        : append(existingFileIds, fileId))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.note.imageCount").value(imageCount));
        return fileId;
    }

    private String finalizeAttachment(long noteId, long expectedVersion) throws Exception {
        String fileId = prepare(noteId, "attachment.webp", "/files/prepare");
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk());
        mockMvc.perform(
                        post("/api/v1/notes/{id}/files/{fileId}/finalize", noteId, fileId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", expectedVersion))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.imageCount").value(3))
                .andExpect(jsonPath("$.attachmentCount").value(1));
        return fileId;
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
                                        .content("{\"title\":\"Image occurrence count\"}"))
                        .andExpect(status().isCreated())
                        .andExpect(jsonPath("$.imageCount").value(0))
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

    private static String imageNode(String fileId) {
        return "{\"type\":\"image\",\"attrs\":{\"fileId\":\"" + fileId + "\",\"alt\":\"chart\"}}";
    }

    private static String imageMutationBody(String[] fileIds) {
        return "{\"content\":{\"type\":\"doc\",\"content\":["
                + java.util.Arrays.stream(fileIds)
                        .map(NoteImageCountIntegrationTest::imageNode)
                        .collect(java.util.stream.Collectors.joining(","))
                + "]}}";
    }

    private static String[] append(String[] values, String value) {
        String[] combined = java.util.Arrays.copyOf(values, values.length + 1);
        combined[values.length] = value;
        return combined;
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

    private static byte[] fixture(String resource) {
        try (InputStream input =
                NoteImageCountIntegrationTest.class.getResourceAsStream(resource)) {
            if (input == null) throw new IllegalArgumentException("missing fixture: " + resource);
            return input.readAllBytes();
        } catch (Exception exception) {
            throw new IllegalStateException("unable to load fixture: " + resource, exception);
        }
    }
}
