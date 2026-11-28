# Issue #77 File recovery validation

This report records implementation and local verification for the approved
Issue #77 recovery plan and its PR #97 review remediation. The implementation
is based on `master` baseline `d2c11bf64b7af1420d840e71b4b90c267cc85654` and
the recovery commits through `2fe3a9403f2c610f4c7c8ba765b4cafdcab42c09` on
`feature/77-file-recovery`. PR #97 is open. Its remediation-plan commit is
`1d0d584321806c5cd863bc9ff63c165ef38de618`; local verification and review
remediation results will be appended against the final remediation commit.

## Scope and behavior

The File module now has durable, bounded recovery work for expiry, attempt
cleanup, and tombstone compaction. PostgreSQL discovery uses indexed due-time
queries and small bounded batches. Each candidate is claimed under the
existing file/attempt lock order, with expiring fencing leases and fresh
database-clock timestamps. Provider DELETE runs outside database
transactions. Retries persist bounded error codes and backoff deadlines.
UNKNOWN PUTs retain their unique object key even after a DELETE acknowledgement;
only a fresh DELETE initiated after authoritative write settlement can confirm
cleanup and clear the locator. Parent metadata is compacted only when every
attempt locator and retained descriptor is cleared.

No File endpoint, File API, Note lifecycle, Task status model, generic work
table, or Trash callback was added. File has no Note dependency. The worker
does not promise immediate deletion, backup erasure, or a finite cleanup time
for UNKNOWN writes.

## Verification evidence

Environment: Java 25.0.4, Maven wrapper, Docker 29.9.2, PostgreSQL 17.11,
Node 24.21.0, npm 11.19.0. Spring Boot remains at 4.0.10 per the approved
implementation decision. Real provider checks used the exact pinned image
`ghcr.io/chrislusf/seaweedfs:4.54@sha256:e7d4b80af9bd49b2630a60ac6fbb7ffb620ac6a2c501f689c22a71b9f89f0203`.

| Command | Result |
| --- | --- |
| `server/./mvnw -Duser.timezone=UTC test` | Passed: 532 tests, 0 failures, 0 errors, 0 skipped. |
| `server/./mvnw -B -ntp verify dependency:build-classpath -DincludeScope=test -Dmdep.outputFile=target/sonar-test-classpath.txt` | Passed: same 532 tests; SpotBugs 0 findings; JaCoCo XML validation passed; classpath generated. JaCoCo XML, classpath, and compiled main/test classes are nonempty/present. |
| `client/npm ci --legacy-peer-deps --ignore-scripts` | Passed. |
| `client/npm run verify` | Passed: ESLint (3 existing warnings, 0 errors), Prettier, Vitest coverage, production build, and coverage assertions. `coverage/lcov.info` is nonempty and measured. |
| `client/npm run test:e2e:install` | Could not install OS dependencies because the script invokes `sudo`, which this container disallows (`no new privileges`). Playwright Chromium was already installed in the environment. |
| `client/npm run test:e2e` with local loopback binding allowed | Passed: 105 Playwright tests. The sandbox initially denied Vite's `127.0.0.1:5173` bind; the same command passed after the required local-network sandbox escalation. |
| `git diff --check` | Passed. |

The failed first backend full-test run reported one error because the new
unversioned-bucket assertion queried a bucket before creating it. The test now
creates the bucket first; the focused S3 suite passed 8/8 and both subsequent
full backend runs passed 532/532.

### PR #97 remediation baseline (2026-11-28, head `1d0d584`)

The working checkout matched `origin/feature/77-file-recovery` at
`1d0d584321806c5cd863bc9ff63c165ef38de618`, with `origin/master` at the stated
base. The baseline ran before remediation edits:

| Command | Result |
| --- | --- |
| `./mvnw -Duser.timezone=UTC test -Dtest=FileRealProviderIntegrationTest,S3ObjectStorageIntegrationTest` | Passed: 14 tests, 0 failures, 0 errors, 0 skipped. |
| `./mvnw -Duser.timezone=UTC test` | Passed: 532 tests, 0 failures, 0 errors, 0 skipped. |
| `./mvnw -Duser.timezone=UTC verify` | Passed: 532 tests, SpotBugs 0 findings, JaCoCo XML validation passed. |

