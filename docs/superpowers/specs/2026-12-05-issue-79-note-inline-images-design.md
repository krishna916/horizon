# Issue #79 — Inline images in Notes: design specification

| Status | Version | Date |
|---|---|---|
| Owner-approved design — D79-01–12 and M79-01–08 approved; execution proof gates remain | 1.0 | 2026-12-05 |

## 1. Metadata and authority

| Field | Value |
|---|---|
| Story | [#79 — Embed and safely remove inline images in rich-text Notes](https://github.com/krishna916/horizon/issues/79) |
| Epic | #4 Notes; Stage 03 |
| Owner | Horizon Engineering |
| Prerequisites | #68 approved UX, #71 editor, #76 File foundation, #77 recovery, #78 Note attachments (merged PR #99) |
| Related | #73 lifecycle; #80 attachment modal; [#100 responsive shell](https://github.com/krishna916/horizon/issues/100); [#101 persisted derivatives, post-V1](https://github.com/krishna916/horizon/issues/101) |
| Product | PRD-000, PRD-005 Notes v1.2, PRD-008 Trash, PRD-009 Navigation; SPEC-001/002; Constitution |
| Architecture | [ADR-010](https://github.com/krishna916/horizon/blob/master/docs/architecture/adr/ADR-010-shared-file-object-storage.md), D76-07A, #78 approved design and amendments |
| UX | [#68 design](https://github.com/krishna916/horizon/blob/master/docs/design/notes-workspace/DESIGN-SPEC.md) and approved mockup/screenshots |
| Engineering | Horizon Implementation Workflow, implementation specification template, ENG-002, repository server/AGENTS.md and client/AGENTS.md, CI |
| Repository path | `docs/superpowers/specs/2026-12-05-issue-79-note-inline-images-design.md` |
| Approved execution branch | `feature/79-note-inline-images` |

Owner approval: 2026-12-05, following review of the consolidated design and M79-01–08. This approved design is the authority for the companion implementation plan; it does not establish that implementation or feasibility tests have passed. Owner approved the companion implementation plan and authorized branch publication and the Luna handoff on 2026-12-05. Illustrative internal names remain implementation details; changes to approved contracts require owner review.

## 2. Context, objective and source reconciliation

Users can write a Note, add private images at intended document positions, view their saved images in the editor and bounded card thumbnails, and remove occurrences safely. An image-only Note is valid. Image uploads, ordinary autosave and attachment uploads cooperate without losing text or compromising File lifecycle invariants.

Source hierarchy: accepted Constitution/PRDs/ADRs define business/architecture rules; #79 applies them and #68 defines the approved UX; the merged #78 contracts and approved D76-07A supersede older upload wording. The current knowledge-store PRD-005 v1.2 explicitly establishes the configurable limit: default 20,971,519 bytes, maximum 104,857,600 bytes inclusive. Older project copies and #68's under-20-MB example are stale on this point. Verified files remain valid when policy decreases. Do not hardcode the limit or amend product documents silently.

Task status is not a Note requirement. Preserve existing factual lifecycle timestamps, active/archived behavior and Trash retention. Notes have canonical full-page routes; do not generalize the Notes exception to Tasks or reintroduce a side panel. Tags-only new drafts remain local until first meaningful action. The #68 card preview preserves document order, has separate image and attachment indicators, and never promotes late images. List view has no thumbnails. #80 owns attachment-modal previews, not inline image rendering. #101 explicitly defers persistent derivatives; #100 tracks mobile acceptance, not a V1 scope waiver. No PRD/ADR amendments identified as necessary for the approved #79 design; if implementation discovers an inconsistency, stop and review before changing sources.

Sources checked: current #79 body and ADR-010; PRD-005 v1.2 from knowledge store; mounted project PRDs, Constitution, workflow/template; #68 DESIGN-SPEC.md; #78 approved design/plan including PR #99 amendments; #100 and #101; current NoteContentPolicy, NotePreviewBuilder, NoteCommandService, NoteAttachmentController/Transactions, NoteFileBinding, NoteSaveCoordinator, NoteDraftRecoveryProvider, NoteEditorNavigationGuard, attachment coordinator/API, shared Axios, rich-text document validator, NoteCard/ListRow, CI and server POM. Source screenshots have not been independently visually inspected in this design review; Luna must inspect approved artifacts before implementation and compare actual browser evidence. Recheck base HEAD/contract changes before beginning.

## 3. Approved decision register

| ID | Approved decision |
|---|---|
| D79-01 | Client-only mapped upload placeholders; continue editing while hashing/transferring/verifying; Retry/Cancel; no unclaimed persisted image reference. |
| D79-02 | Block image node, stable File UUID and optional alt; no external URL, data URL, arbitrary HTML, upload status or styling in persisted JSON; original aspect ratio, no upscaling, GIF rendering. |
| D79-03 | Dedicated `/notes/.../images` API namespace; reuse existing Note-bound upload and File API, exclusive INLINE_IMAGE role, shared association table. |
| D79-04 | Nonblocking upload, exclusive document-changing commit with existing Note save lane; flush existing edits, construct candidate, commit atomically, reconcile then unlock. Defer live rebasing. |
| D79-05 | Same-Note copy uses existing File UUID; reject cross-Note references, support real image bytes via upload; derive occurrence counts from validated JSON, no counter column. |
| D79-06 | Centralized transaction guard detects any destructive reference decrement; confirm once per batch; dedicated versioned atomic removal, retain original until success, backend enforces transitions. |
| D79-07 | Reset history after successful dedicated insertion/removal, preserve normal text history between boundaries; never restore detached File; cancellation/failure preserves history. |
| D79-08 | Durable Note-owned mutation receipts, frozen idempotent retry, explicit conflict resolution, reuse verified stages and existing expiry/cleanup. |
| D79-09 | Authenticated Axios Blob retrieval, temporary object URLs, scoped memory reuse/lazy loading/deduplication, explicit abort/revocation and session fences, private no-store. |
| D79-10 | Actual on-demand generated thumbnails, 480×360 maximum, aspect ratio/no upscale/transparency, static GIF thumbnail, max two fetched image occurrences per card, in-position fallback, full-document occurrence count. Dedicated thumbnail API; persistence deferred to #101. |
| D79-11 | Same-user in-memory draft/mutation recovery only; discard selected binary bytes and rendering resources on session loss; verify identity before recovery; no persistent browser storage. |
| D79-12 | Mandatory unit/integration/browser/security/fault tests, desktop/tablet acceptance, 390×844 verification tracked in #100; inline TDD only, no worktrees/subagents/delegation, one implementation PR after local CI-equivalent checks, all hosted gates green on final HEAD, no auto-merge. |

## 4. Functional design

### Scope and non-goals

In scope: image schema, image-first creation, toolbar/paste/drop, role-aware transfer, claim/finalize, confirmed occurrence removal, regular PATCH protection, duplicate/copy behavior, history boundaries, recovery/navigation, authenticated original and thumbnail rendering, counts, lifecycle integration and regression coverage.

Out: image editing/resizing controls/cropping/captions/alignment, external embeds, cross-Note copying by File UUID, public URLs, offline/resumable upload, persistent thumbnails/backfill/derivative worker (#101), attachment modal (#80), Search (#74), permanent parent-delete UI (Epic #9), global responsive-shell changes (#100), #98 provider/release verification, Tasks/Journals or global rich-text feature expansion. No new infrastructure/provider, generic state machine, independent storage subsystem or blanket refactor.

### Creation and insertion

Untouched new editor and tags-only draft persist nothing. First eligible image selection joins the existing FILE_FIRST single-flight create (or existing text create), saving staged tags atomically and replacing `/notes/new` with canonical route without remount/caret loss. If upload fails after creation, retain empty parent, tags and all other successful content. No Note ID or image reference fabricated in client. If policy unavailable, show actionable retry; no guessed policy. Preflight recognized formats and positive size, but File validates independently. Use current #78 filename-to-canonical-MIME convention; raw transfer is known-length octet stream with SHA-256. File validation must independently reject non-image spoofing; role admission checks allowed image format before claim.

Toolbar picker, pasted image bytes and file drops create client-local placeholders at valid mapped block positions. Multiple selections maintain intended ordering even if transfers finish out of order. Placeholder is not document JSON, preview, server draft or history. Typing/autosave continues during upload. If anchor is invalidated or ambiguous, stop and let user explicitly reselect insertion location or cancel (mechanics M79-03). Do not silently move it to current cursor. Failed stage shows Retry/Cancel. Transfer 100% is not Saved; wait for verification and durable commit. Local abandon of unresolved stage does not cancel a possible remote PUT or delete an uncertain claim; normal expiry handles unclaimed bytes (default 24h). Existing File recovery tracks uncertain physical attempts without finite time assumptions.

### Exclusive commit flow

```text
Toolbar/paste/drop -> placeholder -> prepare -> transfer -> verified
                                \-- normal text autosave continues
Verified -> acquire shared Note mutation lane + lock edits -> flush preexisting draft
         -> resolve mapped anchor -> candidate doc + frozen operation key/version
         -> Note PG transaction (lock Note -> assoc -> File -> attempt)
         -> validate current version, transition, verified image -> claim + attach
         -> save content/version + operation receipt -> commit
         -> reconcile exact outcome -> apply committed doc -> reset history -> unlock
```

One coordinator controls all Note writes (autosave, attachments, images, lifecycle). No independent autosave lane. Lock document/title/tag editing during dedicated commit, not hashing/transferring. Flush preexisting local changes first; candidate is derived from the saved baseline and current mapped position. Don't optimistically insert a persisted node; preserve placeholder until commit confirmed. Reconcile against **expected candidate**, not attachment-only baseline equality. Current `finishAttachmentMutation()` is not safe unchanged for image document mutations. Version conflict preserves local draft/staged File; use existing keep-local/load-server conflict UX, never silently merge. Any changed request after resolution requires new operation key. If outcome is uncertain, keep mutation fence until resolved or explicit guarded logout; network latency may prolong editing lock, accepted V1 limitation.

### Copy, deletion and history

Same-Note clipboard references may duplicate existing live INLINE_IMAGE IDs with no transfer. Reject cross-Note/stale/foreign IDs while preserving supported text where possible; actual clipboard image bytes follow upload flow, external URL embeds prohibited. No resurrection from clipboard or history. A move/reorder with no per-ID decrement is ordinary edit. Keep duplicate counts derived from full document; no additional count column.

The centralized ProseMirror transaction guard compares previous and proposed per-ID occurrence multisets for all document-changing pathways (Delete/Backspace, cut, replacement, paste, drag/drop, extensions, history). Intercept destructive proposal before applying it, display one accessible confirmation for the affected occurrences/files and all other selected content affected by replacement. Cancel retains exact document/selection/history. Keep old document visible while saving; prevent editing under a pending confirmed mutation; a stale candidate must not be blindly replayed after user edits or external change. Retry definitive failures only with a still-valid candidate; version conflict requires new confirmation of new destructive candidate. Cut must not remove before confirmation, and clipboard behavior must be safe on ordinary HTTP self-hosting (M79-03). One confirmed batch mutation, not per-file deletes. Remove one of multiple references keeps live File; zero references detaches and enqueues durable File cleanup in the same PG transaction. Physical cleanup is asynchronous; do not imply immediate physical erasure.

Successful dedicated image commit establishes new editor history baseline. Preserve normal text/format/move history between boundaries. Undo duplication that decreases counts goes through confirmation; history cannot reintroduce detached IDs. No permanent-file undo. Failed/cancelled operation must not reset history. Lifecycle Trash restore is independent of individual image deletion. Preserve editor identity, route and other pending placeholder anchors across any history reset.

### Rendering and recovery

Render originals in full-page editor via authenticated Blob resource loader, never persisted `src`. Original aspect ratio, no upscale, animated GIF allowed. Loading/failure/unavailable state stays at node position; editor offers accessible Retry, does not remove reference automatically. Reuse resources for same user/session+Note+File+variant, ref-count active consumers; original and thumbnail are distinct. No browser persistent data, cache, direct bucket URLs or service worker. Authorization on every backend read; owner + nontrashed Note + live correct association + matching document reference + claimed File + validated image format; ordinary routes deny pending/removed/broken/foreign/trashed. Recheck admission after opening source/processing before response as practical; admitted in-flight stream may finish, new request after removal/Trash denied. Archive stays editable; Trash preserves bytes/refs; restore same IDs and previous archived state. Clear resources on local detach/Trash, logout/session epoch change; no stale asynchronous display. Cross-tab revocation of already delivered bytes cannot be guaranteed.

On involuntary session loss, immediately hide previous content, abort local work, revoke URLs, clear binary Files, fence old responses. Stash owner-scoped in-memory draft and committed refs, persisted version, frozen mutation operation, pending descriptor/key/fileId and safe anchor. Reauth same verified user before showing recovery; reconcile uncertain mutation first, inspect verified stages, require reselect if transfer needs bytes (match size/hash). If anchor lost, explicitly reselect or abandon. Different user/explicit logout clears recovery; refresh/crash only committed server state survives, unclaimed stage expires. Reuse navigation guard for text, attachment and image work; wait/retry/stay; explicit discard only eligible uncommitted work; uncertain dispatched mutations cannot be silently discarded. Explicit logout warning notes server write may still commit. Existing native unload warning; no persistent draft queue.

## 5. API design

All routes base `/api/v1/notes`. Existing attachment `/files` contracts unchanged. Role derives from server route; no client role, owner ID, scope hash, storage URL or provider locator accepted. Reuse #78 canonical UUID/descriptor/version conventions, error mapping and typed upload snapshots.

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/images/policy` | Authenticated | Effective maxFileSizeBytes + JPEG PNG WEBP GIF only |
| POST | `/{id}/images/prepare` | Idempotency-Key, descriptor `{originalFilename, declaredContentType, expectedSize, expectedSha256}` | Existing upload snapshot |
| PUT | `/{id}/images/{fileId}/content` | Known positive Content-Length, octet stream | Existing typed transfer result |
| GET | `/{id}/images/{fileId}/upload` | — | Existing role-scoped upload snapshot |
| POST | `/{id}/images/{fileId}/finalize` | Operation Idempotency-Key + X-Expected-Version + `{content: document}` | Mutation outcome (M79-02) |
| POST | `/{id}/images/remove` | Operation Idempotency-Key + X-Expected-Version + `{content: document}` | Mutation outcome (M79-02) |
| GET | `/{id}/images/{fileId}/content` | — | Stream original image bytes, validated MIME, safe inline disposition |
| GET | `/{id}/images/{fileId}/thumbnail` | — | Generated bounded static image, not original |

Both image read endpoints: `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, safe content disposition, correct media type; no arbitrary image URL or raw HTML. Stream original without whole backend heap buffering. No S3 calls inside transaction. Responses use existing RFC 9457 policy: 400 invalid request/schema, 401 session failure, generic 404 absent/foreign/wrong-role/nonlive/trashed/missing bytes, 409 version/idempotency/transition conflict, 413 upload size, 415 unsupported type, 503 transient storage/resource saturation. Exact thumbnail resource-limit response and image mutation DTO are defined by approved M79-02/04; no client inference from generic 409. Existing Note summary/detail additive `imageCount` = full-document occurrence count, independent of regular `attachmentCount`; all responses consistent, no per-card File lookup for counts (M79-05).

### Document validation

Example node:

```json
{"type":"image","attrs":{"fileId":"550e8400-e29b-41d4-a716-446655440000","alt":"PostgreSQL replication architecture"}}
```

Only allowed node keys/type and attributes. No source URL, bytes, marks, arbitrary attrs or children. Mandatory canonical UUID, optional bounded plain-text alt. Image-only doc meaningful, title fallback UI only. Existing 1,048,576 serialized bytes, 10,000 nodes, depth 32 and existing mark/value budgets remain. Shared rich-text helpers must remain safe for Tasks and other consumers; do not turn on Note-only image embedding in Task editors. Placement/alt specifics in M79-01. A normal Note create cannot contain image references because no Note-bound live association exists; FILE_FIRST creates parent without images. Server validates document plus references at application boundary, not only syntax. Reject malformed, unclaimed, unrelated, wrong-role, pending or detached IDs. Validate all referenced IDs, not just newly added ones; batched lookups under Note lock; no direct File internals.

| Transition | Ordinary PATCH | Dedicated finalize | Dedicated remove |
|---|---|---|---|
| Same counts (move/reorder/text) | yes | only as part of valid insertion | no-op not a removal |
| Increase occurrences of live same-Note ID | yes | no unrelated increase (M79-02) | no unrelated increase (M79-02) |
| Introduce staged ID | no | exactly target verified File | no |
| Decrease any ID's count | no | no | yes, confirmed |
| Foreign/wrong role/detached ID | no | no | no |

Validation cannot infer whether an arbitrary client truly displayed a UI dialog; dedicated endpoint is explicit removal intent and authorization/version check. No frontend-only security guarantee. Apply Note update and claim/detach with existing Note→association→File locking, deterministic ordering of multiple association locks; File MANDATORY DB mutations, NEVER transfer/inspect/openRead outside transaction. No object-store I/O under locks, no compensating deletion for uncertain commits. Archive/Trash transitions remain existing lifecycle, no business status enum.

## 6. Idempotency and transaction contracts

Prepare key remains logical upload identity separate from operation key. Receipts are Note-owned, minimal metadata (operation UUID, Note, kind, request fingerprint, committed version, timestamp), atomic with mutation. Replay exact frozen request returns evidence of original committed version and current authoritative Note; never increment version/reapply or resurrect. A retry with same expected version already conflicts if version advanced without a receipt; the receipt resolves ambiguity about **which operation** committed, particularly nonfinal occurrence removal where File remains claimed. Never rely on lifecycle or count alone as proof. Same key changed request 409. Fresh key stale version 409, even when File currently live. Authenticate/authorize Note before exposing receipt; absent/foreign/trashed no disclosure. Current snapshot newer than committed version triggers existing conflict/reload handling if needed, not replacement of newer local edits. No receipt for failed transaction. Retention/key/fingerprint/response details M79-02. No receipt document snapshots and no generic global idempotency framework. Future permanent parent deletion must account for receipts and association FK semantics; no new Epic #9 implementation here.

Finalize new effect: lock owned Note and association, check expected version, validate candidate and transitions, verify pending target and approved format using File API, claim exactly once; activate association, persist document and version, receipt. No new effect on expired/removed/claimed-without-consistent-binding. Remove new effect: lock Note and affected associations in deterministic order, validate old/new counts/version and live IDs; request cleanup only for counts reaching zero, mark removed; persist candidate/version and receipt atomically. Note version increments exactly once per successful mutation; no increment for prepare/transfer/inspect/reads or exact replay. Rollback tests must prove original document, association, File and receipt state all unchanged on failure. Existing #77 worker owns actual physical removal and UNKNOWN tracking.

## 7. On-demand thumbnails (D79-10)

Actual generated thumbnails, not CSS-scaled originals. Read original through authorized File API outside DB transaction; decode safely within bounded resource policy, resize to fit 480×360 without upscaling, preserve aspect ratio/transparency, static first frame for GIF; exact codec/output/resource choices M79-04. Return bounded generated bytes; never silently serve huge original as fallback. Failure returns safe unavailable/retry state, doesn't block Note save/open. No derivative storage object, persistent cache, new schema, jobs, CDN or migration/backfill. #101 owns future persisted derivative strategy, including durable recovery and retention. Same HTTP endpoint can later retrieve stored representation without changing Note JSON or UI.

Card preview: preserve current prefix builder limits (520 text characters, six top-level blocks, 16 KiB serialized) and 440px overall / 265 desktop / 240 mobile preview visual cap. Preserve document order including image-first and image-only notes, don't look ahead or promote later images. Only first two eligible image occurrences within bounded visible card content fetch thumbnail; no fetch for clipped/outside-preview nodes, keep in-position fallback. Dedup same variant+File while mounted; no interactive nested buttons in native linked cards. List view does not request thumbnails. Image indicator is total occurrence count across full document, not thumbnail count, and separate from attachments. Avoid N+1 query or unnecessary original-byte read. Current NotePreviewBuilder and safe NotePreview renderer require image support; test truncation in nested containers and grapheme boundary regression. If real decoder safety/compatibility evidence fails, stop for design review, not silent dependency upgrade or downgrade to originals.

## 8. Component boundaries and deliverables

Backend: NoteContentPolicy and NoteCommandService protected transition checks; Note-owned shared role-aware prepare/admission/transfer/inspect primitives preserving existing attachment public contracts; dedicated image application/controller services and DTOs; receipt entity/repository and Flyway migration; summary/detail count mapping; bounded thumbnail generation component consuming only authorized File API. Prefer focused refactor of existing NoteAttachmentTransactions/Service and file binding rather than duplicate implementation. File module may need a minimal reviewed additive format-aware contract if existing API cannot safely prove image-only admission before storage; no File internal repository access or storage protocol change. Existing `note_file` table reused. No new role column or reference-count table.

Frontend: Note-local Tiptap image extension and transaction guard, mapped decorations, image upload coordinator using shared #78 hash/queue/lane, image API client, resource loader and NodeView, scoped recovery and navigation integration, card preview renderer and counts. Shared rich-text components opt into Note-only image support; no feature bleed. Preserve existing canonical route/editor instance, stable pending anchors, autosave save status, tag handling, attachment Files section, theme and accessibility. Reuse #68 styling and confirmation components; dialog defaults Cancel focus, focus restored, Escape/Cancel, live progress and failure state. Do not add #80 attachment previews. Query invalidation must be owner-scoped, version-monotonic and no stale response count regression.

## 9. Delivery slicing and verification

Recommendation: retain #79 as one integrated V1 issue with sequential reviewable checkpoints and one PR, as approved in D79-12. Core schema, transition validation, atomic mutations, frontend guard and history are coupled; splitting backend vs frontend into independently merged incomplete features would risk unsafe transitions and increase coordination. On-demand thumbnails are the only meaningful separable vertical slice, but current POM already includes TwelveMonkeys `imageio-webp` 3.15.3, so an extra processing dependency is not yet justified. Keep thumbnail implementation a dedicated checkpoint with early proof gate; if existing decoder support/resource safety cannot be demonstrated, present a focused V1 child-story proposal for owner approval. Do not create subissues merely for code layers. #100 mobile and #101 post-V1 persistent derivatives are already independent. No new subissue created in this draft.

Proposed execution checkpoints (not detailed task plan):
1. Baseline/approved mockup review and decoder proof; schema and reference transition protections including existing Notes/Tasks regressions.
2. Role-aware image policy/prepare/transfer/inspect, durable receipt migration, atomic finalize and removal incl. security/fault integration.
3. Editor extension, placeholder mapping, copy/drag/keyboard/transaction guard, exclusive mutation lane, history, first-image Note creation, recovery/session/navigation.
4. Authorized original + generated thumbnail resources, card prefix/occurrence counts, list no-fetch, performance and security tests.
5. Lifecycle, mixed Note, fault/race, accessibility and full regression verification; evidence; single PR and hosted CI.

Mandatory verification matrix:
- Unit: strict JSON keys/attrs/placement/UUID/budgets/image-only, text grapheme and list/table/quote semantics, occurrence multiset transitions, fingerprints, receipt replay, clipboard parsing, anchor mapping/order, history boundaries, resource refcount/fences, dimension/pixel/output checks, aspect/transparency/static GIF/WebP and failures.
- Integration: real PostgreSQL transactional proxies, rollback after claim/detach and receipt insert; concurrent finalize/removal/ordinary PATCH, stale versions, exact key replay with later edits, cross-Note key conflicts, duplicate first/final removal, owner/role/pending/foreign/trashed denied, archive/Trash/restore image-only and mixed (including attachments), File lifecycle/version no-op, raw transfer limits/checksum/format, real SeaweedFS faults and lost responses, existing #77 worker cleanup; no weakened UNKNOWN guarantees. Verify no S3/network in PG transactions, resource/stream closure, generation concurrency and authorization recheck. Distinguish actual tests from mocks.
- Frontend deferred-promise/component: upload + typing + autosave + attachment/lifecycle contention, no lost edits, route replacement, multiple positions, cancellation/failed/expired states, confirmed replacement/cut/batch/keyboard/history, stale candidate, unknown commit lock, same-user resume and different-user isolation, session stale responses and URL revocation, list no fetch / late image no fetch / card cap / no nested controls.
- Browser: real end-to-end editor flows on desktop 1440×900 and tablet 768×900, supported formats, first-image creation, mixed/duplicate images, upload Retry/Cancel, keyboard and focus, existing insecure HTTP LAN behavior (no reliance on secure-context crypto/clipboard APIs), auth boundaries, thumbnail evidence, archive→Trash→restore. Use actual fixtures, distinguish mocked browser API tests from real-provider integration. Compare with #68 screenshots; record actual evidence and limits, both themes as applicable. Genuine 390×844 shell acceptance deferred to #100, updated 2026-12-05; do not claim passed or change global sidebar here.

Before implementation: owner approves this spec plus mechanical choices; invoke Superpowers writing-plans, then execute approved plan using executing-plans, TDD, verification-before-completion and required frontend testing skill. Read `server/AGENTS.md`, `client/AGENTS.md`, current engineering docs, CI, ADR and screenshots. Normal checkout only, no worktrees/subagents/delegation including review. Verify clean checkout and latest master base, stop if approved contracts diverge. Red/green per task, targeted regressions, cohesive commits, inline review. Do not auto-merge.

Local CI-equivalent gates (current `.github/workflows/ci.yml`): Java 25/Docker, server `./mvnw -B -ntp verify dependency:build-classpath -DincludeScope=test -Dmdep.outputFile=target/sonar-test-classpath.txt`; verify JaCoCo XML, classpath and class directories; Node24, client `npm ci --legacy-peer-deps --ignore-scripts`, `npm run verify`, `npm run test:e2e:install`, `npm run test:e2e`. Record all results, existing failures vs regressions, coverage artifacts. Open exactly one implementation PR only once local gates pass; all actual required hosted CI and SonarCloud checks on final HEAD green, resolve actionable findings, no weakening tests/coverage/gates. Final evidence includes SHA, run links, test results and limitations. Human review before merge.

## 10. Approved mechanical decisions — implementation proof gates remain

The owner approved M79-01–08 on 2026-12-05. These choices make the design executable; conditional feasibility, compatibility and safety checks still must pass. Do not substitute an alternative without review.

| ID | Approved choice | Reason / proof required |
|---|---|---|
| M79-01 | Note-only block atom, no marks/children; allowed where existing block schema permits (doc, list item after mandatory paragraph, blockquote and table cell/header; not paragraph/heading/code or table structural nodes). Canonical lower-case UUID; optional alt ≤512 UTF-16 code units, plain text/no control chars, omit or normalize empty consistently; user-editable accessible alt, fallback to safe original filename (if available), otherwise `Note image`. | Match current block grammar; avoid arbitrary HTML and unbounded metadata. Renderer must obtain fallback filename safely (M79-05) and not enable Task image nodes. |
| M79-02 | Note-owned receipt table (operation UUID PK, note_id FK, kind FINALIZE/REMOVE, SHA-256 canonical request fingerprint, committed_version, created_at), retain for Note lifetime incl. Trash; no TTL or snapshot. Bind fingerprint to kind, Note, target File where applicable, expected version, canonical validated candidate; exact replay returns `{committedVersion, note: NoteDetail}` after current authorization. New effect finalize adds exactly one occurrence of target ID, all existing counts unchanged; remove must reduce ≥1 count, no increases/new IDs. Candidate may contain accompanying selection replacement text; server checks version/transition, not UI provenance. | Deterministic replay even with later edits; no double version increment. Future Epic #9 explicitly handles receipt FK/retention before parent deletion. Canonicalization, lock ordering and cross-Note key collision test in detailed plan; no raw request snapshot. |
| M79-03 | Reuse combined max 3 active image+attachment upload pipelines, one 1 MiB-chunk hash in flight; ordered mapped decorations, stale/lost anchor requires explicit new location or cancel. Clipboard same-Note safe internal format with ownership check; foreign refs stripped, supported text retained, no external img import. Lock confirmed candidate before flush/commit; cut must preserve copy semantics, only allow cut removal when safe clipboard operation can be established; otherwise explain and offer confirmed Delete. Do not require secure-context Clipboard API on LAN. | Reuse #78 limits, avoid independent queues; protect candidate, preserve copy behavior. Prove actual ProseMirror history/selection and decoration mechanics, including pending placeholders through reset, before coding full editor. |
| M79-04 | Use Java ImageIO with already pinned TwelveMonkeys WebP 3.15.3 for reads and JDK JPEG/PNG/GIF readers; bounded temp file/seekable stream, no new dependency if proof passes. Output PNG (preserves transparency), maximum 1 MiB encoded, static first frame, 480×360. Preflight source ≤100 MiB (existing verified ceiling), each dimension ≤8192 and total ≤16 megapixels before decode; request source subsampling when safe, check actual decoded size; max 2 generation jobs per server process, fail fast 503 when saturated; over-limit/unsupported decode safe 422 unavailable, never return original bytes. Clean temp/readers/streams on all exits; no persistent derivative/cache. | Conservative proposed V1 budgets, not benchmarked. Decoder must handle valid JPEG/PNG/WebP/GIF fixtures incl. alpha, GIF first frame and orientation; prove bounded allocation, pathological/malformed inputs, concurrency and output. Do not claim a hard CPU deadline from Future.cancel or dimension check; use configured storage timeouts, no unbounded queue. If decoder or limits insufficient, stop for owner review and consider V1 thumbnail child issue. Library version/compatibility/advisory review and actual proof pending. |
| M79-05 | Add `imageCount` to summary and detail from validated JSON (summary computation uses full document or batched DB projection, no per-image lookup); add minimal owner-scoped image metadata for editor if necessary (prefer existing authorized content response filename and safe content-disposition parsing; alt fallback generic until available). No separate metadata listing unless evidence requires it. Keep list file count design unchanged. | Preserve API additivity and no count drift. Verify collection query/payload behavior and accessible filename fallback without per-card metadata fetch. |
| M79-06 | Use Note/workspace-local resource loader keyed by owner/session epoch, Note, fileId, variant; maximum 3 concurrent original/thumbnail fetches combined per active workspace, visibility and ref-count cleanup, no stale cache reuse after detach/Trash/logout; card noninteractive placeholder only, editor explicit retry. Use existing Axios 401 handling plus response generation checks. | Bound network buffering; don't retain binary data outside mounted active consumers. Actual decoded memory depends on source image; thumbnail limits are separate from original upload/render. |
| M79-07 | Reuse existing #78 pruning/expiry/creation mechanisms for INLINE_IMAGE without new scheduler; shared Note mutation-lane refactor limited to role/document-aware admission and reconciliation, not generic framework. Add frozen image operation and recoverable staging descriptors to existing provider (in memory only); no new global store. | Existing Note and File recovery guarantees remain authoritative. Review actual File API to ensure role-specific verified format enforcement; if a contract change is required, approve separately. |
| M79-08 | Keep one #79 PR and five checkpoints in §9; decoder proof before main implementation, no subissues unless demonstrated independent blocker; use established branch/path naming. | Core work strongly coupled; existing codec reduces expected thumbnail overhead. Revisit if actual proof fails; #101 remains post-V1 and #100 mobile deferral already tracked. |

## 11. Review and handoff status

- D79-01–12, M79-01–08 and consolidated design: approved 2026-12-05.
- #101 created as explicitly requested; persistent derivative design deferred beyond V1.
- #100 updated with #79 390×844 acceptance handoff; no mobile test claimed passed.
- Owner approved the companion implementation plan, dedicated branch publication and Luna handoff on 2026-12-05. No production code, architecture/PRD source edits or additional subissues are part of this documentation handoff.
- Remaining proof/verification: actual approved screenshot gallery inspection, current checkout and decoder capabilities/resource safety, exact receipt schema/fingerprint and DTO, shared rich-text/editor transaction behavior, File API verified format admission, current security/dependency advisory checks, detailed tests. No implementation test results are claimed.
- Companion plan: `docs/superpowers/plans/2026-12-05-issue-79-note-inline-images.md`. Plan approved for publication and execution; do not silently choose alternatives when a proof gate fails.
