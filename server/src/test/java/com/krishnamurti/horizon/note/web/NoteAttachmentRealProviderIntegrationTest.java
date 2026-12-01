package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.krishnamurti.horizon.file.application.FileApplicationTestConfiguration;
import com.krishnamurti.horizon.file.application.FileRecoveryWorker;
import com.krishnamurti.horizon.file.application.port.DeleteResult;
import com.krishnamurti.horizon.file.application.port.ObjectKey;
import com.krishnamurti.horizon.file.application.port.ObjectMetadata;
import com.krishnamurti.horizon.file.application.port.ObjectStorage;
import com.krishnamurti.horizon.file.application.port.ObjectStorageException;
import com.krishnamurti.horizon.file.application.port.ObjectWriteRequest;
import com.krishnamurti.horizon.file.application.port.StoredObject;
import com.krishnamurti.horizon.file.application.port.WriteResult;
import com.krishnamurti.horizon.file.infrastructure.storage.SeaweedFsTestConfiguration;
import com.krishnamurti.horizon.file.infrastructure.storage.s3.RealProviderFixture;
import com.krishnamurti.horizon.user.application.UserCommandService;
import jakarta.servlet.http.Cookie;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MvcResult;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

@Testcontainers
@SpringBootTest
@AutoConfigureMockMvc
@Import({
    NoteAttachmentRealProviderIntegrationTest.RealProviderTestConfiguration.class,
    FileApplicationTestConfiguration.class
})
class NoteAttachmentRealProviderIntegrationTest {
    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");
    private static final Path TEMP_ROOT = createTempDirectory("horizon-note-attachments-");
    private static final Path SEAWEED_DATA = createTempDirectory(TEMP_ROOT, "seaweed-");
    private static final Path STAGING_DATA = createTempDirectory(TEMP_ROOT, "staging-");

    @Container
    private static final GenericContainer<?> SEAWEED =
            SeaweedFsTestConfiguration.container(SEAWEED_DATA);

    @Autowired private org.springframework.test.web.servlet.MockMvc mockMvc;
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private RealProviderFixture provider;
    @Autowired private RealProviderStorage storage;
    @Autowired private FileRecoveryWorker recoveryWorker;

    private Cookie ownerCookie;

    @DynamicPropertySource
    static void realProviderProperties(DynamicPropertyRegistry properties) {
        properties.add("horizon.file.recovery.enabled", () -> false);
        properties.add("horizon.file.storage.s3.endpoint", () -> endpoint(SEAWEED).toString());
        properties.add(
                "horizon.file.storage.s3.bucket", SeaweedFsTestConfiguration.BUCKET::toString);
        properties.add("horizon.file.storage.s3.region", () -> "us-east-1");
        properties.add("horizon.file.storage.s3.path-style-access", () -> true);
        properties.add("horizon.file.staging.directory", () -> STAGING_DATA.toString());
    }

    @BeforeEach
    void createOwnerSession() throws Exception {
        String email = UUID.randomUUID() + "@example.com";
        userCommandService.register(email, PASSWORD);
        ownerCookie = login(email);
        storage.resetDeleteTracking();
    }