Toolchain and isolation observed: Java 25.0.4, Node 24.21.0, npm 11.19.0,
Testcontainers with PostgreSQL 17.11, and per-test temporary SeaweedFS 4.54
storage pinned to digest
`sha256:e7d4b80af9bd49b2630a60ac6fbb7ffb620ac6a2c501f689c22a71b9f89f0203`.
These runs establish the baseline only; they do not verify remediation changes
or the actual deployment bucket.

### PostgreSQL discovery and diagnostics (Task 6)

The focused recovery matrix passed on PostgreSQL 17.11: `FileRecoveryLeaseIntegrationTest`,
`FileRecoveryObservabilityTest`, and `FileRecoveryWorkerIntegrationTest` ran
32 tests with zero failures, errors, or skips. The oldest-parent lock test uses
batch size 1 for expiry, deletion, and compaction. For each kind, a later due
row was processed while the oldest parent was held; the locked row remained
unchanged and became eligible after release. A temporary removal of
`SKIP LOCKED` made the expiry case fail by returning the blocked oldest row;
the production clause was restored before the final run.

The diagnostics parity case includes a live selected winner, a selectable
unsettled attempt, a settled failed attempt, a parent-fenced UNKNOWN attempt,
an expired-but-not-yet-fenced parent, future retry, active and expired leases,
and a compactable terminal parent. At a fixed database timestamp, the
diagnostic due count equaled the sum of candidate discovery for all three work
kinds. It excluded the live winner, future retry, active lease, and unfenced
expiry from deletion eligibility while reporting the expiry as expiry work.
Unresolved and lease counts matched the fixture.

An opt-in Testcontainers fixture ran the exact production SQL via
`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)` inside rollback-only transactions.
Command: `./mvnw -Duser.timezone=UTC -Dfile.recovery.explain=true test
-Dtest=FileRecoveryPersistenceIntegrationTest#explainsProductionQueriesAgainstRepresentativeRecoveryBacklogs`.
It loaded 2,000 due expiry parents and 64 terminal compaction parents, then
measured both 128 and 5,128 UNKNOWN attempts (the initial backlog also had 32
active leases and 32 future retries). At the larger population, expiry used
`idx_file_metadata_expiry` and completed in 1.021 ms; compaction used
`idx_file_recovery_parent_terminal` and completed in 0.107 ms. DELETE discovery
returned its bounded 25 rows after scanning about 7,192 parent rows and 5,064
attempt rows and sorting the due candidates; it completed in 11.462 ms. The
diagnostic aggregate scanned retained rows and completed in 15.589 ms. With the
oldest expiry parent separately locked, the production query still returned 25
later rows and completed in 1.204 ms. At the smaller backlog, the four query
times were 0.059 ms (expiry), 1.156 ms (delete), 0.094 ms (compaction), and
1.632 ms (diagnostics).

No query or index change was justified by these fixture timings. DELETE and
aggregate work scan history and will scale with retained rows; these synthetic
measurements are not a production capacity guarantee. Larger deployment data
should be measured before changing indexes or query shape. The runbook's
attempt diagnostic predicates match the worker's live-winner, retry, lease,
and cleanup eligibility rules; no query correction was needed there.

## Recovery and provider proof

- PostgreSQL integration coverage verifies migration on empty databases and
  persistence across actual application restarts. The real application and
  SeaweedFS are stopped and restarted against the same database and object
  volume; recovery reclaims an expired lease, replays DELETE idempotently,
  completes cleanup after a provider outage, and preserves an unsettled
  locator until it can be revisited.
- Real SeaweedFS integration coverage uses the production S3 adapter. It
  checks that the bucket starts unversioned, writes and reads an object,
  deletes it, observes the object missing, and finds no object version or
  delete marker. An existing provider test also verifies unsigned reads are
  denied. The late-PUT fault test is repeated three times: a real recovery
  worker deletes before the held PUT completes, records the acknowledgement
  as uncertain because the write was unsettled at claim time, retains the
  locator, then deletes the late object after PUT settlement and confirms
  cleanup.
