package com.krishnamurti.horizon.file.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.krishnamurti.horizon.HorizonApplication;
import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.ClaimFileCommand;
import com.krishnamurti.horizon.file.api.command.CleanupFileCommand;
import com.krishnamurti.horizon.file.api.command.PrepareFileCommand;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.api.model.FileReference;
import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.file.api.query.ReadFileQuery;
import com.krishnamurti.horizon.file.application.port.DeleteResult;
import com.krishnamurti.horizon.file.application.port.ObjectKey;
import com.krishnamurti.horizon.file.application.port.ObjectMetadata;
import com.krishnamurti.horizon.file.application.port.ObjectStorage;
import com.krishnamurti.horizon.file.application.port.ObjectWriteRequest;
import com.krishnamurti.horizon.file.application.port.StoredObject;
import com.krishnamurti.horizon.file.application.port.WriteResult;
import com.krishnamurti.horizon.file.domain.TransferOutcome;
import com.krishnamurti.horizon.file.infrastructure.FileProperties;
import com.krishnamurti.horizon.file.infrastructure.FileRecoveryMetrics;
import com.krishnamurti.horizon.file.infrastructure.persistence.FileRecoveryPersistence;
import com.krishnamurti.horizon.file.infrastructure.persistence.FileTransferAttemptRepository;
import com.krishnamurti.horizon.file.infrastructure.storage.SeaweedFsTestConfiguration;
import com.krishnamurti.horizon.file.infrastructure.storage.s3.RealProviderFixture;
import java.io.ByteArrayOutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Map;
import java.util.Properties;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.health.actuate.endpoint.HealthEndpoint;
import org.springframework.boot.health.contributor.Status;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/** Proves File records and object bytes survive a real application and provider restart. */
class FileRealRestartIntegrationTest {
    private static final byte[] WEBP = fixture("file/fixtures/static.webp");

    private static final class PutAcknowledgementLossStorage implements ObjectStorage {
        private final ObjectStorage delegate;

        private PutAcknowledgementLossStorage(ObjectStorage delegate) {
            this.delegate = delegate;
        }

        @Override
        public WriteResult put(ObjectWriteRequest request) {
            delegate.put(request);
            throw new IllegalStateException("simulated lost successful PUT acknowledgement");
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
        public DeleteResult delete(ObjectKey key) {
            return delegate.delete(key);
        }

        @Override
        public void checkAvailability() {
            delegate.checkAvailability();
        }
    }

    private static final class DeleteAcknowledgementCrashStorage implements ObjectStorage {
        private final ObjectStorage delegate;

        private DeleteAcknowledgementCrashStorage(ObjectStorage delegate) {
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
        public DeleteResult delete(ObjectKey key) {
            DeleteResult acknowledgement = delegate.delete(key);
            assertThat(acknowledgement).isEqualTo(DeleteResult.ACKNOWLEDGED);
            throw new AssertionError("simulated process loss after real DELETE acknowledgement");
        }

        @Override
        public void checkAvailability() {
            delegate.checkAvailability();
        }
    }

    private static final class LeaseTokenObservingStorage implements ObjectStorage {
        private final ObjectStorage delegate;
        private final JdbcTemplate jdbc;
        private UUID observedToken;

        private LeaseTokenObservingStorage(ObjectStorage delegate, JdbcTemplate jdbc) {
            this.delegate = delegate;
            this.jdbc = jdbc;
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
        public DeleteResult delete(ObjectKey key) {
            observedToken =
                    jdbc.queryForObject(
                            "select cleanup_lease_token from file_transfer_attempt where"
                                    + " object_key=?",
                            UUID.class,
                            key.value());
            return delegate.delete(key);
        }

        @Override
        public void checkAvailability() {
            delegate.checkAvailability();
        }

        private UUID observedToken() {
            return observedToken;
        }
    }

    static final class ShutdownDeleteBarrierStorage implements ObjectStorage {
        private final ObjectStorage delegate;
        private final AtomicInteger deleteCalls = new AtomicInteger();
        private final CountDownLatch deleteEntered = new CountDownLatch(1);
        private final CountDownLatch releaseDelete = new CountDownLatch(1);

        ShutdownDeleteBarrierStorage(ObjectStorage delegate, boolean blockFirstDelete) {
            this.delegate = delegate;
            if (!blockFirstDelete) releaseDelete.countDown();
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
        public DeleteResult delete(ObjectKey key) {
            DeleteResult result = delegate.delete(key);
            if (deleteCalls.incrementAndGet() == 1) {
                deleteEntered.countDown();
                try {
                    if (!releaseDelete.await(10, TimeUnit.SECONDS)) {
                        throw new IllegalStateException("shutdown DELETE barrier timed out");
                    }
                } catch (InterruptedException exception) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(
                            "shutdown DELETE barrier interrupted", exception);
                }
            }
            return result;
        }

