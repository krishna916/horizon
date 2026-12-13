# Issue #80 implementation baseline

**Status:** Task 1 complete; baseline command results recorded below (run by Claude Code on HEAD `3150aa2`).
**Date:** 2026-12-13

## Checkout and handoff

- Branch: `feature/80-attachment-previews`
- HEAD: `3150aa2979a6fb8a9a04e648006821107a6db86e` (`docs(notes): add approved issue #80 design and implementation plan`)
- Reviewed `master` parent and merge base: `73d3ffb0d008712ad8fae691b1ea51cd2e83b8d5`
- Worktree was clean at audit start. The branch contains only the approved design spec and implementation plan beyond `master`.
- Root `.gitignore` rule `/docs/superpowers` (line 41) currently ignores this requested verification artifact. Claude Code will need to force-add this specific file when committing Task 1.
- GitHub issue #80 is open. Its owner-approved handoff comment, posted 2026-12-13, authorizes the implementation and confirms the spec, plan, decisions, acceptance levels, and task order. The comment states that only the integrated 390×844 Notes editor-to-preview workflow is deferred to issue #100; standalone mobile modal and desktop/tablet workflows remain required. Issue #100 is open.
- No implementation or issue #80 catalogue story exists yet. `client/e2e/catalog/stories/80.yaml` is absent.

## Context reviewed

Read the root, client, and server `AGENTS.md`; the approved design spec and plan in full; `align-context` and `docs/ai/INDEX.md`; the relevant product, architecture, and engineering context; ENG-001 §15 and ENG-002; `testing-frontend`, `testing-spring-integration`, and `e2e-coverage` with its applicable catalogue and test-placement references; and the required Superpowers execution, TDD, and verification skills.

Also read the root `DESIGN.md` and `PRODUCT.md`, ran `node .agents/skills/impeccable/scripts/context.mjs`, and reviewed the #68 `DESIGN-SPEC.md`, `mockup.js`, `VERIFICATION.md`, and screenshots 08, 09, 10, and 17. CodeGraph was consulted before source lookup as required by the repository instructions.

## File-map and interface audit

The plan’s current-code map matches the repository. No implementation mismatch or unresolved file/interface assumption was found.

- **Backend route and admission:** `NoteAttachmentController.download` (`server/src/main/java/com/krishnamurti/horizon/note/web/NoteAttachmentController.java:92`) serves the existing `/download` path with attachment disposition, private/no-store and `nosniff` headers, then streams the body. The `/preview` route is not present. `NoteAttachmentService.openDownload` (`server/src/main/java/com/krishnamurti/horizon/note/application/NoteAttachmentService.java:118`) authorizes the live attachment, inspects metadata, reauthorizes and checks `attachedAt`, opens the read, compares metadata, and closes on mismatch. The planned shared final-admission and post-open reauthorization are not implemented yet, as expected.
- **Transactions and file boundary:** `NoteAttachmentTransactions.authorizeLiveAttachment` (`server/src/main/java/com/krishnamurti/horizon/note/application/NoteAttachmentTransactions.java:55`) uses the current owner, locks the owned Note and association, and returns a Note-scoped File reference and `attachedAt`. `FileService` (`server/src/main/java/com/krishnamurti/horizon/file/api/FileService.java`) already exposes `inspect` and `openRead`; `FileContent` (`server/src/main/java/com/krishnamurti/horizon/file/api/model/FileContent.java`) is `AutoCloseable`. `DefaultFileService` (`server/src/main/java/com/krishnamurti/horizon/file/application/DefaultFileService.java`) performs those operations with `Propagation.NEVER`, checks verified size, and closes the provider object on mismatch. This supports the plan’s requirement to finish Note transactions before provider I/O. The #79 `NoteImageReadService.openOriginal` (`server/src/main/java/com/krishnamurti/horizon/note/application/NoteImageReadService.java:38`) already demonstrates inspect/open/compare/post-open-reauthorize and close-on-denial behavior.
- **Errors and PDF validation:** `NoteExceptionHandler` (`server/src/main/java/com/krishnamurti/horizon/note/web/NoteExceptionHandler.java`) has no preview-specific exception yet. `PdfFileValidator` (`server/src/main/java/com/krishnamurti/horizon/file/infrastructure/validation/PdfFileValidator.java:47`) rejects encryption, configured document/page overages, and active/embedded JavaScript, Launch, EmbeddedFiles, EF, and RichMedia structures. The approved native-PDF feasibility/security gate remains outstanding; the current validator’s listed checks do not establish behavior for every external action type.
- **Frontend attachment flow:** `AttachmentRow` (`client/src/note/attachments/AttachmentRow.tsx:11`) renders a static filename plus Download and Remove actions. `NoteFilesSection` (`client/src/note/NoteFilesSection.tsx:95`) owns attachment download/removal state, aborts its request and revokes object URLs on cleanup, and downloads through a Blob URL. `attachmentApi.ts` has a `/download` Blob method but no preview method. These are the planned extension points; no preview UI or request exists.
- **Dialog and session state:** `useNoteModal` (`client/src/note/useNoteModal.ts:1`) provides native-dialog open/close, initial focus, Escape handling, tab containment, and focus restoration. It has several existing callers, so the plan’s narrow extension matches the current interface. `sessionRuntime.ts` exposes session epoch and owner revision; `AuthSessionProvider` maintains and synchronizes them. These support the planned session-safe request lifecycle without a new global API.
- **Attachment formats and E2E support:** `NoteFilesSection.FORMAT_EXTENSIONS` and the `Attachment` type already represent the approved image, PDF, Office, text/CSV, Markdown, and Mermaid formats. E2E helpers provide authenticated users, Note setup, upload preparation/finalization, raw download, and file fixtures; there is no raw preview helper. The catalogue baseline currently has no gaps; stories 78 and 79 exist and story 80 does not.
- **Dependencies:** `react-markdown`, `remark-gfm`, and `mermaid` are not in the current client manifest. Exact stable versions remain a Task 2 registry decision and are not inferred here. Current manifest includes an existing `@tanstack/history` override; no override change was made or proposed during this audit.