- Scheduler, database-clock, lock/lease, retry and observability integration
  suites pass in the full Maven run. Metrics use bounded error/outcome tags;
  tests check that owner/file/key/error text is not logged or exported and
  recovery adds no public management endpoint.
- The #75 POC cases A11–A15 and B01–B10 are treated as fault scenarios and
  acceptance prompts, not production proof. This branch's actual worker,
  PostgreSQL lease/locator persistence, restart test, and real-provider late
  PUT test provide the production-path evidence listed above. No POC-only
  simulation is represented as proof of deployment configuration.

## Acceptance and review traceability

Historical status at the reviewed head after the Task 7 A13/B09 follow-up:
backend verification discovered 552 tests (551 passed, zero failures/errors,
one opt-in EXPLAIN test skipped because `file.recovery.explain` was unset),
SpotBugs, and coverage validation. Client verification passed 738 unit tests,
coverage checks, build, and the 105-test Playwright suite. Hosted CI evidence for
the tested head `ec18b38a77cdffe8976a7697a608859df8c01c67` is run `46156991786`
(workflow run 247); backend, frontend, Playwright, and SonarCloud all passed.
Real-provider results use pinned SeaweedFS 4.54 Testcontainers; the owner
integration is a test-only surrogate and does not establish Note route or
transaction behavior.

### Issue #77 acceptance criteria