        @Override
        public void checkAvailability() {
            delegate.checkAvailability();
        }

        void awaitDelete() throws InterruptedException {
            assertThat(deleteEntered.await(10, TimeUnit.SECONDS)).isTrue();
        }

        void releaseDelete() {
            releaseDelete.countDown();
        }

        void awaitDeleteCount(int count) throws InterruptedException {
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
            while (deleteCalls.get() < count && System.nanoTime() < deadline) {
                Thread.sleep(10);
            }
            assertThat(deleteCalls.get()).isEqualTo(count);
        }

        int deleteCalls() {
            return deleteCalls.get();
        }
    }

    @Test
    void databaseCommitFailureAfterRealPutRecoversAfterRestart() throws Exception {
        Path data = Files.createTempDirectory("horizon-real-put-commit-failure-");
        Path volume = Files.createDirectories(data.resolve("objects"));
        Path staging = Files.createDirectories(data.resolve("staging"));
        GenericContainer<?> seaweed = SeaweedFsTestConfiguration.container(volume);
        FileScope scope = FilePrepareIntegrationTest.scope(98L, "real-put-commit-failure");
        UUID fileId;
        String objectKey;
        try (PostgreSQLContainer database =
                new PostgreSQLContainer(DockerImageName.parse("postgres:17"))) {
            database.start();
            try {
                seaweed.start();
                try (ConfigurableApplicationContext first =
                        start(database, staging, endpoint(seaweed))) {
                    JdbcTemplate jdbc = first.getBean(JdbcTemplate.class);
                    jdbc.update(
                            "insert into users (id, email, password_hash, first_name, last_name,"
                                    + " created_at, updated_at) values (98,"
                                    + " 'real-commit-failure@example.test', 'test-hash', 'Real',"
                                    + " 'CommitFailure', now(), now())");
                    FileService files = first.getBean(FileService.class);
                    TransactionTemplate transaction =
                            new TransactionTemplate(
                                    first.getBean(PlatformTransactionManager.class));
                    var prepared =
                            transaction.execute(
                                    status ->
                                            files.prepare(
                                                    new PrepareFileCommand(
                                                            UUID.randomUUID(),
                                                            scope,
                                                            new FileDescriptor(
                                                                    "commit-failure.webp",
                                                                    "image/webp",
                                                                    WEBP.length,
                                                                    sha256(WEBP)))));
                    fileId = prepared.fileId();
                    installDeferredVerifiedCommitFailure(jdbc);
                    try {
                        assertThatThrownBy(
                                        () ->
                                                files.transfer(
                                                        new com.krishnamurti.horizon.file.api
                                                                .command.TransferFileCommand(
                                                                new FileReference(fileId, scope),
                                                                WEBP.length,
                                                                new java.io.ByteArrayInputStream(
                                                                        WEBP))))
                                .isInstanceOf(org.springframework.dao.DataAccessException.class);
                    } finally {
                        assertThat(
                                        jdbc.queryForObject(
                                                "select is_called from"
                                                        + " file_commit_failure_observed",
                                                Boolean.class))
                                .isTrue();
                        dropDeferredVerifiedCommitFailure(jdbc);
                    }

                    var attempt =
                            first.getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(fileId)
                                    .getFirst();
                    objectKey = attempt.getObjectKey();
                    assertThat(attempt.getOutcome()).isEqualTo(TransferOutcome.PENDING);
                    assertThat(attempt.getWriteSettledAt()).isNull();
                    assertThat(attempt.getCleanupConfirmedAt()).isNull();
                    assertThat(
                                    jdbc.queryForObject(
                                            "select selected_attempt_id from file_metadata where"
                                                    + " id=?",
                                            UUID.class,
                                            fileId))
                            .isNull();
                    try (var object =
                                    first.getBean(ObjectStorage.class)
                                            .get(new ObjectKey(objectKey));
                            ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                        object.content().transferTo(output);
                        assertThat(output.toByteArray()).containsExactly(WEBP);
                    }
                }

                seaweed.stop();
                seaweed.start();
                try (ConfigurableApplicationContext restarted =
                        start(database, staging, endpoint(seaweed))) {
                    JdbcTemplate jdbc = restarted.getBean(JdbcTemplate.class);
                    assertThat(
                                    restarted
                                            .getBean(ObjectStorage.class)
                                            .head(new ObjectKey(objectKey))
                                            .found())
                            .isTrue();
                    try (var object =
                                    restarted
                                            .getBean(ObjectStorage.class)
                                            .get(new ObjectKey(objectKey));
                            ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                        object.content().transferTo(output);
                        assertThat(output.toByteArray()).containsExactly(WEBP);
                    }
                    restarted.getBean(FileRecoveryWorker.class).runCycle();
                    assertThat(
                                    restarted
                                            .getBean(ObjectStorage.class)
                                            .head(new ObjectKey(objectKey))
                                            .found())
                            .isTrue();

                    jdbc.update(
                            "update file_metadata set created_at=now()-interval '2 days',"
                                    + " expires_at=now()-interval '1 day' where id=?",
                            fileId);
                    restarted.getBean(FileRecoveryWorker.class).runCycle();
                    restarted.getBean(FileRecoveryWorker.class).runCycle();
                    var expiredAttempt =
                            restarted
                                    .getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(fileId)
                                    .getFirst();
                    assertThat(expiredAttempt.getOutcome()).isEqualTo(TransferOutcome.UNKNOWN);
                    assertThat(expiredAttempt.getObjectKey()).isEqualTo(objectKey);
                    assertThat(expiredAttempt.getWriteSettledAt()).isNull();
                    assertThat(expiredAttempt.getCleanupConfirmedAt()).isNull();
                    assertThat(expiredAttempt.getNextCleanupAt())
                            .isBetween(
                                    expiredAttempt.getLastCleanupAttemptAt().plusSeconds(3500),
                                    expiredAttempt.getLastCleanupAttemptAt().plusSeconds(3700));
                    assertThat(
                                    jdbc.queryForObject(
                                            "select expiry_recorded_at is not null and purged_at is"
                                                    + " null and selected_attempt_id is null from"
                                                    + " file_metadata where id=?",
                                            Boolean.class,
                                            fileId))
                            .isTrue();
                    assertThat(
                                    restarted
                                            .getBean(ObjectStorage.class)
                                            .head(new ObjectKey(objectKey))
                                            .found())
                            .isFalse();

                    jdbc.update(
                            "update file_transfer_attempt set next_cleanup_at=now()-interval"
                                    + " '1 second' where file_id=?",
                            fileId);
                    restarted.getBean(FileRecoveryWorker.class).runCycle();
                    var revisited =
                            restarted
                                    .getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(fileId)
                                    .getFirst();
                    assertThat(revisited.getObjectKey()).isEqualTo(objectKey);
                    assertThat(revisited.getWriteSettledAt()).isNull();
                    assertThat(revisited.getCleanupConfirmedAt()).isNull();
                    assertThat(revisited.getNextCleanupAt())
                            .isAfter(revisited.getLastCleanupAttemptAt());
                    assertThat(
                                    restarted
                                            .getBean(ObjectStorage.class)
                                            .head(new ObjectKey(objectKey))
                                            .found())
                            .isFalse();
                }
            } finally {
                makeContainerDataRemovable(seaweed);
                if (seaweed.isRunning()) seaweed.stop();
            }
        } finally {
            deleteTree(data);
        }
    }