## Existing #78 stream-opening race

`NoteAttachmentDownloadIntegrationTest.admittedDownloadFinishesAcrossDetachAndTrashButLaterReadsAreDenied` begins at `server/src/test/java/com/krishnamurti/horizon/note/web/NoteAttachmentDownloadIntegrationTest.java:145`. Its helper at lines 166–208 installs a `nextGetObject` supplier. The `storageReadStarted` latch is counted down inside that supplier, then the supplier waits on `allowStorageReadToFinish` before it returns the stored object (lines 169–186). Detach/Trash occurs after the first latch and before releasing the second (lines 201–204); the existing first response expectation is 200 (line 208). Thus the current test blocks while provider open is in progress, matching the plan’s identified race and its approved test change. The separate post-admission-finished regression is not present yet.

## Catalogue and #68 visual reference

- `client/e2e/catalog/stories/78.yaml` and `79.yaml` are present; `80.yaml` is absent. The current `baseline.json` reports `gaps: []`.
- Screenshot 08 shows the mockup’s centered dark preview dialog, filename/type/size/read-only label, scrollable Markdown with a diagram, and original-download action. It also includes a simulated-failure control, which is prototype-only.
- Screenshot 09 shows the mockup’s preview failure message with Retry and Download original actions.
- Screenshot 10 shows a mock PDF page in a dialog. The prototype includes a simulated failure and a “try native PDF” control; neither is product evidence. The #68 verification record says the in-app browser’s native PDF embed appeared blank. A Poppler-rendered sample page does not prove the production browser’s native PDF renderer works.
- Screenshot 17 shows the mobile Files list with filenames and direct Download/Remove actions. It does not establish mobile preview-dialog or integrated editor-to-preview acceptance.
- The #68 artifacts are design references only. Their verification records no real API/auth/storage, production rendering/sanitization, or full accessibility exercise. The plan’s renderer isolation and native-PDF feasibility checks remain gates; no gate was run for this baseline task.

## Baseline command results

Run by Claude Code on branch HEAD `3150aa2` (application code identical to `master` `73d3ffb`), Linux, OpenJDK 25.0.4, Node v24.21.0, Docker 29.10.1. Real suite ran against the locally running `./start.sh` stack (backend on 8081 from `master` code, PostgreSQL and SeaweedFS containers).

| Working directory | Command | Result |
| --- | --- | --- |
| `server/` | `./mvnw -B -ntp -Duser.timezone=UTC verify` | **FAIL (environmental)** — 710 tests, 2 failures + 2 errors, 1 skipped, all in SeaweedFS container tests (`S3ObjectStorageIntegrationTest` ×3: assertion at :106/:146 and `BucketAlreadyOwnedByYou` 409 at :50; `FileRealRestartIntegrationTest.databaseCommitFailureAfterRealPutRecoversAfterRestart`: S3 client 8000 ms timeout). Ran concurrently with a full-parallel Playwright run; host load average ~55. |
| `server/` | `./mvnw -B -ntp -Duser.timezone=UTC -Dtest='S3ObjectStorageIntegrationTest,FileRealRestartIntegrationTest' test` (isolated rerun, low load) | **PASS** — 11 tests, 0 failures. Classified as load-induced flakes in untouched File-module infrastructure tests, not a baseline regression. |
| `client/` | `npm ci --legacy-peer-deps --ignore-scripts` | **PASS** |
| `client/` | `npm run verify` | **PASS** — lint, format check, 98 test files / 1011 Vitest tests, coverage assertions, build, e2e-coverage self-tests and `--gate`. |
| `client/` | `npm run test:e2e` | First run under the same ~55 load average: 90 failed / 42 passed (UI visibility timeouts). Rerun alone with `npx playwright test --workers=4`: **PASS — 132 passed (1.3 m)**. First run classified as resource contention. |
| `client/` | `npm run test:e2e:real` | **PASS** — 122 passed (2.5 m). |

Lesson for later gates: run backend Testcontainers verification and Playwright suites sequentially, not concurrently, on this host.
