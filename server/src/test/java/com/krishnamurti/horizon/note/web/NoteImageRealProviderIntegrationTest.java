package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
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
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

@Testcontainers
@org.springframework.boot.test.context.SpringBootTest
@org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
@Import({
    FileApplicationTestConfiguration.class,
    NoteImageRealProviderIntegrationTest.RealProviderTestConfiguration.class
})
class NoteImageRealProviderIntegrationTest {

    private static final String PASSWORD = "Password123!";
    private static final byte[] VALID_WEBP = fixture("/file/fixtures/static.webp");
    private static final Path TEMP_ROOT = createTempDirectory("horizon-note-images-");
    private static final Path SEAWEED_DATA = createTempDirectory(TEMP_ROOT, "seaweed-");
    private static final Path STAGING_DATA = createTempDirectory(TEMP_ROOT, "staging-");

    @Container
    private static final GenericContainer<?> SEAWEED =
            SeaweedFsTestConfiguration.container(SEAWEED_DATA);

    @Autowired private MockMvc mockMvc;
    private final ObjectMapper objectMapper = new ObjectMapper();
    @Autowired private UserCommandService userCommandService;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private RealProviderFixture provider;
    @Autowired private RecoverableProviderStorage storage;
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
        storage.reset();
    }

    @Test
    void inlineImageUsesSeaweedForOriginalAndEphemeralThumbnailUntilFinalOccurrenceRemoval()
            throws Exception {
        assertThat(provider.listObjects().contents()).isEmpty();
        long noteId = createNote();
        String fileId = prepareAndTransfer(noteId, "provider-proof.webp");
        Map<String, Object> single = document(image(fileId, "Provider proof"));
        MvcResult finalized =
                mockMvc.perform(finalizeRequest(noteId, fileId, 0, single))
                        .andExpect(status().isOk())
                        .andReturn();
        assertThat(
                        JsonPath.<Integer>read(
                                finalized.getResponse().getContentAsString(), "$.note.imageCount"))
                .isEqualTo(1);
        assertThat(
                        JsonPath.<Integer>read(
                                finalized.getResponse().getContentAsString(), "$.note.version"))
                .isEqualTo(1);
        assertThat(provider.listObjects().contents()).hasSize(1);

        MvcResult archived =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/archive", noteId)
                                        .cookie(ownerCookie)
                                        .header("X-Expected-Version", 1))
                        .andExpect(status().isOk())
                        .andReturn();
        String archivedAt =
                JsonPath.read(archived.getResponse().getContentAsString(), "$.archivedAt");
        assertThat(archivedAt).isNotBlank();
        String persistedArchivedAt =
                JsonPath.read(
                        mockMvc.perform(get("/api/v1/notes/{id}", noteId).cookie(ownerCookie))
                                .andExpect(status().isOk())
                                .andReturn()
                                .getResponse()
                                .getContentAsString(),
                        "$.archivedAt");

        MvcResult original =
                mockMvc.perform(imageRead(noteId, fileId, "content"))
                        .andExpect(status().isOk())
                        .andReturn();
        assertThat(original.getResponse().getContentAsByteArray()).containsExactly(VALID_WEBP);
        assertThat(original.getResponse().getContentType()).isEqualTo("image/webp");
        assertThat(original.getResponse().getHeader("Cache-Control")).contains("no-store");

        MvcResult thumbnail =
                mockMvc.perform(imageRead(noteId, fileId, "thumbnail"))
                        .andExpect(status().isOk())
                        .andReturn();
        assertThat(thumbnail.getResponse().getContentType()).isEqualTo("image/png");
        BufferedImage decoded =
                ImageIO.read(
                        new ByteArrayInputStream(thumbnail.getResponse().getContentAsByteArray()));
        assertThat(decoded).isNotNull();
        assertThat(decoded.getWidth()).isLessThanOrEqualTo(480);
        assertThat(decoded.getHeight()).isLessThanOrEqualTo(360);
        assertThat(provider.listObjects().contents()).hasSize(1);
        assertThat(storage.putCount()).isEqualTo(1);

        Map<String, Object> duplicate =
                document(image(fileId, "Provider proof"), image(fileId, "Copy"));
        mockMvc.perform(
                        patch("/api/v1/notes/{id}", noteId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(
                                        objectMapper.writeValueAsString(
                                                Map.of(
                                                        "expectedVersion",
                                                        2,
                                                        "content",
                                                        duplicate))))
                .andExpect(status().isOk());

        mockMvc.perform(imageRead(noteId, fileId, "content")).andExpect(status().isOk());
        MvcResult trashed =
                mockMvc.perform(
                                delete("/api/v1/notes/{id}", noteId)
                                        .cookie(ownerCookie)
                                        .header("X-Expected-Version", 3))
                        .andExpect(status().isOk())
                        .andReturn();
        assertThat(JsonPath.<Integer>read(trashed.getResponse().getContentAsString(), "$.version"))
                .isEqualTo(4);
        mockMvc.perform(imageRead(noteId, fileId, "content")).andExpect(status().isNotFound());
        assertThat(provider.listObjects().contents()).hasSize(1);

        MvcResult restored =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/restore-deleted", noteId)
                                        .cookie(ownerCookie)
                                        .header("X-Expected-Version", 4))
                        .andExpect(status().isOk())
                        .andReturn();
        assertThat(
                        java.time.OffsetDateTime.parse(
                                        JsonPath.<String>read(
                                                restored.getResponse().getContentAsString(),
                                                "$.archivedAt"))
                                .truncatedTo(java.time.temporal.ChronoUnit.MICROS))
                .isEqualTo(
                        java.time.OffsetDateTime.parse(persistedArchivedAt)
                                .truncatedTo(java.time.temporal.ChronoUnit.MICROS));
        assertThat(
                        JsonPath.<Integer>read(
                                restored.getResponse().getContentAsString(), "$.imageCount"))
                .isEqualTo(2);
        assertThat(
                        JsonPath.<String>read(
                                restored.getResponse().getContentAsString(),
                                "$.content.content[0].attrs.fileId"))
                .isEqualTo(fileId);
        assertThat(
                        JsonPath.<String>read(
                                restored.getResponse().getContentAsString(),
                                "$.content.content[1].attrs.fileId"))
                .isEqualTo(fileId);
        mockMvc.perform(imageRead(noteId, fileId, "content")).andExpect(status().isOk());

        MvcResult firstRemoval =
                mockMvc.perform(removeRequest(noteId, 5, single))
                        .andExpect(status().isOk())
                        .andReturn();
        assertThat(
                        JsonPath.<Integer>read(
                                firstRemoval.getResponse().getContentAsString(),
                                "$.note.imageCount"))
                .isEqualTo(1);
        assertThat(
                        mockMvc.perform(imageRead(noteId, fileId, "content"))
                                .andReturn()
                                .getResponse()
                                .getStatus())
                .isEqualTo(200);
        assertThat(provider.listObjects().contents()).hasSize(1);

        MvcResult finalRemoval =
                mockMvc.perform(removeRequest(noteId, 6, document()))
                        .andExpect(status().isOk())
                        .andReturn();
        assertThat(
                        JsonPath.<Integer>read(
                                finalRemoval.getResponse().getContentAsString(),
                                "$.note.imageCount"))
                .isZero();
        mockMvc.perform(imageRead(noteId, fileId, "content")).andExpect(status().isNotFound());
        assertThat(provider.listObjects().contents()).hasSize(1);

        storage.failNextDelete();
        makeCleanupDue(fileId);
        recoveryWorker.runCycle();
        assertThat(provider.listObjects().contents()).hasSize(1);

        makeCleanupDue(fileId);
        recoveryWorker.runCycle();
        assertThat(provider.listObjects().contents()).isEmpty();
        assertThat(storage.deleteCalls()).isEqualTo(2);
        assertThat(
                        jdbc.queryForObject(
                                "SELECT cleanup_confirmed_at IS NOT NULL FROM file_transfer_attempt"
                                        + " WHERE file_id = ?::uuid",
                                Boolean.class,
                                fileId))
                .isTrue();
    }

    private long createNote() throws Exception {
        MvcResult created =
                mockMvc.perform(
                                post("/api/v1/notes")
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", UUID.randomUUID().toString())
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(
                                                "{\"title\":\"Seaweed image"
                                                        + " note\",\"content\":null,\"tags\":[]}"))
                        .andExpect(status().isCreated())
                        .andReturn();
        return jsonLong(created.getResponse().getContentAsString(), "$.id");
    }

    private String prepareAndTransfer(long noteId, String filename) throws Exception {
        String idempotencyKey = UUID.randomUUID().toString();
        String descriptor =
                objectMapper.writeValueAsString(
                        Map.of(
                                "originalFilename",
                                filename,
                                "declaredContentType",
                                "image/webp",
                                "expectedSize",
                                VALID_WEBP.length,
                                "expectedSha256",
                                sha256(VALID_WEBP)));
        MvcResult prepared =
                mockMvc.perform(
                                post("/api/v1/notes/{id}/images/prepare", noteId)
                                        .cookie(ownerCookie)
                                        .header("Idempotency-Key", idempotencyKey)
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(descriptor))
                        .andExpect(status().isOk())
                        .andReturn();
        String fileId = JsonPath.read(prepared.getResponse().getContentAsString(), "$.fileId");
        mockMvc.perform(
                        put("/api/v1/notes/{id}/images/{fileId}/content", noteId, fileId)
                                .cookie(ownerCookie)
                                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                                .content(VALID_WEBP))
                .andExpect(status().isOk());
        return fileId;
    }

    private MockHttpServletRequestBuilder finalizeRequest(
            long noteId, String fileId, long version, Map<String, Object> content)
            throws Exception {
        return post("/api/v1/notes/{id}/images/{fileId}/finalize", noteId, fileId)
                .cookie(ownerCookie)
                .header("Idempotency-Key", UUID.randomUUID().toString())
                .header("X-Expected-Version", version)
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(Map.of("content", content)));
    }

    private MockHttpServletRequestBuilder removeRequest(
            long noteId, long version, Map<String, Object> content) throws Exception {
        return post("/api/v1/notes/{id}/images/remove", noteId)
                .cookie(ownerCookie)
                .header("Idempotency-Key", UUID.randomUUID().toString())
                .header("X-Expected-Version", version)
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(Map.of("content", content)));
    }

    private MockHttpServletRequestBuilder imageRead(long noteId, String fileId, String variant) {
        return get("/api/v1/notes/{id}/images/{fileId}/{variant}", noteId, fileId, variant)
                .cookie(ownerCookie);
    }

    private Cookie login(String email) throws Exception {
        MvcResult result =
                mockMvc.perform(
                                post("/api/v1/auth/login")
                                        .contentType(MediaType.APPLICATION_JSON)
                                        .content(
                                                objectMapper.writeValueAsString(
                                                        Map.of(
                                                                "email",
                                                                email,
                                                                "password",
                                                                PASSWORD))))
                        .andExpect(status().isOk())
                        .andReturn();
        return result.getResponse().getCookie("SESSION");
    }

    private void makeCleanupDue(String fileId) {
        jdbc.update(
                "UPDATE file_transfer_attempt SET next_cleanup_at = clock_timestamp() -"
                        + " interval '1 second' WHERE file_id = ?::uuid",
                fileId);
    }

    private static Map<String, Object> document(Map<String, Object>... images) {
        return Map.of("type", "doc", "content", List.of(images));
    }

    private static Map<String, Object> image(String fileId, String alt) {
        return Map.of("type", "image", "attrs", Map.of("fileId", fileId, "alt", alt));
    }

    private static long jsonLong(String json, String path) {
        return ((Number) JsonPath.read(json, path)).longValue();
    }

    private static String sha256(byte[] content) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(content));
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
                NoteImageRealProviderIntegrationTest.class.getResourceAsStream(name)) {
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
        PostgreSQLContainer<?> postgresContainer() {
            return new PostgreSQLContainer<>(DockerImageName.parse("postgres:17"))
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
        RecoverableProviderStorage realProviderStorage(RealProviderFixture seaweedProvider) {
            return new RecoverableProviderStorage(seaweedProvider.storage());
        }
    }

    static final class RecoverableProviderStorage implements ObjectStorage {
        private final ObjectStorage delegate;
        private final AtomicBoolean failDelete = new AtomicBoolean();
        private int deleteCalls;
        private int putCount;

        RecoverableProviderStorage(ObjectStorage delegate) {
            this.delegate = delegate;
        }

        @Override
        public synchronized WriteResult put(ObjectWriteRequest request) {
            putCount++;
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

        synchronized int putCount() {
            return putCount;
        }

        synchronized void reset() {
            deleteCalls = 0;
            putCount = 0;
        }
    }
}