    @Test
    void unsettledDeleteAckCrashReplaysWithoutConfirmation() throws Exception {
        Path data = Files.createTempDirectory("horizon-unsettled-delete-crash-");
        Path volume = Files.createDirectories(data.resolve("objects"));
        Path staging = Files.createDirectories(data.resolve("staging"));
        GenericContainer<?> seaweed = SeaweedFsTestConfiguration.container(volume);
        FileScope scope = FilePrepareIntegrationTest.scope(98L, "unsettled-delete-crash");
        UUID fileId;
        UUID attemptId;
        UUID firstToken;
        String objectKey;
        try (PostgreSQLContainer database =
                new PostgreSQLContainer(DockerImageName.parse("postgres:17"))) {
            database.start();
            try {
                seaweed.start();
                try (ConfigurableApplicationContext first =
                        start(database, staging, endpoint(seaweed))) {
                    JdbcTemplate jdbc = first.getBean(JdbcTemplate.class);
                    jdbc.update(
                            "insert into users (id, email, password_hash, first_name, last_name,"
                                    + " created_at, updated_at) values (98,"
                                    + " 'unsettled-crash@example.test', 'test-hash', 'Unsettled',"
                                    + " 'Crash', now(), now())");
                    FileService files = first.getBean(FileService.class);
                    TransactionTemplate transaction =
                            new TransactionTemplate(
                                    first.getBean(PlatformTransactionManager.class));
                    var prepared =
                            transaction.execute(
                                    status ->
                                            files.prepare(
                                                    new PrepareFileCommand(
                                                            UUID.randomUUID(),
                                                            scope,
                                                            new FileDescriptor(
                                                                    "unsettled-crash.webp",
                                                                    "image/webp",
                                                                    WEBP.length,
                                                                    sha256(WEBP)))));
                    fileId = prepared.fileId();
                    DefaultFileService lostAckService =
                            new DefaultFileService(
                                    first.getBean(
                                            com.krishnamurti.horizon.file.infrastructure.persistence
                                                    .FileMetadataPersistence.class),
                                    first.getBean(
                                            com.krishnamurti.horizon.file.infrastructure.persistence
                                                    .FileMetadataRepository.class),
                                    first.getBean(FileTransactions.class),
                                    first.getBean(
                                            com.krishnamurti.horizon.file.infrastructure
                                                    .FileProperties.class),
                                    first.getBean(
                                            com.krishnamurti.horizon.file.infrastructure.staging
                                                    .FileStagingService.class),
                                    first.getBean(
                                            com.krishnamurti.horizon.file.infrastructure.validation
                                                    .FileValidationService.class),
                                    new PutAcknowledgementLossStorage(
                                            first.getBean(ObjectStorage.class)),
                                    first.getBean(
                                            com.krishnamurti.horizon.file.infrastructure.FileMetrics
                                                    .class),
                                    first.getBean(RecoveryClock.class));
                    var result =
                            lostAckService.transfer(
                                    new com.krishnamurti.horizon.file.api.command
                                            .TransferFileCommand(
                                            new FileReference(fileId, scope),
                                            WEBP.length,
                                            new java.io.ByteArrayInputStream(WEBP)));
                    assertThat(result.disposition())
                            .isEqualTo(
                                    com.krishnamurti.horizon.file.api.model.TransferDisposition
                                            .OUTCOME_UNKNOWN);
                    var attempt =
                            first.getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(fileId)
                                    .getFirst();
                    attemptId = attempt.getId();
                    objectKey = attempt.getObjectKey();
                    assertThat(attempt.getOutcome()).isEqualTo(TransferOutcome.UNKNOWN);
                    assertThat(attempt.getWriteSettledAt()).isNull();
                    assertThat(
                                    first.getBean(ObjectStorage.class)
                                            .head(new ObjectKey(objectKey))
                                            .found())
                            .isTrue();
                    transaction.executeWithoutResult(
                            status ->
                                    files.requestCleanup(
                                            new CleanupFileCommand(
                                                    new FileReference(fileId, scope))));

                    FileRecoveryWorker crashingWorker =
                            new FileRecoveryWorker(
                                    first.getBean(
                                            com.krishnamurti.horizon.file.infrastructure.persistence
                                                    .FileRecoveryPersistence.class),
                                    first.getBean(FileRecoveryTransactions.class),
                                    new DeleteAcknowledgementCrashStorage(
                                            first.getBean(ObjectStorage.class)),
                                    first.getBean(RecoveryClock.class),
                                    first.getBean(
                                            com.krishnamurti.horizon.file.infrastructure
                                                    .FileProperties.class),
                                    first.getBean(
                                            com.krishnamurti.horizon.file.infrastructure
                                                    .FileRecoveryMetrics.class));
                    assertThatThrownBy(crashingWorker::runCycle)
                            .isInstanceOf(AssertionError.class)
                            .hasMessageContaining("after real DELETE acknowledgement");
                    var afterCrash =
                            first.getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(fileId)
                                    .getFirst();
                    firstToken = afterCrash.getCleanupLeaseToken();
                    assertThat(firstToken).isNotNull();
                    assertThat(afterCrash.getObjectKey()).isEqualTo(objectKey);
                    assertThat(afterCrash.getWriteSettledAt()).isNull();
                    assertThat(afterCrash.getCleanupConfirmedAt()).isNull();
                    assertThat(
                                    first.getBean(ObjectStorage.class)
                                            .head(new ObjectKey(objectKey))
                                            .found())
                            .isFalse();
                }

                seaweed.stop();
                seaweed.start();
                try (ConfigurableApplicationContext restarted =
                        start(database, staging, endpoint(seaweed))) {
                    JdbcTemplate jdbc = restarted.getBean(JdbcTemplate.class);
                    var persisted =
                            restarted
                                    .getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(fileId)
                                    .getFirst();
                    assertThat(persisted.getCleanupLeaseToken()).isEqualTo(firstToken);
                    assertThat(persisted.getObjectKey()).isEqualTo(objectKey);
                    assertThat(persisted.getWriteSettledAt()).isNull();
                    assertThat(persisted.getCleanupConfirmedAt()).isNull();
                    jdbc.update(
                            "update file_transfer_attempt set cleanup_lease_until=now()-interval"
                                    + " '1 second', next_cleanup_at=now()-interval '1 second'"
                                    + " where id=?",
                            attemptId);
                    LeaseTokenObservingStorage replayStorage =
                            new LeaseTokenObservingStorage(
                                    restarted.getBean(ObjectStorage.class), jdbc);
                    new FileRecoveryWorker(
                                    restarted.getBean(FileRecoveryPersistence.class),
                                    restarted.getBean(FileRecoveryTransactions.class),
                                    replayStorage,
                                    restarted.getBean(RecoveryClock.class),
                                    restarted.getBean(FileProperties.class),
                                    restarted.getBean(FileRecoveryMetrics.class))
                            .runCycle();
                    assertThat(replayStorage.observedToken()).isNotNull().isNotEqualTo(firstToken);
                    var replayed =
                            restarted
                                    .getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(fileId)
                                    .getFirst();
                    assertThat(replayed.getCleanupLeaseToken()).isNull();
                    assertThat(replayed.getCleanupAttemptCount()).isEqualTo(2L);
                    assertThat(replayed.getObjectKey()).isEqualTo(objectKey);
                    assertThat(replayed.getWriteSettledAt()).isNull();
                    assertThat(replayed.getCleanupConfirmedAt()).isNull();
                    assertThat(replayed.getNextCleanupAt())
                            .isBetween(
                                    replayed.getLastCleanupAttemptAt().plusSeconds(3500),
                                    replayed.getLastCleanupAttemptAt().plusSeconds(3700));
                    assertThat(
                                    restarted
                                            .getBean(ObjectStorage.class)
                                            .head(new ObjectKey(objectKey))
                                            .found())
                            .isFalse();
                }
            } finally {
                makeContainerDataRemovable(seaweed);
                if (seaweed.isRunning()) seaweed.stop();
            }
        } finally {
            deleteTree(data);
        }
    }