| Acceptance criterion | Evidence and status |
| --- | --- |
| Failed/restarted cleanup keeps known-object intent | **Pass:** `FileRealRestartIntegrationTest.realApplicationRestartRetainsDatabaseAndObjectVolume` exercises durable locator/lease state across app and provider restart; `FileRecoveryCompletionIntegrationTest.failureAfterSuccessfulDeleteBeforeCommitLeavesLeaseAndLocator` covers a failed completion commit. |
| Removal becomes inaccessible when logical deletion commits; physical cleanup retries | **File path pass; Note route deferred:** `FileOwnerContractIntegrationTest.permanentParentRemovalIsAtomicAndRetainsUnknownAttemptLocator` proves surrogate transaction behavior, rollback, denial and async cleanup. Actual Note owner route remains downstream scope (#78/#79/Epic #9). |
| Incomplete upload cleanup does not delete live associations | **Pass for File:** `FileRealProviderIntegrationTest.interruptedTrackedPutRemainsUnknownAfterRealProviderDelete`, `latePutAfterDeleteWithLostAckRemainsUnknownAcrossRevisits`, and `FileOwnerContractIntegrationTest.finalizeReplayAndArchiveTrashSurrogatePreserveVersionAndBytes` cover unresolved writes, selected-winner safety and owner-surrogate associations. Actual Note association integration remains deferred. |
| Concurrency, idempotency and transient storage failures are tested | **Pass:** `FileRealProviderIntegrationTest.staleWorkerCannotFinalizeAfterRealLeaseReclaim` (3 repetitions), `lateProviderPutAfterCleanupIsDiscoverableAndRetryUsesDistinctKeys` (3 repetitions), `FileRecoveryWorkerIntegrationTest.storageFailureSchedulesRetryWithoutHotLoop`, and `FileTransferFailureIntegrationTest.retryUsesDifferentKeyAndFirstVerifiedCommitWins`. |

### Required #77 implementation details and D77-01–08 / R1–R6

| Requirement | Evidence and status |
| --- | --- |
| PostgreSQL is the durable queue; one managed scheduler survives restart (D77-01, R3) | **Pass:** durable File tables and scheduled single worker; `FileRealRestartIntegrationTest.realApplicationRestartRetainsDatabaseAndObjectVolume`. `FileRecoveryShutdownIntegrationTest.actualContextCloseDuringDeleteStopsAdmissionAndRestartResumes` closes an owned context during a real scheduled DELETE, verifies the second row is untouched, and verifies a restarted managed scheduler processes it. |
| Short locked transactions, lease and unique fencing token (D77-02, R3) | **Pass:** `FileRecoveryLeaseIntegrationTest.twoConcurrentClaimersOnlyOneValidLease`, `expiredLeaseReclaimedWithDifferentToken`, and `FileRealProviderIntegrationTest.staleWorkerCannotFinalizeAfterRealLeaseReclaim` (3 repetitions). |
| 30s poll, batch 25, 10m lease, jitter retry 30s–1h, hourly UNKNOWN revisit, unlimited attempts (D77-03, R4) | **Pass locally:** configuration defaults and validation in `FilePropertiesTest`; `FileRecoveryWorkerIntegrationTest.cycleProcessesAtMostConfiguredBatch`, `rotatingKindsAvoidStarvationUnderUnknownBacklog`, `storageFailureSchedulesRetryWithoutHotLoop`; `FileRecoveryCompletionIntegrationTest.ackUnsettledReschedulesOneHourWithoutConfirmation` and `failedDeletePersistsRetryAndClearsLease`. Real lost-ACK schedule is asserted in `latePutAfterDeleteWithLostAckRemainsUnknownAcrossRevisits`. |
| UNKNOWN is never promoted; retries use new physical keys (D77-04, R2/R4) | **Pass:** `FileRealProviderIntegrationTest.latePutAfterDeleteWithLostAckRemainsUnknownAcrossRevisits` and `lateProviderPutAfterCleanupIsDiscoverableAndRetryUsesDistinctKeys`; no timeout, HEAD/GET absence, DELETE ACK or lease expiry settles an unsettled PUT. |
| Keep identity/fingerprints and minimal tombstones until safe terminal cleanup (D77-05, R6) | **Pass in File tests:** `FileRecoveryCompletionIntegrationTest.unknownRetainsDescriptorAndSelectedFkUntilAllAttemptsConfirmed`, `FileTransferFailureIntegrationTest.compactedAttemptCannotRestoreLocatorOrDigest`, and owner-surrogate permanent removal/replay tests. |
| Expiry remains EXPIRED, durably fenced before cleanup (D77-06, R1) | **Pass:** `FileRecoveryEligibilityIntegrationTest.expiryAtBoundaryDeniesClaimEvenAfterWaitedLock`, `clockRollbackCannotBackdateParentCompaction`, `FileTransferFailureIntegrationTest.recordedExpirySurvivesClockRollbackAndDeniesRegistration`, plus real unclaimed expiry/reconciliation tests. |
| Restricted diagnostics, safe tags, runbook, no public retry endpoint (D77-07, R6) | **Pass:** `FileRecoveryObservabilityTest.noSensitiveTagsOrRawExceptionMessage`, `countsMatchDueDiscoveryAndPendingUnknown`, `diagnosticsMatchDiscoveryWithoutCountingLiveWinner`, and `diagnosticsDoNotExposeAdditionalPublicEndpoint`; Task 6 PostgreSQL plan evidence is above. |
| Cleanup intent shares the owning mutation transaction (D77-08) | **File API pass; Note owner deferred:** `FileOwnershipIntegrationTest.cleanupAndCallerDetachRollbackTogether` and `FileOwnerContractIntegrationTest.permanentParentRemovalIsAtomicAndRetainsUnknownAttemptLocator` prove rollback/commit with test-only owner transactions. No File→Note call or S3 I/O inside owner transaction. |
| R1 expiry fence / authoritative time | **Pass:** durable expiry fact, clock rollback and lock-wait boundary tests above. |
| R2 irreversible attempt fence / settlement | **Pass:** `FileRecoveryCompletionIntegrationTest.ackUnsettledReschedulesOneHourWithoutConfirmation`, `settlementRecordedAfterClaimRequiresFreshDelete`, and real late-writer tests. |
| R3 exact bounded fair queue / one-at-a-time lease | **Pass:** worker batch/rotation tests and Task 6 all-work-kind locked-head matrix (batch 1); actual restart and stale-token tests above. |
| R4 capped equal-jitter retry / fresh DELETE after settlement | **Pass locally:** `FileRecoveryBackoffTest`, completion retry tests and `settlementRecordedAfterClaimRequiresFreshDelete`; real provider race proves a later actual DELETE removes late bytes. |
| R5 private, non-retaining bucket | **Merge compatibility evidence passed on pinned local SeaweedFS; release/installation verification OPEN under [#98](https://github.com/krishna916/horizon/issues/98).** There is no current deployment; actual distribution/installation is not certified. The approved amendment makes these mandatory release/installation gates, not a #97 merge blocker. |
| R6 metrics and no-attempt/mixed-attempt compaction | **Pass locally:** observability tests and `FileOwnerContractIntegrationTest.permanentParentRemovalIsAtomicAndRetainsUnknownAttemptLocator`; `FileRecoveryCompletionIntegrationTest.expiredNoAttemptParentPurges` covers no-attempt compaction. |

### #75 production fault inputs A11–A15 and B01–B10

| Input | Production-path evidence and remaining gap |
| --- | --- |
| A11 partial/interrupted PUT | **Pass:** `FileRealProviderIntegrationTest.interruptedPutForwardsPrefixBeforeAbortingUpstream` proves a nonzero forwarded prefix; `interruptedTrackedPutRemainsUnknownAfterRealProviderDelete` uses the real provider/worker and retains an unresolved locator after DELETE. |
| A12 successful PUT response lost | **Pass:** `heldPutCanBeCommittedByProviderThenItsSuccessfulResponseLost`; combined late PUT + lost acknowledgement is repeated 3 times by `latePutAfterDeleteWithLostAckRemainsUnknownAcrossRevisits`. |
| A13 provider restart during held partial PUT | **Pass:** `FileRealProviderIntegrationTest.providerRestartDuringHeldPartialPutRetainsUnknownLocatorAndReconciles` holds a real partial PUT, restarts SeaweedFS on the same volume, then reconciles through a fresh provider connection. It proves the sentinel survived the restart, the attempt remains UNKNOWN with the exact locator and no settlement/confirmation, no selected file becomes accessible, and worker DELETE removes any partial object whether it survived restart or not. |
| A14 late object after DELETE | **Pass:** `latePutAfterDeleteWithLostAckRemainsUnknownAcrossRevisits` (3 repetitions) independently observes the late bytes and actual worker DELETE/revisit. `lateProviderPutAfterCleanupIsDiscoverableAndRetryUsesDistinctKeys` also repeats the late-provider retry race 3 times. |
| A15 conditional-PUT hazard | **Production equivalent covered; historical reproduction not repeated:** every transfer has a distinct committed attempt key, and the A12/A14 late-writer races prove reconciliation. No conditional-PUT production fencing or claim that conditional writes solve late PUT after DELETE. |
| B01 durable intent/lease/locator across restart | **Pass:** `FileRealRestartIntegrationTest.realApplicationRestartRetainsDatabaseAndObjectVolume`. |
| B02 actual PUT then DB commit failure | **Pass:** `FileRealRestartIntegrationTest.databaseCommitFailureAfterRealPutRecoversAfterRestart` performs a real transfer, fires a deferred PostgreSQL constraint trigger at the VERIFIED settlement COMMIT, confirms the sequence marker proves the trigger fired at commit, and verifies the PENDING locator plus real object bytes survive app/provider restart. The real worker then expires the parent and deletes the object while retaining the UNKNOWN locator and revisiting it hourly. |
| B02 unsettled DELETE acknowledgement followed by process loss | **Pass:** `FileRealRestartIntegrationTest.unsettledDeleteAckCrashReplaysWithoutConfirmation` loses the successful PUT response, records a real DELETE acknowledgement, fails before DB completion, closes/restarts the app and provider, then reclaims the persisted lease with a new token and a second real DELETE. The locator remains with null settlement and confirmation and a new hourly revisit. |
| B02 settlement while a real DELETE lease is active | **Pass (3 repetitions):** `FileRealProviderIntegrationTest.settlementDuringActiveDeleteLeaseRequiresFreshRealDelete` holds a real DELETE acknowledgement before DB completion, lets the original real PUT settle, then verifies the first acknowledgement retains the locator and the second real DELETE is required before confirmation. |
| B02 UNKNOWN loser with a claimed winner | **Pass:** `FileRealProviderIntegrationTest.realUnknownLoserCleanupPreservesClaimedWinner` uses a real successful PUT with lost response, retries on a distinct key, claims the verified winner, then verifies repeated real worker DELETEs retain the UNKNOWN locator while the winner key, selection, claim, and readable bytes remain unchanged. |
| B03 logical idempotency with new physical key per PUT | **Pass:** `FileTransferFailureIntegrationTest.retryUsesDifferentKeyAndFirstVerifiedCommitWins` and real-provider `lateProviderPutAfterCleanupIsDiscoverableAndRetryUsesDistinctKeys`. |
| B04 scope/fingerprint mismatch and terminal non-resurrection | **Pass in File tests:** `FileOwnershipIntegrationTest.unverifiedExpiredUnclaimedAndWrongScopeCannotRead`, `FileTransferIntegrationTest.expiredFileCannotBeClaimedAndScopeMismatchCannotRead`, and `FileTransferFailureIntegrationTest.compactedAttemptCannotRestoreLocatorOrDigest`. |
| B05 stale owner version/rollback | **Surrogate proof:** `FileOwnerContractIntegrationTest.permanentParentRemovalIsAtomicAndRetainsUnknownAttemptLocator` proves stale-version rejection/rollback preserves association and staged bytes; actual Note version integration remains downstream. |
| B06 competing claims and live winner | **Pass:** `FileRealProviderIntegrationTest.lateProviderPutAfterCleanupIsDiscoverableAndRetryUsesDistinctKeys` and `FileOwnerContractIntegrationTest.finalizeReplayAndArchiveTrashSurrogatePreserveVersionAndBytes`; the owner mutation itself is a surrogate. |
| B07 indefinite UNKNOWN locator | **Pass:** repeated A12/A14 real-provider test retains the exact committed locator with null settlement/confirmation across absent checks and DELETE ACKs. |
| B08 outage/restart retry | **Pass:** `FileRealRestartIntegrationTest.realApplicationRestartRetainsDatabaseAndObjectVolume` restarts with the same DB/object volume and resumes cleanup. |
| B09 settled deletion tombstone/replay | **Pass:** `FileRealProviderIntegrationTest.realProviderSettledDeleteCompactionAndLateFinalizeReplayKeepTombstone` combines a settled real-provider PUT and DELETE, recovery compaction, and a late verified completion replay. The object remains absent, its attempt stays cleanup-confirmed with locator/digests cleared, and the parent remains purged with no selected attempt. |
| B10 lost finalize response/replay | **Surrogate proof:** `FileOwnerContractIntegrationTest.finalizeReplayAndArchiveTrashSurrogatePreserveVersionAndBytes`; actual Note finalize endpoint is downstream. |

### Final review-remediation verification (2026-11-29)

The final local remediation run was performed on `feature/77-file-recovery`
after adding the B02 fault cases and real scheduled-shutdown test described
above:

| Command | Result |
| --- | --- |
| `server/./mvnw -Duser.timezone=UTC test` | Passed: 559 tests, 0 failures, 0 errors, 1 opt-in EXPLAIN test skipped because `file.recovery.explain` was unset. |
| `server/./mvnw -Duser.timezone=UTC verify` | Passed: same 559 tests, SpotBugs 0 findings, JaCoCo XML validation passed. |
| `server/./mvnw -B -ntp -Duser.timezone=UTC dependency:build-classpath -DincludeScope=test -Dmdep.outputFile=target/sonar-test-classpath.txt` | Passed; the existing nonempty test classpath was current. |
| `client/npm ci --legacy-peer-deps --ignore-scripts` | Passed. |
| `client/npm run verify` | Passed: lint (3 existing warnings, 0 errors), formatting, coverage tests/assertions, and production build. |
| `client/npm run test:e2e:install` | Could not install OS packages because `sudo` is blocked by the container's `no new privileges` setting. Chromium was already installed. |
| `client/npm run test:e2e` | First run overlapped Docker-heavy Maven verification and had 5 failures/100 passes; rerun after Maven finished passed all 105 tests. |
| `./mvnw -Duser.timezone=UTC -Dfile.recovery.explain=true test -Dtest=FileRecoveryPersistenceIntegrationTest#explainsProductionQueriesAgainstRepresentativeRecoveryBacklogs` | Passed: 1 opt-in PostgreSQL 17 EXPLAIN test. |
| `git diff --check` and `./mvnw -Duser.timezone=UTC spotless:check` | Passed. |

### Corrective review validation (2026-11-29)

| Check | Result |
| --- | --- |
| `FileRealProviderIntegrationTest.realUnknownLoserCleanupPreservesClaimedWinner` | Passed against PostgreSQL and SeaweedFS. The UNKNOWN loser begins with null cleanup intent and deadline, appears in the production candidate query, and is then discovered, fenced, and deleted by the real recovery worker. The winner remains selected, claimed, and readable. Only the second hourly replay's due time is advanced by SQL. |
| `FileRealRestartIntegrationTest.unsettledDeleteAckCrashReplaysWithoutConfirmation` | Passed against PostgreSQL and SeaweedFS. A test-only storage delegate reads the persisted lease token from an independent JDBC connection immediately before the actual replay DELETE; the observed token is non-null and differs from the pre-crash token. No production API or lease state is seeded. |
| `server/./mvnw -Duser.timezone=UTC verify` | Passed: 559 tests, 0 failures, 0 errors, 1 opt-in EXPLAIN test skipped; SpotBugs reported 0 findings and JaCoCo XML validation passed. |
| `server/./mvnw -Duser.timezone=UTC -Dfile.recovery.explain=true test -Dtest=FileRecoveryPersistenceIntegrationTest#explainsProductionQueriesAgainstRepresentativeRecoveryBacklogs` | Passed: 1 opt-in PostgreSQL 17 EXPLAIN test. |
| `client/npm ci --legacy-peer-deps --ignore-scripts` and `client/npm run verify` | Passed: frontend dependencies installed; lint (3 existing warnings, 0 errors), formatting, coverage tests/assertions, and production build passed. |
| `client/npm run test:e2e` | Passed: all 105 Playwright tests. |
| `server/./mvnw -Duser.timezone=UTC spotless:check` and `git diff --check` | Passed. |

The opt-in EXPLAIN and Playwright commands required Docker and localhost access
respectively; both passed with the required local access. The first sandboxed
attempts could not access those services and are not test failures. Hosted CI
[run 255](https://github.com/krishna916/horizon/actions/runs/46186444568) passed
backend, frontend, Playwright, and SonarCloud on correction commit `e3cd73a`.
Any later PR head must also pass all applicable checks before final review.

The overlapping E2E failures were in cross-tab session and registration smoke
flows; all five passed in the subsequent full 105-test run without backend
verification competing for resources. The failed OS dependency installation
did not block Playwright because the required browser was preinstalled.
Hosted run [46179909653 (run 252)](https://github.com/krishna916/horizon/actions/runs/46179909653)
passed backend, frontend, Playwright, and SonarCloud on code/test commit
`0b2e56dfb454edc99cb7c8ed2c9591a2fca9a0ad`; the SonarCloud Quality Gate passed
as recorded in [PR comment 7244453411](https://github.com/krishna916/horizon/pull/97#issuecomment-7244453411).

### F97 review findings

| Finding | Disposition |
| --- | --- |
| F97-01 R5 environment-specific evidence | **Gate placement amended by human 2026-11-29:** pinned-provider merge proof passed at reviewed head; actual release distribution and installation verification remain OPEN under [#98](https://github.com/krishna916/horizon/issues/98). No waiver or false deployment certification. |
| F97-02 late PUT + lost ACK | **Addressed:** Tasks 1–2; commit `d68ba37`; real provider success, lost response, late object, hourly revisit, repeated 3 times. |
| F97-03 real provider/restart/lease matrix | **Addressed:** the four B02 scenarios above prove deferred COMMIT rollback/restart, persisted replay lease-token replacement after an unsettled DELETE acknowledgement/restart, settlement during an active real DELETE lease (3 repetitions), and natural UNKNOWN-loser candidate discovery/fencing/real deletion beside a claimed real winner without pre-seeding cleanup intent. Existing A13 restart-during-partial-PUT and B09 settled-delete/compaction/replay coverage remains. |
| F97-04 owner mutation surrogate | **Addressed as authorized:** Task 4, commit `54120a1`; actual Note integration remains downstream. |
| F97-05 shutdown admission | **Addressed:** `FileRecoveryShutdownIntegrationTest.actualContextCloseDuringDeleteStopsAdmissionAndRestartResumes` uses two owned application contexts with the managed scheduler enabled. The first is actually closed during a blocked real SeaweedFS DELETE; committed rows prove no second admission and the restarted scheduler processes that row once. The event-only test remains separate characterization coverage. |
| F97-06 diagnostics/fairness/query plans | **Addressed:** Task 6, commit `02e40af`; 32-test matrix plus opt-in PostgreSQL 17 EXPLAIN fixture, no unjustified index/schema change. |
| F97-07 stale validation report | **Addressed:** this report distinguishes historical results from fresh local acceptance evidence, names the opt-in EXPLAIN condition precisely, identifies R5 as an open release/installation gate under #98, and records hosted runs only against their exact reviewed heads. |

## R5 amended gate placement and limitations (2026-11-29)

**Approved R5 amendment (2026-11-29):** Horizon V1 is a Docker-based self-hosted distribution with pinned SeaweedFS; there is no current deployment bucket. AWS S3 and Cloudflare R2 are future integrations, not V1-supported providers; keep the existing S3-compatible abstraction, require independent provider/recovery-contract validation before future support. PR #97 merge requires pinned SeaweedFS privacy/non-retention compatibility, actual worker recovery proofs, remaining acceptance tests and green CI. Official release distribution verification and per-installation actual-bucket verification are mandatory under [#98](https://github.com/krishna916/horizon/issues/98), before V1 release and before enabling recovery on an installation respectively. This changes the timing of environment-specific evidence, not the storage safety contract. The prior actual-deployment-bucket merge gate is superseded; no temporary deployment is required for #97, no R5 safety waiver, and no final merge approval until remaining code/test checks pass.

The repository's pinned SeaweedFS Testcontainers provider proof establishes the merge-level storage compatibility evidence for the reviewed implementation. It does not establish that the official release distribution or an actual self-hosted bucket is private, never-versioned/non-retaining, free of retention policies preserving deleted data, or correctly bootstrapped. Verify official distribution artifacts and actual installation using the procedure tracked in #98. Operator verification precedes enabling recovery; if unproven, keep it disabled and escalate. No cloud-provider certification or actual deployment access is claimed.

The historical operator request in PR #97 comment `7239547131` is superseded as a merge blocker; its checks remain mandatory at release/installation. Historical CI run 253 [46180675278](https://github.com/krishna916/horizon/actions/runs/46180675278) passed at reviewed head `9d4d44605d9cc3cde69708aea357e943eaccabef`; it is not evidence for later commits. The two F97-03 assertions have now been corrected and the latest local verification is recorded above. Require applicable hosted CI and the SonarCloud Quality Gate on the pushed head before final review.

UNKNOWN writes can remain unresolved indefinitely if a provider keeps
accepting late writes or cannot provide a conclusive outcome. Their key and
minimal recovery identity are deliberately retained; there is no finite
UNKNOWN retention or erasure guarantee. This worker does not integrate with
Trash. Issue #78, Issue #79, and Epic #9 remain responsible for Note UI/routes,
duplicate inline references, and parent permanent-deletion integration.

See [the File recovery runbook](../FILE-RECOVERY-RUNBOOK.md) for operator
signals, database inspection, retry behavior, and escalation guidance.
