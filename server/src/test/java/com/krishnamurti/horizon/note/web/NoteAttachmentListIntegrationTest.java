package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.RecordingObjectStorage;
import com.krishnamurti.horizon.note.infrastructure.NoteFileRepository;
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
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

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
        String removed = prepareTransferAndFinalize(noteId, "removed.webp", 2);
        String pending = prepare(noteId, "pending.webp");

        jdbc.update(
                "UPDATE note_file SET attached_at = prepared_at + INTERVAL '2 seconds' "
                        + "WHERE file_id = ?::uuid",
                first);
        jdbc.update(
                "UPDATE note_file SET attached_at = prepared_at + INTERVAL '1 second' "
                        + "WHERE file_id = ?::uuid",
                second);
        jdbc.update(
                "UPDATE note_file SET removed_at = attached_at WHERE file_id = ?::uuid", removed);
        storage.resetReadTracking();

        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(2))
                .andExpect(jsonPath("$.items[0].fileId").value(second))
                .andExpect(jsonPath("$.items[0].originalFilename").value("second.webp"))
                .andExpect(jsonPath("$.items[0].format").value("WEBP"))
                .andExpect(jsonPath("$.items[0].sizeBytes").value(VALID_WEBP.length))
                .andExpect(jsonPath("$.items[1].fileId").value(first));

        mockMvc.perform(get("/api/v1/notes").cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].attachmentCount").value(2));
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