    @Test
    void realApplicationRestartRetainsDatabaseAndObjectVolume() throws Exception {
        Path data = Files.createTempDirectory("horizon-real-file-restart-");
        Path volume = Files.createDirectories(data.resolve("objects"));
        Path staging = Files.createDirectories(data.resolve("staging"));
        UUID idempotency = UUID.randomUUID();
        FileScope scope = FilePrepareIntegrationTest.scope(98L, "real-application-restart");
        UUID completedFile;
        UUID pendingFile;
        String selectedKey;
        String pendingKey;
        UUID interruptedCleanupFile;
        String interruptedCleanupKey;
        UUID unavailableCleanupFile;
        String unavailableCleanupKey;
        GenericContainer<?> seaweed = SeaweedFsTestConfiguration.container(volume);

        try (PostgreSQLContainer database =
                new PostgreSQLContainer(DockerImageName.parse("postgres:17"))) {
            database.start();
            try {
                seaweed.start();
                String endpoint = endpoint(seaweed);
                try (ConfigurableApplicationContext first = start(database, staging, endpoint)) {
                    JdbcTemplate jdbc = first.getBean(JdbcTemplate.class);
                    jdbc.update(
                            "insert into users (id, email, password_hash, first_name, last_name,"
                                + " created_at, updated_at) values (98,"
                                + " 'real-restart@example.test', 'test-hash', 'Real', 'Restart',"
                                + " now(), now())");
                    FileService files = first.getBean(FileService.class);
                    TransactionTemplate transaction =
                            new TransactionTemplate(
                                    first.getBean(PlatformTransactionManager.class));
                    var prepared =
                            transaction.execute(
                                    status ->
                                            files.prepare(
                                                    new PrepareFileCommand(
                                                            idempotency,
                                                            scope,
                                                            new FileDescriptor(
                                                                    "restart.webp",
                                                                    "image/webp",
                                                                    WEBP.length,
                                                                    sha256(WEBP)))));
                    completedFile = prepared.fileId();
                    FileReference completedReference = new FileReference(completedFile, scope);
                    assertThat(
                                    files.transfer(
                                                    new com.krishnamurti.horizon.file.api.command
                                                            .TransferFileCommand(
                                                            completedReference,
                                                            WEBP.length,
                                                            new java.io.ByteArrayInputStream(WEBP)))
                                            .disposition())
                            .isEqualTo(
                                    com.krishnamurti.horizon.file.api.model.TransferDisposition
                                            .VERIFIED);
                    transaction.executeWithoutResult(
                            status -> files.claim(new ClaimFileCommand(completedReference)));
                    var selected =
                            first.getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(completedFile)
                                    .getFirst();
                    assertThat(selected.getOutcome()).isEqualTo(TransferOutcome.VERIFIED);
                    selectedKey = selected.getObjectKey();

                    FileScope pendingScope =
                            FilePrepareIntegrationTest.scope(98L, "real-pending-restart");
                    var pending =
                            transaction.execute(
                                    status ->
                                            files.prepare(
                                                    new PrepareFileCommand(
                                                            UUID.randomUUID(),
                                                            pendingScope,
                                                            new FileDescriptor(
                                                                    "pending.webp",
                                                                    "image/webp",
                                                                    WEBP.length,
                                                                    sha256(WEBP)))));
                    pendingFile = pending.fileId();
                    var registration =
                            first.getBean(FileTransactions.class)
                                    .registerAttempt(new FileReference(pendingFile, pendingScope));
                    pendingKey = registration.key().value();

                    FileScope cleanupScope =
                            FilePrepareIntegrationTest.scope(98L, "real-cleanup-restart");
                    var cleanupPrepared =
                            transaction.execute(
                                    status ->
                                            files.prepare(
                                                    new PrepareFileCommand(
                                                            UUID.randomUUID(),
                                                            cleanupScope,
                                                            new FileDescriptor(
                                                                    "cleanup.webp",
                                                                    "image/webp",
                                                                    WEBP.length,
                                                                    sha256(WEBP)))));
                    interruptedCleanupFile = cleanupPrepared.fileId();
                    FileReference cleanupReference =
                            new FileReference(interruptedCleanupFile, cleanupScope);
                    files.transfer(
                            new com.krishnamurti.horizon.file.api.command.TransferFileCommand(
                                    cleanupReference,
                                    WEBP.length,
                                    new java.io.ByteArrayInputStream(WEBP)));
                    transaction.executeWithoutResult(
                            status ->
                                    files.requestCleanup(new CleanupFileCommand(cleanupReference)));
                    var cleanupAttempt =
                            first.getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(interruptedCleanupFile)
                                    .getFirst();
                    interruptedCleanupKey = cleanupAttempt.getObjectKey();
                    var cleanupClaim =
                            first.getBean(FileRecoveryTransactions.class)
                                    .claimDelete(interruptedCleanupFile, cleanupAttempt.getId())
                                    .orElseThrow();
                    assertThat(cleanupClaim.settledAtClaim()).isTrue();
                    assertThat(first.getBean(ObjectStorage.class).delete(cleanupClaim.key()))
                            .isEqualTo(
                                    com.krishnamurti.horizon.file.application.port.DeleteResult
                                            .ACKNOWLEDGED);

                    FileScope unavailableScope =
                            FilePrepareIntegrationTest.scope(98L, "real-unavailable-restart");
                    var unavailablePrepared =
                            transaction.execute(
                                    status ->
                                            files.prepare(
                                                    new PrepareFileCommand(
                                                            UUID.randomUUID(),
                                                            unavailableScope,
                                                            new FileDescriptor(
                                                                    "unavailable.webp",
                                                                    "image/webp",
                                                                    WEBP.length,
                                                                    sha256(WEBP)))));
                    unavailableCleanupFile = unavailablePrepared.fileId();
                    FileReference unavailableReference =
                            new FileReference(unavailableCleanupFile, unavailableScope);
                    files.transfer(
                            new com.krishnamurti.horizon.file.api.command.TransferFileCommand(
                                    unavailableReference,
                                    WEBP.length,
                                    new java.io.ByteArrayInputStream(WEBP)));
                    transaction.executeWithoutResult(
                            status ->
                                    files.requestCleanup(
                                            new CleanupFileCommand(unavailableReference)));
                    assertThatThrownBy(
                                    () -> files.openRead(new ReadFileQuery(unavailableReference)))
                            .isInstanceOf(FileOperationException.class);
                    var unavailableAttempt =
                            first.getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(unavailableCleanupFile)
                                    .getFirst();
                    unavailableCleanupKey = unavailableAttempt.getObjectKey();
                    assertThat(first.getBean(RealProviderFixture.class).listObjects().contents())
                            .anySatisfy(object -> assertThat(object.key()).isEqualTo(selectedKey));
                    seaweed.stop();
                    first.getBean(FileRecoveryWorker.class).runCycle();
                    var failedDelete =
                            first.getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(unavailableCleanupFile)
                                    .getFirst();
                    assertThat(failedDelete.getConsecutiveCleanupFailures()).isPositive();
                    assertThat(failedDelete.getObjectKey()).isEqualTo(unavailableCleanupKey);
                    assertThat(failedDelete.getCleanupConfirmedAt()).isNull();
                }

                if (seaweed.isRunning()) seaweed.stop();
                seaweed.start();
                try (ConfigurableApplicationContext restarted =
                        start(database, staging, endpoint(seaweed))) {
                    HealthEndpoint health = restarted.getBean(HealthEndpoint.class);
                    assertThat(health.healthForPath("readiness").getStatus()).isEqualTo(Status.UP);
                    assertThat(health.healthForPath("liveness").getStatus()).isEqualTo(Status.UP);
                    FileReference completedReference = new FileReference(completedFile, scope);
                    try (var content =
                                    restarted
                                            .getBean(FileService.class)
                                            .openRead(new ReadFileQuery(completedReference));
                            ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                        content.stream().transferTo(output);
                        assertThat(output.toByteArray()).containsExactly(WEBP);
                    }
                    var attempts =
                            restarted
                                    .getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(pendingFile);
                    assertThat(attempts)
                            .singleElement()
                            .satisfies(
                                    attempt -> {
                                        assertThat(attempt.getOutcome())
                                                .isEqualTo(TransferOutcome.PENDING);
                                        assertThat(attempt.getObjectKey()).isEqualTo(pendingKey);
                                        assertThat(attempt.getWriteSettledAt()).isNull();
                                    });
                    assertThat(
                                    restarted
                                            .getBean(RealProviderFixture.class)
                                            .storage()
                                            .head(
                                                    new com.krishnamurti.horizon.file.application
                                                            .port.ObjectKey(selectedKey))
                                            .found())
                            .isTrue();

                    JdbcTemplate restartedJdbc = restarted.getBean(JdbcTemplate.class);
                    restartedJdbc.update(
                            "update file_transfer_attempt set cleanup_lease_until=now()-interval"
                                    + " '1 second' where file_id=?",
                            interruptedCleanupFile);
                    restartedJdbc.update(
                            "update file_transfer_attempt set next_cleanup_at=now()-interval"
                                    + " '1 second' where file_id=?",
                            unavailableCleanupFile);
                    restarted.getBean(FileRecoveryWorker.class).runCycle();
                    var restartedMetrics =
                            restarted.getBean(io.micrometer.core.instrument.MeterRegistry.class);
                    assertThat(
                                    restartedMetrics
                                            .get("horizon.file.recovery.unresolved")
                                            .gauge()
                                            .value())
                            .isEqualTo(1);
                    assertThat(
                                    restartedMetrics
                                            .get(
                                                    "horizon.file.recovery.oldest.unresolved.age.seconds")
                                            .gauge()
                                            .value())
                            .isPositive();
                    var recoveredAttempt =
                            restarted
                                    .getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(interruptedCleanupFile)
                                    .getFirst();
                    assertThat(recoveredAttempt.getCleanupConfirmedAt()).isNotNull();
                    assertThat(recoveredAttempt.getObjectKey()).isNull();
                    assertThat(
                                    restarted
                                            .getBean(ObjectStorage.class)
                                            .head(new ObjectKey(interruptedCleanupKey))
                                            .found())
                            .isFalse();
                    var recoveredUnavailable =
                            restarted
                                    .getBean(FileTransferAttemptRepository.class)
                                    .findAllByFileIdOrderByCreatedAtAsc(unavailableCleanupFile)
                                    .getFirst();
                    assertThat(recoveredUnavailable.getCleanupConfirmedAt()).isNotNull();
                    assertThat(recoveredUnavailable.getObjectKey()).isNull();
                    assertThat(
                                    restarted
                                            .getBean(ObjectStorage.class)
                                            .head(new ObjectKey(unavailableCleanupKey))
                                            .found())
                            .isFalse();

                    seaweed.stop();
                    assertThat(health.healthForPath("readiness").getStatus())
                            .isEqualTo(Status.DOWN);
                    assertThat(health.healthForPath("liveness").getStatus()).isEqualTo(Status.UP);
                }
            } finally {
                makeContainerDataRemovable(seaweed);
                if (seaweed.isRunning()) seaweed.stop();
            }
        } finally {
            deleteTree(data);
        }
    }

