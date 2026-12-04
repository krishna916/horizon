package com.krishnamurti.horizon.file.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.krishnamurti.horizon.HorizonApplication;
import com.krishnamurti.horizon.TestcontainersConfiguration;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.command.PrepareFileCommand;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import com.krishnamurti.horizon.file.api.model.FileReference;
import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.file.api.model.FileSnapshot;
import com.krishnamurti.horizon.file.infrastructure.persistence.FileRecoveryPersistence;
import com.krishnamurti.horizon.file.infrastructure.storage.SeaweedFsTestConfiguration;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Properties;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationListener;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Import;
import org.springframework.context.event.ContextClosedEvent;
import org.springframework.core.Ordered;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

@SpringBootTest(
        properties = {
            "horizon.file.recovery.enabled=true",
            "horizon.file.recovery.poll-interval=100ms"
        })
@Import({TestcontainersConfiguration.class, FileApplicationTestConfiguration.class})
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class FileRecoveryShutdownIntegrationTest {
    @Autowired private ConfigurableApplicationContext context;
    @Autowired private FileRecoveryWorker worker;
    @Autowired private TestFileOwner owner;
    @Autowired private FileTransactions transfers;
    @Autowired private RecordingObjectStorage storage;
    @Autowired private JdbcTemplate jdbc;

    @Test
    void contextClosedEventDuringDeleteStopsFurtherCandidateAdmission() throws Exception {
        FilePrepareIntegrationTest.ensureUsers(jdbc);
        jdbc.update("UPDATE file_metadata SET claimed_at=NULL, selected_attempt_id=NULL");
        jdbc.update("DELETE FROM file_transfer_attempt");
        jdbc.update("DELETE FROM file_metadata");
        storage.reset();
        var scope = new FileScope(71L, "shutdown", "a".repeat(64));
        var first = pendingAttempt(scope, "first.txt");
        var second = pendingAttempt(scope, "second.txt");
        jdbc.update(
                "UPDATE file_transfer_attempt SET cleanup_requested_at=now(),next_cleanup_at="
                        + "case when id=? then now()-interval '1 second' else now() end WHERE"
                        + " id IN (?,?)",
                first.attemptId(),
                first.attemptId(),
                second.attemptId());

        CountDownLatch deleteEntered = new CountDownLatch(1);
        CountDownLatch releaseDelete = new CountDownLatch(1);
        CountDownLatch closedEvent = new CountDownLatch(1);
        AtomicInteger deletes = new AtomicInteger();
        storage.deleteHook(
                key -> {
                    if (deletes.incrementAndGet() == 1) {
                        deleteEntered.countDown();
                        try {
                            if (!releaseDelete.await(10, TimeUnit.SECONDS))
                                throw new IllegalStateException("test DELETE barrier timed out");
                        } catch (InterruptedException exception) {
                            Thread.currentThread().interrupt();
                            throw new IllegalStateException(exception);
                        }
                    }
                });
        class CloseListener implements ApplicationListener<ContextClosedEvent>, Ordered {
            @Override
            public int getOrder() {
                return Ordered.LOWEST_PRECEDENCE;
            }

            @Override
            public void onApplicationEvent(ContextClosedEvent event) {
                if (event.getApplicationContext().equals(context)) closedEvent.countDown();
            }
        }
        context.addApplicationListener(new CloseListener());

        assertThat(deleteEntered.await(10, TimeUnit.SECONDS)).isTrue();
        Boolean secondLeaseWasUnchanged;
        try {
            context.publishEvent(new ContextClosedEvent(context));
            assertThat(closedEvent.await(10, TimeUnit.SECONDS)).isTrue();
            assertThat(worker.isAcceptingWork()).isFalse();
            secondLeaseWasUnchanged =
                    jdbc.queryForObject(
                            "SELECT cleanup_lease_token IS NULL FROM file_transfer_attempt"
                                    + " WHERE id=?",
                            Boolean.class,
                            second.attemptId());
        } finally {
            releaseDelete.countDown();
        }

        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (worker.isAcceptingWork() && System.nanoTime() < deadline) Thread.sleep(10);
        Thread.sleep(250);

        assertThat(deletes.get()).isEqualTo(1);
        assertThat(storage.deleteCount()).isEqualTo(1);
        assertThat(secondLeaseWasUnchanged).isTrue();
        assertThat(worker.isAcceptingWork()).isFalse();
    }

    @Test
    void actualContextCloseDuringDeleteStopsAdmissionAndRestartResumes() throws Exception {
        Path data = Files.createTempDirectory("horizon-owned-shutdown-restart-");
        Path volume = Files.createDirectories(data.resolve("objects"));
        Path staging = Files.createDirectories(data.resolve("staging"));
        GenericContainer<?> seaweed = SeaweedFsTestConfiguration.container(volume);
        try (PostgreSQLContainer database =
                new PostgreSQLContainer(DockerImageName.parse("postgres:17"))) {
            database.start();
            try {
                seaweed.start();
                String endpoint = "http://" + seaweed.getHost() + ":" + seaweed.getMappedPort(8333);
                ConfigurableApplicationContext first =
                        startOwnedContext(database, staging, endpoint, true);
                assertThat(
                                first.getEnvironment()
                                        .getProperty(
                                                "horizon.file.recovery.enabled",
                                                Boolean.class,
                                                false))
                        .isTrue();
                assertThat(first.containsBean("scheduledRecovery")).isTrue();
                UUID firstAttempt;
                UUID secondAttempt;
                String firstKey;
                String secondKey;
                var firstBarrier =
                        first.getBean(
                                FileRealRestartIntegrationTest.ShutdownDeleteBarrierStorage.class);
                try {
                    JdbcTemplate firstJdbc = first.getBean(JdbcTemplate.class);
                    firstJdbc.update(
                            "insert into users (id, email, password_hash, first_name, last_name,"
                                    + " created_at, updated_at) values (72,"
                                    + " 'shutdown-real@example.test', 'test-hash', 'Shutdown',"
                                    + " 'Real', now(), now())");
                    FileScope scope = FilePrepareIntegrationTest.scope(72L, "actual-context-close");
                    var firstRegistration = createCleanupAttempt(first, scope, "first.txt");
                    var secondRegistration = createCleanupAttempt(first, scope, "second.txt");
                    firstAttempt = firstRegistration.attemptId();
                    secondAttempt = secondRegistration.attemptId();
                    firstKey = firstRegistration.key();
                    secondKey = secondRegistration.key();
                    new TransactionTemplate(first.getBean(PlatformTransactionManager.class))
                            .executeWithoutResult(
                                    status -> {
                                        first.getBean(FileService.class)
                                                .requestCleanup(
                                                        new com.krishnamurti.horizon.file.api
                                                                .command.CleanupFileCommand(
                                                                new FileReference(
                                                                        firstRegistration.fileId(),
                                                                        scope)));
                                        first.getBean(FileService.class)
                                                .requestCleanup(
                                                        new com.krishnamurti.horizon.file.api
                                                                .command.CleanupFileCommand(
                                                                new FileReference(
                                                                        secondRegistration.fileId(),
                                                                        scope)));
                                    });

                    assertThat(
                                    first.getBean(FileRecoveryPersistence.class)
                                            .findCandidates(
                                                    FileRecoveryPersistence.WorkKind.DELETE_ATTEMPT,
                                                    first.getBean(RecoveryClock.class).now(),
                                                    25))
                            .hasSize(2);
                    FileRecoveryWorker firstWorker = first.getBean(FileRecoveryWorker.class);
                    firstBarrier.awaitDelete();
                    assertThat(
                                    firstJdbc.queryForObject(
                                            "select cleanup_lease_token is not null and"
                                                    + " cleanup_attempt_count=1 from"
                                                    + " file_transfer_attempt where id=?",
                                            Boolean.class,
                                            firstAttempt))
                            .isTrue();
                    assertThat(
                                    firstJdbc.queryForObject(
                                            "select cleanup_lease_token is null and"
                                                    + " cleanup_attempt_count=0 and object_key=?"
                                                    + " from file_transfer_attempt where id=?",
                                            Boolean.class,
                                            secondKey,
                                            secondAttempt))
                            .isTrue();

                    CountDownLatch contextClosed = new CountDownLatch(1);
                    first.addApplicationListener(
                            (org.springframework.context.ApplicationListener<ContextClosedEvent>)
                                    event -> {
                                        if (event.getApplicationContext().equals(first)) {
                                            contextClosed.countDown();
                                        }
                                    });
                    var closeExecutor = Executors.newSingleThreadExecutor();
                    var closing = closeExecutor.submit(first::close);
                    try {
                        assertThat(contextClosed.await(10, TimeUnit.SECONDS)).isTrue();
                        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
                        while (firstWorker.isAcceptingWork() && System.nanoTime() < deadline) {
                            Thread.sleep(10);
                        }
                        assertThat(firstWorker.isAcceptingWork()).isFalse();
                    } finally {
                        firstBarrier.releaseDelete();
                    }
                    closing.get(10, TimeUnit.SECONDS);
                    closeExecutor.shutdownNow();

                    JdbcTemplate independentJdbc = jdbc(database);
                    assertThat(
                                    independentJdbc.queryForObject(
                                            "select cleanup_attempt_count=1 and object_key=? and"
                                                    + " cleanup_confirmed_at is null from"
                                                    + " file_transfer_attempt where id=?",
                                            Boolean.class,
                                            firstKey,
                                            firstAttempt))
                            .isTrue();
                    assertThat(
                                    independentJdbc.queryForObject(
                                            "select cleanup_attempt_count=0 and cleanup_lease_token"
                                                    + " is null and object_key=? from"
                                                    + " file_transfer_attempt where id=?",
                                            Boolean.class,
                                            secondKey,
                                            secondAttempt))
                            .isTrue();
                    assertThat(firstBarrier.deleteCalls()).isEqualTo(1);

                    try (ConfigurableApplicationContext restarted =
                            startOwnedContext(database, staging, endpoint, false)) {
                        var resumedBarrier =
                                restarted.getBean(
                                        FileRealRestartIntegrationTest.ShutdownDeleteBarrierStorage
                                                .class);
                        resumedBarrier.awaitDeleteCount(1);
                        JdbcTemplate restartedJdbc = restarted.getBean(JdbcTemplate.class);
                        awaitTrue(
                                () ->
                                        Boolean.TRUE.equals(
                                                restartedJdbc.queryForObject(
                                                        "select cleanup_attempt_count=1 and"
                                                            + " cleanup_lease_token is null and"
                                                            + " object_key=? from"
                                                            + " file_transfer_attempt where id=?",
                                                        Boolean.class,
                                                        secondKey,
                                                        secondAttempt)));
                        assertThat(
                                        restartedJdbc.queryForObject(
                                                "select cleanup_attempt_count=1 and"
                                                        + " cleanup_lease_token is null and"
                                                        + " object_key=? from file_transfer_attempt"
                                                        + " where id=?",
                                                Boolean.class,
                                                secondKey,
                                                secondAttempt))
                                .isTrue();
                        assertThat(
                                        restartedJdbc.queryForObject(
                                                "select cleanup_confirmed_at is null and"
                                                        + " write_settled_at is null from"
                                                        + " file_transfer_attempt where id=?",
                                                Boolean.class,
                                                secondAttempt))
                                .isTrue();
                        assertThat(resumedBarrier.deleteCalls()).isEqualTo(1);
                    }
                } finally {
                    firstBarrier.releaseDelete();
                    if (first.isActive()) first.close();
                }
            } finally {
                FileRealRestartIntegrationTest.makeContainerDataRemovable(seaweed);
                if (seaweed.isRunning()) seaweed.stop();
            }
        } finally {
            FileRealRestartIntegrationTest.deleteTree(data);
        }
    }

    private static ConfigurableApplicationContext startOwnedContext(
            PostgreSQLContainer database, Path staging, String endpoint, boolean blockFirstDelete) {
        Properties properties = new Properties();
        properties.put("horizon.file.recovery.enabled", "true");
        properties.put("horizon.file.recovery.poll-interval", "100ms");
        properties.put("horizon.file.recovery.batch-size", "25");
        properties.put("spring.datasource.url", database.getJdbcUrl());
        properties.put("spring.datasource.username", database.getUsername());
        properties.put("spring.datasource.password", database.getPassword());
        properties.put("spring.main.banner-mode", "off");
        properties.put("horizon.file.staging.directory", staging.toString());
        properties.put("horizon.file.storage.s3.endpoint", endpoint);
        properties.put("horizon.file.storage.s3.bucket", SeaweedFsTestConfiguration.BUCKET);
        properties.put("horizon.file.storage.s3.path-style-access", "true");
        properties.put("test.file.storage.endpoint", endpoint);
        properties.put("test.file.storage.shutdown-delete-barrier", "true");
        properties.put("test.file.storage.block-first-delete", Boolean.toString(blockFirstDelete));
        return new SpringApplicationBuilder(
                        HorizonApplication.class,
                        FileRealRestartIntegrationTest.RealProviderStorageConfiguration.class)
                .web(WebApplicationType.NONE)
                .properties(properties)
                .run("--horizon.file.recovery.enabled=true");
    }

    private static Registration createCleanupAttempt(
            ConfigurableApplicationContext context, FileScope scope, String name) {
        FileService files = context.getBean(FileService.class);
        TransactionTemplate transaction =
                new TransactionTemplate(context.getBean(PlatformTransactionManager.class));
        FileSnapshot prepared =
                transaction.execute(
                        status ->
                                files.prepare(
                                        new PrepareFileCommand(
                                                UUID.randomUUID(),
                                                scope,
                                                new FileDescriptor(
                                                        name, "text/plain", 1, "b".repeat(64)))));
        FileTransactions transactions = context.getBean(FileTransactions.class);
        var registered = transactions.registerAttempt(new FileReference(prepared.fileId(), scope));
        return new Registration(
                prepared.fileId(), registered.attemptId(), registered.key().value());
    }

    private static JdbcTemplate jdbc(PostgreSQLContainer database) {
        DriverManagerDataSource source = new DriverManagerDataSource();
        source.setUrl(database.getJdbcUrl());
        source.setUsername(database.getUsername());
        source.setPassword(database.getPassword());
        return new JdbcTemplate(source);
    }

    private static void awaitTrue(BooleanSupplier condition) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (!condition.getAsBoolean() && System.nanoTime() < deadline) {
            Thread.sleep(10);
        }
        assertThat(condition.getAsBoolean()).isTrue();
    }

    private record Registration(UUID fileId, UUID attemptId, String key) {}

    private FileTransactions.Registration pendingAttempt(FileScope scope, String name) {
        var snapshot =
                owner.prepare(
                        new PrepareFileCommand(
                                UUID.randomUUID(),
                                scope,
                                new FileDescriptor(name, "text/plain", 1L, "b".repeat(64))));
        return transfers.registerAttempt(new FileReference(snapshot.fileId(), scope));
    }
}