    @Test
    void noteHttpFlowUsesSeaweedForVerifiedBytesAndDurableDetachRetry() throws Exception {
        assertThat(provider.listObjects().contents()).isEmpty();

        MvcResult created =
                mockMvc.perform(
                                post("/api/v1/notes")
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(
                                                "{\"title\":\"Seaweed-backed note\","
                                                    + "\"content\":null,"
                                                    + "\"tags\":[{\"name\":\"provider-proof\"}],"
                                                    + "\"creationIntent\":\"FILE_FIRST\"}"))
                        .andExpect(status().isCreated())
                        .andExpect(jsonPath("$.version").value(0))
                        .andExpect(jsonPath("$.attachmentCount").value(0))
                        .andExpect(jsonPath("$.title").value("Seaweed-backed note"))
                        .andExpect(jsonPath("$.tags[0].name").value("provider-proof"))
                        .andReturn();
        long noteId = jsonLong(created.getResponse().getContentAsString(), "$.id");

        String invalid = prepare(noteId, "checksum-mismatch.webp", VALID_WEBP, "0".repeat(64));
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, invalid)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().is4xxClientError());
        assertThat(provider.listObjects().contents()).isEmpty();

        String first = prepare(noteId, "evidence-one.webp", VALID_WEBP, sha256(VALID_WEBP));
        transfer(noteId, first, VALID_WEBP);
        MvcResult finalized =
                mockMvc.perform(finalizeRequest(noteId, first, 0))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.version").value(1))
                        .andReturn();
        // Ignore the first response body, then replay the exact mutation as a lost-response retry.
        mockMvc.perform(finalizeRequest(noteId, first, 0))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1));
        String title = JsonPath.read(finalized.getResponse().getContentAsString(), "$.title");
        assertThat(title).isEqualTo("Seaweed-backed note");
        assertThat(provider.listObjects().contents()).hasSize(1);

        String second = prepare(noteId, "evidence-two.webp", VALID_WEBP, sha256(VALID_WEBP));
        transfer(noteId, second, VALID_WEBP);
        mockMvc.perform(finalizeRequest(noteId, second, 1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(2))
                .andExpect(jsonPath("$.attachmentCount").value(2));
        assertThat(provider.listObjects().contents()).hasSize(2);

        mockMvc.perform(get("/api/v1/notes/{id}/files", noteId).cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(2));
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, first)
                                .cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(
                        result ->
                                assertThat(result.getResponse().getContentAsByteArray())
                                        .containsExactly(VALID_WEBP));

        mockMvc.perform(
                        post("/api/v1/notes/{id}/archive", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", 2))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(3));
        MvcResult deleted =
                mockMvc.perform(
                                delete("/api/v1/notes/{id}", noteId)
                                        .cookie(ownerCookie)
                                        .header("X-Expected-Version", 3))
                        .andExpect(status().isOk())
                        .andReturn();
        long receiptVersion = jsonLong(deleted.getResponse().getContentAsString(), "$.version");
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, first)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());
        mockMvc.perform(
                        post("/api/v1/notes/{id}/restore-deleted", noteId)
                                .cookie(ownerCookie)
                                .header("X-Expected-Version", receiptVersion))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.archivedAt").isNotEmpty());
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, first)
                                .cookie(ownerCookie))
                .andExpect(status().isOk())
                .andExpect(
                        result ->
                                assertThat(result.getResponse().getContentAsByteArray())
                                        .containsExactly(VALID_WEBP));
        assertThat(provider.listObjects().contents()).hasSize(2);

        long currentVersion =
                jsonLong(
                        mockMvc.perform(get("/api/v1/notes/{id}", noteId).cookie(ownerCookie))
                                .andExpect(status().isOk())
                                .andReturn()
                                .getResponse()
                                .getContentAsString(),
                        "$.version");
        storage.failNextDelete();
        mockMvc.perform(removeRequest(noteId, first, currentVersion))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.attachmentCount").value(1));
        assertThat(storage.deleteCalls()).isZero();
        mockMvc.perform(
                        get("/api/v1/notes/{id}/files/{fileId}/download", noteId, first)
                                .cookie(ownerCookie))
                .andExpect(status().isNotFound());

        jdbc.update(
                "UPDATE file_transfer_attempt SET next_cleanup_at = clock_timestamp() -"
                        + " interval '1 second' WHERE file_id = ?::uuid",
                first);
        recoveryWorker.runCycle();
        assertThat(storage.deleteCalls()).isEqualTo(1);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT cleanup_confirmed_at IS NULL FROM file_transfer_attempt"
                                        + " WHERE file_id = ?::uuid",
                                Boolean.class,
                                first))
                .isTrue();

        jdbc.update(
                "UPDATE file_transfer_attempt SET next_cleanup_at = clock_timestamp() -"
                        + " interval '1 second' WHERE file_id = ?::uuid",
                first);
        recoveryWorker.runCycle();
        assertThat(storage.deleteCalls()).isEqualTo(2);
        assertThat(provider.listObjects().contents()).hasSize(1);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT cleanup_confirmed_at IS NOT NULL FROM file_transfer_attempt"
                                        + " WHERE file_id = ?::uuid",
                                Boolean.class,
                                first))
                .isTrue();
    }

    private String prepare(long noteId, String filename, byte[] bytes, String checksum)
            throws Exception {
        String descriptor =
                "{\"originalFilename\":\""
                        + filename
                        + "\",\"declaredContentType\":\"image/webp\",\"expectedSize\":"
                        + bytes.length
                        + ",\"expectedSha256\":\""
                        + checksum
                        + "\"}";
        MvcResult prepared =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/files/prepare", noteId)
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(descriptor))
                        .andExpect(status().isOk())
                        .andReturn();
        return JsonPath.read(prepared.getResponse().getContentAsString(), "$.fileId");
    }

    private void transfer(long noteId, String fileId, byte[] bytes) throws Exception {
        mockMvc.perform(
                        put("/api/v1/notes/{id}/files/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(bytes))
                .andExpect(status().isOk());
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder
            finalizeRequest(long noteId, String fileId, long expectedVersion) {
        return post("/api/v1/notes/{id}/files/{fileId}/finalize", noteId, fileId)
                .cookie(ownerCookie)
                .header("X-Expected-Version", expectedVersion);
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder
            removeRequest(long noteId, String fileId, long expectedVersion) {
        return delete("/api/v1/notes/{id}/files/{fileId}", noteId, fileId)
                .cookie(ownerCookie)
                .header("X-Expected-Version", expectedVersion);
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

    private static String sha256(byte[] content) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(content));
    }

    private static long jsonLong(String json, String path) {
        return ((Number) JsonPath.read(json, path)).longValue();
    }

    private static URI endpoint(GenericContainer<?> container) {
        return URI.create("http://" + container.getHost() + ":" + container.getMappedPort(8333));
    }

    private static Path createTempDirectory(String prefix) {
        try {
            return Files.createTempDirectory(prefix);
        } catch (IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        }
    }

    private static Path createTempDirectory(Path parent, String prefix) {
        try {
            return Files.createTempDirectory(parent, prefix);
        } catch (IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        }
    }

    private static byte[] fixture(String name) {
        try (InputStream stream =
                NoteAttachmentRealProviderIntegrationTest.class.getResourceAsStream(name)) {
            if (stream == null) throw new IllegalStateException("missing fixture " + name);
            return stream.readAllBytes();
        } catch (IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        }
    }

    @AfterAll
    static void cleanSeaweedData() throws Exception {
        if (SEAWEED.isRunning()) {
            var result = SEAWEED.execInContainer("sh", "-c", "chmod -R a+rwX /data");
            if (result.getExitCode() != 0) {
                throw new IllegalStateException("Could not prepare the temporary SeaweedFS volume");
            }
            // @AfterAll runs before Testcontainers stops @Container instances. Release the bind
            // mount first so the host can remove the temporary volume root.
            SEAWEED.stop();
        }
        deleteTree(SEAWEED_DATA);
        deleteTree(STAGING_DATA);
        deleteTree(TEMP_ROOT);
    }

    private static void deleteTree(Path root) throws IOException {
        try (var paths = Files.walk(root)) {
            paths.sorted(Comparator.reverseOrder())
                    .forEach(
                            path -> {
                                try {
                                    Files.deleteIfExists(path);
                                } catch (IOException exception) {
                                    throw new java.io.UncheckedIOException(exception);
                                }
                            });
        }
    }

    @TestConfiguration(proxyBeanMethods = false)
    static class RealProviderTestConfiguration {
        @Bean
        @ServiceConnection
        PostgreSQLContainer postgresContainer() {
            return new PostgreSQLContainer(DockerImageName.parse("postgres:17"))
                    .withEnv("TZ", "UTC");
        }

        @Bean(destroyMethod = "close")
        RealProviderFixture seaweedProvider(
                @org.springframework.beans.factory.annotation.Value(
                                "${horizon.file.storage.s3.endpoint}")
                        URI endpoint) {
            return RealProviderFixture.connect(
                    endpoint,
                    SeaweedFsTestConfiguration.BUCKET,
                    SeaweedFsTestConfiguration.ACCESS_KEY,
                    SeaweedFsTestConfiguration.SECRET_KEY);
        }

        @Bean
        @Primary
        RealProviderStorage realProviderStorage(RealProviderFixture seaweedProvider) {
            return new RealProviderStorage(seaweedProvider.storage());
        }
    }

    static final class RealProviderStorage implements ObjectStorage {
        private final ObjectStorage delegate;
        private final AtomicBoolean failDelete = new AtomicBoolean();
        private int deleteCalls;

        RealProviderStorage(ObjectStorage delegate) {
            this.delegate = delegate;
        }

        @Override
        public WriteResult put(ObjectWriteRequest request) {
            return delegate.put(request);
        }

        @Override
        public ObjectMetadata head(ObjectKey key) {
            return delegate.head(key);
        }

        @Override
        public StoredObject get(ObjectKey key) {
            return delegate.get(key);
        }

        @Override
        public synchronized DeleteResult delete(ObjectKey key) {
            deleteCalls++;
            if (failDelete.compareAndSet(true, false)) {
                throw new ObjectStorageException("simulated transient provider delete failure");
            }
            return delegate.delete(key);
        }

        @Override
        public void checkAvailability() {
            delegate.checkAvailability();
        }

        void failNextDelete() {
            failDelete.set(true);
        }

        synchronized int deleteCalls() {
            return deleteCalls;
        }

        synchronized void resetDeleteTracking() {
            deleteCalls = 0;
        }
    }
}