    private static ConfigurableApplicationContext start(
            PostgreSQLContainer database, Path staging, String endpoint) {
        Properties properties = new Properties();
        properties.put("horizon.file.recovery.enabled", "false");
        properties.putAll(
                Map.of(
                        "spring.datasource.url",
                        database.getJdbcUrl(),
                        "spring.datasource.username",
                        database.getUsername(),
                        "spring.datasource.password",
                        database.getPassword(),
                        "spring.main.banner-mode",
                        "off",
                        "horizon.file.staging.directory",
                        staging.toString(),
                        "horizon.file.storage.s3.endpoint",
                        endpoint,
                        "horizon.file.storage.s3.bucket",
                        SeaweedFsTestConfiguration.BUCKET,
                        "horizon.file.storage.s3.path-style-access",
                        "true",
                        "test.file.storage.endpoint",
                        endpoint));
        return new SpringApplicationBuilder(
                        HorizonApplication.class, RealProviderStorageConfiguration.class)
                .web(WebApplicationType.NONE)
                .properties(properties)
                .run();
    }

    private static String endpoint(GenericContainer<?> seaweed) {
        return "http://" + seaweed.getHost() + ":" + seaweed.getMappedPort(8333);
    }

    private static void installDeferredVerifiedCommitFailure(JdbcTemplate jdbc) {
        jdbc.execute("CREATE SEQUENCE file_commit_failure_observed");
        jdbc.execute(
                "CREATE FUNCTION fail_verified_file_attempt_at_commit() RETURNS trigger"
                        + " LANGUAGE plpgsql AS $$ BEGIN IF NEW.outcome='VERIFIED' AND"
                        + " NEW.write_settled_at IS NOT NULL THEN PERFORM"
                        + " nextval('file_commit_failure_observed'); RAISE EXCEPTION"
                        + " 'forced deferred File commit failure'; END IF; RETURN NEW; END $$");
        jdbc.execute(
                "CREATE CONSTRAINT TRIGGER fail_verified_file_attempt_commit AFTER UPDATE ON"
                        + " file_transfer_attempt DEFERRABLE INITIALLY DEFERRED FOR EACH ROW"
                        + " EXECUTE FUNCTION fail_verified_file_attempt_at_commit()");
    }

    private static void dropDeferredVerifiedCommitFailure(JdbcTemplate jdbc) {
        jdbc.execute(
                "DROP TRIGGER IF EXISTS fail_verified_file_attempt_commit ON"
                        + " file_transfer_attempt");
        jdbc.execute("DROP FUNCTION IF EXISTS fail_verified_file_attempt_at_commit()");
        jdbc.execute("DROP SEQUENCE IF EXISTS file_commit_failure_observed");
    }

    private static byte[] fixture(String resource) {
        try (var input =
                FileRealRestartIntegrationTest.class
                        .getClassLoader()
                        .getResourceAsStream(resource)) {
            if (input == null) throw new IllegalStateException("Missing fixture " + resource);
            return input.readAllBytes();
        } catch (java.io.IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        }
    }

    private static String sha256(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (java.security.NoSuchAlgorithmException exception) {
            throw new IllegalStateException(exception);
        }
    }

    static void deleteTree(Path root) throws java.io.IOException {
        if (!Files.exists(root)) return;
        try (var paths = Files.walk(root)) {
            for (Path path : paths.sorted(java.util.Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(path);
            }
        }
    }

    static void makeContainerDataRemovable(GenericContainer<?> container) {
        try {
            if (!container.isRunning()) container.start();
            var result = container.execInContainer("sh", "-c", "chmod -R a+rwX /data");
            if (result.getExitCode() != 0) {
                throw new IllegalStateException(
                        "Could not make temporary SeaweedFS data removable: " + result.getStderr());
            }
        } catch (java.io.IOException exception) {
            throw new java.io.UncheckedIOException(exception);
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(
                    "Interrupted while preparing SeaweedFS cleanup", exception);
        }
    }

    @TestConfiguration(proxyBeanMethods = false)
    static class RealProviderStorageConfiguration {
        @Bean(destroyMethod = "close")
        RealProviderFixture restartRealProvider(Environment environment) {
            return RealProviderFixture.connect(
                    java.net.URI.create(
                            environment.getRequiredProperty("test.file.storage.endpoint")),
                    SeaweedFsTestConfiguration.BUCKET,
                    SeaweedFsTestConfiguration.ACCESS_KEY,
                    SeaweedFsTestConfiguration.SECRET_KEY);
        }

        @Bean
        @Primary
        ObjectStorage restartObjectStorage(
                RealProviderFixture restartRealProvider,
                ObjectProvider<ShutdownDeleteBarrierStorage> shutdownBarrier) {
            ShutdownDeleteBarrierStorage barrier = shutdownBarrier.getIfAvailable();
            return barrier == null ? restartRealProvider.storage() : barrier;
        }

        @Bean
        @ConditionalOnProperty(
                name = "test.file.storage.shutdown-delete-barrier",
                havingValue = "true")
        ShutdownDeleteBarrierStorage shutdownDeleteBarrierStorage(
                RealProviderFixture restartRealProvider, Environment environment) {
            return new ShutdownDeleteBarrierStorage(
                    restartRealProvider.storage(),
                    environment.getProperty(
                            "test.file.storage.block-first-delete", Boolean.class, false));
        }
    }
}
