# Issue #80 — Safe attachment previews and original downloads

| Field | Value |
|---|---|
| Status | Owner-approved design (2026-12-13); implementation plan and publication pending |
| Date | 2026-12-13 |
| Story | [#80 — Notes attachment previews](https://github.com/krishna916/horizon/issues/80) |
| Parent | [Notes Epic #4](https://github.com/krishna916/horizon/issues/4) |
| Reviewed application baseline | `73d3ffb0d008712ad8fae691b1ea51cd2e83b8d5` (`master`) |
| Decision approvals | D80-01–10 and M80-01–08 approved individually/in batch in brainstorming |
| Design approvals | Owner approved consolidated specification, all 14 catalogue IDs/levels, and C80-01–03 on 2026-12-13 |
| Intended repository path | `docs/superpowers/specs/2026-12-13-issue-80-attachment-previews-design.md` |
| Intended implementation plan | `docs/superpowers/plans/2026-12-13-issue-80-attachment-previews.md` |

This document specifies what #80 delivers. It is not the executable task plan, code, or evidence of successful implementation. Design approval does not authorize repository mutation or implementation; plan and publication approval remain separate. All references to successful tests below are acceptance obligations, not results.

## 1. Objective and scope

Let owners inspect finalized, regular Note attachments in the existing full-page editor without losing their writing position, exposing private storage, executing uploaded web content, or introducing document conversion infrastructure. Preserve original download for every approved format, even when preview is unavailable. A preview is a temporary, read-only view of file bytes, not an editable Note or a new route.

In scope:
- Filename-triggered #68 attachment modal, supported image/PDF/Markdown/Mermaid renderers, download-only informational modal, loading/failure/retry/download states, accessible interaction and responsive modal.
- Dedicated authenticated Note preview route; shared and strengthened existing attachment read authorization and original-download path.
- Restricted Markdown, sandboxed Mermaid, preview limits, transient resource ownership, security and concurrency tests, visual and browser evidence.
- Desktop/tablet integrated acceptance and independent 390px modal verification; explicit handoff of integrated 390px editor acceptance to #100.

Excluded: inline-image preview UI expansion (#79), Note quick-preview/sidebar, Task attachments or Task status changes, rich-text Markdown/Mermaid authoring, Office/TXT/CSV rendering, OCR, filename/attachment-content search, public links, cross-Note references/sharing, standalone File workspace, conversion services, persistent derived previews, external resource proxies, range/progressive preview infrastructure, global shell redesign, new database lifecycle states or migrations, unrelated refactoring.

## 2. Source reconciliation and current baseline

| Source | Binding implication |
|---|---|
| [PRD-005 Notes](https://github.com/krishna916/horizon-knowledge-store/blob/main/10-Product/V1/PRD-005%20Notes.md), FR-017–018, Files and inline images | Direct full-page editor; private file-only modal; preview formats and original downloads; independent retry; no authoring. |
| [PRD-000 V1 Scope](https://github.com/krishna916/horizon-knowledge-store/blob/main/10-Product/V1/PRD%20000%20Horizon%20V1%20Scope.md), Notes and navigation | Preserve Notes scope and Task panel-first exception; no PKM or expanded Files workspace. |
| PRD-009 Navigation, PRD-008 Trash, PRD-006 Search | Preserve canonical Note routes and editor context; trashed Note ordinary file routes inaccessible; no attachment search. |
| [ADR-010](../../architecture/adr/ADR-010-shared-file-object-storage.md), §§2, 6.2–6.3, D76-07A amendment | Note owns business authorization and presentation role; File owns validated bytes and storage lifecycle; use `file.api` only. |
| [#68 design spec](../../design/notes-workspace/DESIGN-SPEC.md), [mockup](../../design/notes-workspace/mockup.js), [verification](../../design/notes-workspace/VERIFICATION.md) | Existing filename-driven modal; filename/type/size, original download, failure/retry, native modal semantics and both themes. |
| [#78](https://github.com/krishna916/horizon/issues/78), [#79](https://github.com/krishna916/horizon/issues/79) | Preserve upload, remove, read, autosave, image integration and existing tests; harden regular attachment read with #79 post-open admission pattern. |
| [#100](https://github.com/krishna916/horizon/issues/100) | Global shell owns mobile editor usability. Existing deferrals are #78 and #79 only until #80's approved handoff is published. |
| [Repository context index](../../ai/INDEX.md), root/client/server AGENTS, ENG-001/002 | Modular monolith, repository-scoped ownership, RFC 9457, feature-local UI, existing testing and escalation rules. |

The live knowledge-store PRD-005 and PRD-000 already include D76-07A: default maximum upload 20,971,519 bytes; deployment-configurable through 104,857,600 bytes inclusive; previously verified files stay valid if the limit is lowered. Earlier project-source copies still show the historical strict 20 MiB policy. Do not revert the amendment or change upload limits. Preview-specific limits below are a new, owner-approved presentation policy. The PRD promises original downloads and describes recoverable preview failures; D80-06/D80-09 explicitly refine this with bounded previews and no futile retry for deterministic restrictions. No conflict requires Task status or schema changes.

Current code observations:
- `NoteAttachmentController` already streams original downloads with verified types, attachment disposition and private/no-store headers. `NoteAttachmentService.openDownload` reauthorizes before storage open and compares metadata, but does not reauthorize after open. `NoteImageReadService.openOriginal` closes the stream on failed post-open authorization. `NoteAttachmentTransactions.authorizeLiveAttachment` uses current-user scoped Note/association repository locking and requires live `ATTACHMENT` role.
- `client/src/note/attachments/AttachmentRow.tsx` currently renders a static filename plus Download/Remove. `NoteFilesSection.tsx` owns download cancellation and object URL handoff. `attachmentApi.ts` uses shared Axios. `api-client.ts` captures session epoch for 401 handling; `sessionRuntime.ts` exposes epoch and owner revision.
- Notes uses native HTML `dialog` with `client/src/note/useNoteModal.ts`, not a Radix dialog wrapper. Existing hook manages modal open/cancel, focus and restoration. Iframe focus needs actual browser verification.
- `FileProperties` enforces default image validation ceilings (8,192 per dimension, 16 million pixels, 100 frames, 64 million cumulative pixels) and PDF page ceiling (1,000). These are existing upload validation ceilings, not changes in #80.
- Existing PDF validator rejects encrypted files, excessive page count, several active/embedded content keys and JavaScript/Launch actions. It is not proof that all external PDF actions or native viewer behavior are safe. See feasibility gate.
- Existing Playwright mocked and real suites plus `e2e-coverage` gate are installed. No `client/e2e/catalog/stories/80.yaml` was found at reviewed baseline.

## 3. Approved approaches and decisions

| Decision | Approved approach | Alternatives considered / rationale |
|---|---|---|
| D80-01 B | Dedicated `/preview` endpoint; shared authorization | Reusing download response or mode parameter would blur delivery policies. |
| D80-02 B | Authenticated Axios Blob fetch and browser-native PDF | Direct iframe fetch bypasses Axios session handling; PDF.js adds maintenance. |
| D80-03 B | `react-markdown` + `remark-gfm` | Tiptap read-only couples to editor; HTML-string conversion increases sanitization burden. |
| D80-04 B | Opaque-origin sandboxed Mermaid iframe, strict mode and restrictive CSP | Main DOM renderer weaker isolation; backend rendering adds infrastructure. |
| D80-05 B | Clickable HTTP(S) links; no automatic external resources | Fully inert links reduce utility; resource resolution adds privacy/authorization complexity. |
| D80-06 B | Independent format/complexity budgets | Upload-only bounds do not constrain rendering; progressive rendering premature. |
| D80-07 A | Dialog-scoped fresh fetch, deterministic cleanup | Note/session cache increases memory and stale private-data risk. |
| D80-08 B | Harden both attachment read paths with final admission | Unchanged #78 leaves a larger race window; long locks during streaming are unacceptable. |
| D80-09 A | #68 filename-driven modal, including download-only informational view | Preview-only filename action or extra eye icon deviates from approved interaction. |
| D80-10 B | Full desktop/tablet, independent mobile modal, integrated mobile handoff | Fixing shell here expands scope; deferring all mobile work increases rework. |

Mechanical approvals:

| ID | Approved decision |
|---|---|
| M80-01 | RFC 9457 preview errors and Note-local 422 codes |
| M80-02 | Verified media types, safe disposition, private/no-store and nosniff |
| M80-03 | Note-owned controller/service/policy, no File API or database change |
| M80-04 | Feature-local frontend components and native dialog reuse |
| M80-05 | Three approved direct dependencies, bounded exact-version selection and feasibility gates |
| M80-06 | Inclusive preview budgets, including standalone Mermaid byte cap |
| M80-07 | Six checkpoints and existing test tooling |
| M80-08 | Branch/path, inline execution governance and #100 handoff |

Detailed contracts follow.

## 4. User experience and acceptance states (UX01–17, RS01–10)

Use #68 artifacts as the visual source of truth, not brainstorming illustrations. Review [08-markdown-mermaid-preview.jpg](../../design/notes-workspace/screenshots/08-markdown-mermaid-preview.jpg), [09-preview-failure.jpg](../../design/notes-workspace/screenshots/09-preview-failure.jpg), [10-pdf-preview.jpg](../../design/notes-workspace/screenshots/10-pdf-preview.jpg), and [17-mobile-files.jpg](../../design/notes-workspace/screenshots/17-mobile-files.jpg). Read mockup and verification source; inspect actual images locally before implementation. Prototype sample PDF page and simulated failure controls must never ship.

```
Files: filename button             [Download] [Remove]
                       |
                       v
+--------------------------------------------------+
| Original filename                            X  |
| Format · size · Read-only preview / Download only|
|--------------------------------------------------|
| Scrollable content / loading / error / info      |
|                  [Retry preview if recoverable] |
|--------------------------------------------------|
|                           [Download original]    |
+--------------------------------------------------+
```

Finalized regular attachment filename opens one modal. Pending/failed upload cannot open preview; keep existing upload retry and removal controls. All finalized attachments retain direct row Download and confirmed Remove. Download-only formats open informative modal without preview-byte request. Oversize supported formats may be rejected using known metadata, backed by server enforcement; do not fetch just to reject. Keep filename, verified type/size and original download action accessible. No new browser-history entry. No Note mutation/version/timestamp changes from reads or modal actions. Opening/closing/retrying does not reset editor, unsaved edits, caret or scroll; existing save/upload workflows stay independent.

| State | Preview behavior | Download behavior |
|---|---|---|
| Loading | Cancellable request; no duplicate retry; Close available | Independent fresh request available |
| Ready | Read-only render | Available |
| Network/temporary server error | Error and Retry in same modal | Available |
| Download-only / size exceeded / unsupported viewer | Honest informational or deterministic unavailable state; no futile retry | Available |
| Invalid/restricted Mermaid or complexity exceeded | Local failure for embedded diagram; standalone failure in body; source displayed only as inert text if shown | Available |
| Missing/inaccessible resource | Generic unavailable; Retry may recheck; no claim that file still exists | Independently authorized; may fail |
| Session transition/expiry | Close, invalidate, delegate to existing session flow | No further application handoff under stale identity |
| Download failure | Keep successful preview; actionable download error | Retry download; no false claim of disk save |

A localized embedded diagram failure must preserve the rest of Markdown. The D80-04 illustrated Retry/Copy source is reconciled with D80-06/D80-09 retry eligibility in §11. Do not add authoring controls. If a document exceeds the Markdown-wide render budget, show honest failure rather than silently truncating it. For more than 20 embedded diagrams, retain surrounding Markdown and bound rendering (excess diagrams show localized unavailable state; see approved clarification in §11); do not exceed the approved total budget. See §11 for approved clarifications.

Reuse `useNoteModal` and native `dialog` with existing buttons/tokens. Initial focus on safe reachable control; native modal semantics, accessible name/description, live loading/errors, visible focus, Tab/Shift+Tab containment, Escape and explicit Close, restore focus to triggering filename or safe fallback if removed. Embedded iframe keyboard behavior must be verified; don't claim browser-native Escape works without testing. No new global modal abstraction or unrelated changes to removal dialogs. Honor reduced motion and both themes.

### Responsive scope

| Viewport | Required verification |
|---|---|
| 1440×900 desktop | Integrated Note editor → all modal states → download/close and editor context |
| 768×900 tablet | Integrated workflow; all required controls and content |
| 390×844 mobile | Independent responsive modal in real browser; actual integrated editor workflow deferred to #100 |

Bound modal width/height to viewport; header/Close and footer/Download reachable; content scrolls independently. Fit images preserving aspect ratio; PDF occupies viewer area; wide tables, code and diagrams contained in local scrolling. Do not hide overflow to mask lost controls. Existing global sidebar/header must remain unchanged. If opening through current mobile editor is blocked by shell, use isolated component harness only for modal evidence, clearly labeled; never claim full mobile acceptance. Native PDF fallback means honest unsupported/unavailable UI plus original download, not static sample or a new rendering library. Both themes and actual screenshot evidence are required. Record limitations of browser/platform and accessibility checks.

## 5. API and backend design (AUTH01–14, M80-01–03)

`GET /api/v1/notes/{id}/files/{fileId}/preview` (BIGINT Note ID, canonical File UUID). Existing `GET .../download` contract remains; no new public File endpoint. Both read through Note-owned controller/service, existing authorization transactions and File public API. No write transaction spanning object I/O. No direct repository access across modules.

### Shared admission sequence

1. Require authenticated user via existing `CurrentUserProvider` and security chain. Repository-scoped ownership and non-trashed Note check, finalized live `ATTACHMENT` association, exact Note/File/role scope. Capture reference and attached-at identity. Archive and Inbox do not deny access.
2. `file.api` inspect scoped File snapshot; require expected identity, `CLAIMED` lifecycle, positive verified length, validated format and filename. Never trust client suffix or declared MIME. Reject absent/inconsistent metadata safely.
3. Only for preview, check allowlisted format and corresponding byte budget after authorization, before provider stream open. No policy details to unauthorized callers. If policy rejects without opening stream, recheck admission to avoid disclosing an association already invalidated during inspection.
4. Retain existing pre-stream Note reauthorization and compare association identity. Open provider stream through `file.api` outside Note transaction; require equality with inspected metadata.
5. Reauthorize after opening stream (pattern from #79), compare admitted reference/attached-at identity. If no longer allowed or metadata inconsistent, close stream and fail closed; close on exceptions, completion and disconnect. Set successful headers only after checks.
6. Stream verified original bytes. No long-held DB locks, per-chunk authorization, distributed locks, new storage subsystem or mutation of Note. A read admitted before later removal may already be delivering bytes; no retroactive erasure guarantee. If provider fails after HTTP commitment, terminate the incomplete response rather than attempting to write a second JSON response.

### HTTP contract

| Status | Outcome |
|---|---|
| 200 | Verified authorized bytes |
| 400 | Invalid request parameters using existing validation conventions |
| 401 | Unauthenticated, existing session handling |
| 404 | Foreign/wrong Note or File, non-live/removed/pending/expired/wrong role, trashed, missing object or inconsistent inaccessible data; generic owner-safe response |
| 422 | Authorized preview-only restriction (unsupported format/size) |
| 503 | Temporary storage unavailability |
| 500 | Unexpected internal error, sanitized existing handler behavior |

Use Note-local `NoteAttachmentPreviewException` and existing `NoteExceptionHandler`, RFC 9457 Problem Details, `code: PREVIEW_FORMAT_UNSUPPORTED` or `PREVIEW_SIZE_LIMIT_EXCEEDED`. Example:

```json
{"title":"Attachment Preview Unavailable","status":422,"detail":"This attachment exceeds the preview size limit.","instance":"/api/v1/notes","code":"PREVIEW_SIZE_LIMIT_EXCEEDED"}
```

Do not add these reasons to shared File exception enum or alter upload 413/415 behavior. Existing owner-safe 404 convention remains; do not expose foreign metadata, raw paths, storage exception details or provider URLs. Distinguish preview errors using status/code rather than parsing prose. Blob error bodies must be decoded safely and bounded; never render raw error HTML. Frontend must fail safely if response type, size or content is unexpected. Original downloads remain possible independently of preview restrictions, but still require fresh authorization and actual storage availability.

### Successful response headers

| Verified format | Preview content type | Preview disposition | Original download |
|---|---|---|---|
| JPEG/PNG/WebP/GIF | `image/jpeg`, `image/png`, `image/webp`, `image/gif` | inline | existing verified type, attachment |
| PDF | `application/pdf` | inline | existing verified type, attachment |
| MD | `text/plain; charset=UTF-8` | attachment | `text/markdown; charset=UTF-8`, attachment |
| MERMAID (.mmd/.mermaid) | `text/plain; charset=UTF-8` | attachment | existing plain text, attachment |
| DOCX/XLSX/PPTX/TXT/CSV | no preview bytes (422) | none | existing verified type, attachment |

Set `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, verified `Content-Length` and safely encoded original filename via established ContentDisposition builder. No untrusted active HTML/SVG/executable serving. Preserve global Spring Security protections. Do not assume headers on original HTTP response carry to a newly created Blob URL. Exact preview renderer security controls tested in browser. No S3 URL exposure, presigned URLs, public objects, new migrations, File public-contract changes, or reapplication of current upload threshold to historical verified bytes.

### Backend ownership and files

In `server/src/main/java/com/krishnamurti/horizon/note/`: modify `web/NoteAttachmentController.java`, `web/NoteExceptionHandler.java`, `application/NoteAttachmentService.java`; reuse `application/NoteAttachmentTransactions.java`. Add `application/AttachmentPreviewPolicy.java` and `application/NoteAttachmentPreviewException.java` (approved conceptual names; exact placement consistent with existing modules). Reuse File module API. Do not introduce general renderer strategy registry or cross-module shared business workflow. Use existing Java/Spring standards and repository locking order. Tests target `NoteAttachmentDownloadIntegrationTest`, new preview integration tests, deterministic post-open race checks and policy boundary tests. Final task plan maps exact test files and commands.

## 6. Frontend design and resource ownership (D80-02–07, M80-04–06)

Feature-local ownership under `client/src/note/attachments/`:

```
AttachmentRow.tsx                  # filename trigger and existing actions
NoteFilesSection.tsx               # selection, modal integration, download coordination
attachmentApi.ts                   # authenticated preview Blob call
preview/
  AttachmentPreviewDialog.tsx      # native modal and render/failure state
  useAttachmentPreview.ts          # request generations and cleanup
  attachmentPreviewPolicy.ts       # format/byte rules and response validation
  ImagePreview.tsx                  # verified image Blob display
  PdfPreview.tsx                    # native viewer and fallback
  MarkdownPreview.tsx               # restricted document rendering
  MermaidPreview.tsx                # shared diagram UI/isolated frame lifecycle
  mermaidSandbox.ts                 # trusted sandbox integration
  ...                               # exact bundled sandbox entry assets, tests in plan
```

These component responsibilities and filenames are approved M80-04; exact sandbox build mechanics must pass feasibility. Follow named exports, type-only imports, feature API clients, existing UI primitives and testing conventions. Do not create shared abstractions without demonstrated reuse or change #79 inline-image cache behavior. Only new direct production dependencies permitted are `react-markdown`, `remark-gfm`, `mermaid`. Luna selects compatible stable, exact-pinned versions after reviewing peer compatibility, advisories, licenses and transitive impact; commit lockfile. No forced peer overrides, unrelated upgrades, prereleases, PDF.js or additional direct production dependencies without owner review. Load Markdown and Mermaid implementation on demand; document bundle evidence.

### Dialog-scoped lifecycle (RL01–15)

Capture Note ID, File ID, session epoch, owner revision and unique request generation at each open or retry. Use shared Axios with credentials and `AbortSignal`; validate actual response Blob size, expected verified format/media type and completeness before exposing to renderer. Do not use metadata alone as proof of safe response. Abort when observed transfer exceeds its approved limit where the transport permits; reject unexpected or oversized final payload independently. Decode text only after byte validation. Never use untrusted response as HTML or navigate to it as an app document.

One active preview; no retained preview byte cache. Do not put private bytes or source into TanStack Query binary cache, local/session storage, IndexedDB, service-worker cache or persistent previews. Metadata caching remains existing behavior. Check active identity at every asynchronous publication (network completion, decoding, lazy imports, diagram messages), not just on abort. Ignore late completions; revoke URLs created by stale attempts. Native dialog cleanup must be idempotent under React Strict Mode.

Close, Escape, switching attachments, navigating away, session epoch/owner revision change, logout, detected cross-tab logout/session expiry, and observed removal/Trash invalidate the preview; cancel requests, remove frame/listeners, revoke URLs, drop Blob/source references. Archive remains accessible. Retry cancels previous attempt and starts fresh. Restore focus safely; test Back/Forward/bfcache restoration, never revive stale private preview. Reopen always fetches fresh. Existing session mechanism owns authentication transitions; no new global session store, polling or WebSockets solely for preview revocation. Session expiry is enforceable when detected, not magically instantaneous across devices. Revocation is not retroactive erasure of delivered bytes or copies outside app control.

Original download uses separate authenticated `/download` request and temporary URL, not preview Blob. Preserve existing single-flight download behavior, user-visible failure and independent retry. Closing modal does not cancel already requested download if same Note and session remain valid; logout/Note exit or observed invalidation must cancel pending request and suppress stale handoff. Revoke after safe browser handoff, verify byte-for-byte original and filename. Existing #78 Blob path must continue to support permitted large downloads; do not impose preview byte limits on downloads. Do not claim filesystem save success. Application memory limits and platform behavior still apply.

## 7. Renderer security and feasibility

### Images

Allow only verified JPEG/PNG/WebP/GIF. Use validated Blob in image context; fit aspect ratio, alt text based on filename, local scrolling as needed. Load/error handling and cleanup. No untrusted SVG, raw HTML, client extension sniffing, animation transformations or image editing. Existing upload validation remains intact; exercise animated/large valid images within budgets.

### PDF (P01–09)

Fetch through authenticated Axios, create temporary Blob URL of verified PDF and display in browser-native viewer. No direct browser S3/presigned links, third-party viewer, PDF.js, server-side conversion or persistent sample pages. Include accessible viewer title and independent original download. Detect unsupported viewer or observable rendering/transport failure and show honest fallback. Native capability detection and iframe load are not proof that an actual page rendered; native UI may fail silently. Explain native viewer dependency and keep download reachable. Do not claim a blank viewer is working. Actual visible known PDF fixture must be demonstrated in a supported real browser; test unsupported-viewer UI separately. Do not use mockup's sample-page fallback.

**Feasibility gate:** show that supported native viewer renders the authorized Blob under existing app policies, without weakening global frame protections, and that untrusted PDF cannot execute prohibited active content or access Horizon's authenticated origin. Review existing PDF validator for action types beyond JS/Launch (e.g. external navigation, remote actions, form submission). Test representative hostile PDFs, externally triggered requests and native viewer behavior. PDF header/CSP from API does not automatically protect a Blob document. Browser sandbox support for native PDFs may differ, and built-in viewers can offer their own controls; Horizon does not add authoring or save-back. If safe native viewing cannot be demonstrated or validator policy needs expansion, stop and return findings/alternatives to owner. No silent security relaxation, dependency swap, or blanket claim of PDF safety.

### Markdown (MD01–12, URL01–10)

Use `react-markdown` with `remark-gfm`, read-only semantic headings, paragraphs, lists, links, tables, blockquotes, fenced code and non-interactive GFM task checkboxes. Explicitly disable raw HTML, no `rehype-raw`, no dangerous HTML injection, no unrestricted plugin or editor pipeline. Ordinary code blocks remain inert text. Explicit element and URL allowlist; document-supplied strings cannot become DOM attributes or executable content without policy. Preserve styling in both themes. Dedicated fenced Mermaid handling only; reuse standalone renderer. Source stays independent of Tiptap, autosave, Note persistence and Tasks.

| URL/resource | Policy |
|---|---|
| Absolute `http:` / `https:` links | Clickable only on explicit action, new tab, `noopener noreferrer`; parse normalized URL and validate scheme, prevent automatic prefetch |
| `#section` | Local preview-only navigation; do not change Note URL/history or scroll outer editor |
| Relative paths, protocol-relative URLs, `mailto:`, `file:`, `javascript:`, `data:`, supplied `blob:`, unknown/obfuscated unsafe URLs | Inert text, no navigation or network |
| All Markdown images (including external, relative, base64) | Inert alt-text placeholder; no auto-load, no proxy, no resolution into Note APIs |
| Mermaid links/resources | Blocked under stricter diagram policy |

Do not resolve attachment filenames, cross-Note references or relative URLs against current authenticated app path. Ensure links are not automatically followed. Explicitly clicked HTTP(S) may contact third parties; no claim that the destination is trustworthy. Block encoded/obfuscated schemes, unsafe attribute payloads and raw HTML. Test malicious source and no automatic third-party requests; originals preserved unchanged. Local fragment navigation is scoped to preview headings; no Note history entries. If a document-wide parse/node budget is breached, fail honestly with original download.

### Mermaid (MM01–14)

One renderer for fenced `mermaid` code blocks and standalone `.mmd`/`.mermaid`. Render standard supported syntax in a locally bundled, opaque-origin iframe with `sandbox` permitting only needed scripts, no `allow-same-origin`, popups, forms or top navigation. Treat Mermaid built-in sandbox and application iframe isolation as distinct. Use Mermaid strict mode inside boundary, HTML labels off, controlled theme, protected explicit complexity limits; reject user initialization/config overrides (including frontmatter configuration) and arbitrary custom CSS. Block or neutralize clickable callbacks, links, external images/icons/fonts, unsafe CSS or resource requests and HTML/script injection. No generated SVG injected into parent DOM, no attacker-controlled iframe HTML. Do not call arbitrary script from source.

The trusted renderer runtime is bundled locally with the app, no runtime CDN. Restrictive CSP inside the isolated frame: deny network/resource classes by default; allow only minimal trusted script/style resources demonstrably needed; no permission broadening for uploaded resources. Validate message source window, active generation/identity, message type/schema and expected response; opaque origins do not support ordinary origin matching, so bind to exact active frame and validate channel, never treat `null` origin alone as trusted. Do not send credentials, session identifiers or unrelated Note data to renderer. Rendered SVG remains inside sandbox, never appended to parent. No external request from diagrams, including same-origin authenticated API. Explicitly test navigation/resource-load vectors; CSP alone does not cover every possible navigation mechanism.

One rendering job per active dialog; limit diagram count and work. Errors do not break surrounding document. Standalone failures occupy modal body. Show inert source when useful; see approved clarification in §11 for Copy source. Destroy iframe/listeners on close or stale generation. Standard flowchart, sequence, class and ER examples are representative, not exclusive support list; other standard types must comply with restrictions. Unsupported/restricted syntax fails honestly with download fallback.

**Feasibility gate:** prove safe rendering with Horizon Vite development AND production assets in browser, no parent access, no unauthorized requests, no unsafe navigation or script execution from diagram content, malicious config directives cannot override restrictions, actual rendered visible diagrams in both themes, malformed diagrams and stress fixtures fail or remain responsive. An opaque iframe is not a guaranteed independent process or CPU/memory quota. Timeouts cannot preempt synchronous main-thread blocking. Do not assert hard runtime limits merely from timers or edge counts; demonstrate budget efficacy and escalate if infeasible. If bundling, browser security or responsiveness requires a different architectural approach, report and obtain approval rather than relaxing the boundary.

## 8. Preview policy and resource budgets (D80-06, M80-06)

Independent fixed engineering ceilings; all maxima inclusive. Upload limit remains deployment configurable; no new user/admin preview settings. Backend checks verified byte budgets before provider stream open, frontend independently checks actual bytes before decode/render. Contract test prevents drift between backend and frontend byte constants.

| Resource | Maximum |
|---|---:|
| Image preview bytes | 20,971,520 (20 MiB) |
| PDF preview bytes | 20,971,520 (20 MiB) |
| Markdown bytes | 1,048,576 (1 MiB) |
| Markdown syntax-tree nodes | 20,000 |
| Standalone Mermaid transferred bytes | 200,000 |
| Mermaid source per diagram | 50,000 UTF-16 code units |
| Mermaid edges per diagram | 500 |
| Embedded Mermaid diagrams per Markdown document | 20 |
| Active preview dialogs | 1 |
| Concurrent Mermaid render jobs per dialog | 1 |

Standalone byte cap and source-unit cap are separate. Approved limits are starting budgets, not measured performance guarantees; no automatic adjustments. Reject unsupported type or over-limit with preview-specific 422 once authorized. No persistent metadata change, upload rejection, or download limit from these caps. Markdown source limit constrains input before parse, syntax-tree bound before mounting a huge render tree; complexity guards must avoid introducing an additional unbounded parse/render pass. Test deep nesting, many nodes, long tokens, multiple large diagrams, malformed content, exact boundaries, response-size mismatches, repetitive open/close and browser responsiveness. No claim that a node cap alone bounds parser CPU. If a safe practical bound cannot be demonstrated, report blocker. Existing image and PDF validation ceilings still apply at upload; previously verified files must not be invalidated by lower current upload setting.

## 9. Verification and delivery gates (M80-07–08)

Six approved implementation checkpoints, not task plan: (1) context/visual baseline and PDF/Mermaid feasibility, (2) backend policy, shared admission and HTTP contracts, (3) frontend modal/image/PDF lifecycle, (4) Markdown/Mermaid security/budgets, (5) integration and responsive acceptance, (6) verification and PR handoff. Use TDD for behavior; red/green/refactor, focused commits, sequential inline work only. Feasibility proof is not substitute for production tests. No worktrees, subagents, alternate execution or new dependencies outside approval. Stop on scope, security, feasibility or ADR conflict; escalate with evidence. Read root/client/server AGENTS, `align-context`, `testing-spring-integration`, `testing-frontend`, `e2e-coverage`; use Superpowers `executing-plans`, `test-driven-development`, `verification-before-completion` during implementation. No changes to accepted docs or architecture by stealth.

| Verification area | Required evidence |
|---|---|
| Backend policy | Exact boundary unit tests for every format; all allowed originals, no preview of Office/TXT/CSV; reject spoofed formats; stale upload limit does not invalidate verified bytes. |
| Authorization and concurrency | MockMvc/Testcontainers + deterministic service barriers: foreign/wrong Note, wrong role, pending/expired/removed, archive/Inbox/Trash, absent storage object, unauthenticated/session expiry, metadata mismatch; removal during inspect or provider-open, trash during open, close stream on deny/exception/disconnect. No provider stream on initial denial or policy rejection; final recheck prevents previously identified race, not absolute revocation. |
| HTTP | Verify length, types, inline vs attachment, safe filename (including Unicode/special chars), nosniff/private no-store, RFC 9457/status/codes; errors contain no storage internals; original bytes and names preserved. Truncated/failing reads must not be reported as success. |
| Frontend state | Vitest/RTL for loading/errors/retry, deterministic restrictions, local diagram failures, dialog close/unmount, independent downloads, cancel, stale epoch/owner/generation, dependency errors, Blob URL revocation, no persisted content. |
| Browser security | Playwright network monitoring and actual DOM assertions for raw HTML/script, hostile links and blocked images, Mermaid sandbox/directive/CSS/resource attacks, no unauthorized parent/API access, native PDF constraints; validate actual rendering not merely placeholders. |
| Real acceptance | Real Spring/PostgreSQL/SeaweedFS with authenticated owners; seed through real APIs; prove format preview/download contracts, original bytes, lifecycle/ownership/session, editor preservation and actual UI. Mocked tests may inject nondeterministic failures/races not practical via real API, not replace real ownership/storage/session coverage. |
| Visual/accessibility | Compare #68 screenshots; desktop 1440×900, tablet 768×900 integrated, 390×844 modal-only; both themes, keyboard, focus, scroll, reduced motion, touch and actual browser checks. Report screen-reader/browser limitations. No production shell edits or fake mobile pass. |
| Regression and quality | Existing #78/#79, full backend verification with UTC and Testcontainers, frontend `npm run verify`, `npm run test:e2e`, `npm run test:e2e:real`, catalogue gate and all required hosted checks/SonarCloud. Exact commands verified in plan against repository scripts/workflows; no coverage/test weakening, no retry-away of flaky real tests. |

Use `client/e2e/catalog/stories/80.yaml` per installed `e2e-coverage` skill. New IDs cannot be baselined, reused, or retired merely to get green; any waiver requires separate approval. Existing baseline may only shrink. Use the owner-approved catalogue in §10; write/commit YAML during the approved implementation, not before publication approval. Tests marked `@AC-80.n` or `// @covers AC-80.n` only if they genuinely prove that criterion; real Playwright required for `e2e` level. Split checklist lines only when parts require different levels; no test inflation or fake tags. PR description must include per-ID coverage, test files, actual evidence and any approved waivers (none proposed).

Branch `feature/80-attachment-previews`; design and plan at metadata paths. Consolidated design was approved; Superpowers `writing-plans` is the next stage and supplies the detailed TDD task plan. Obtain plan and publication approval before committing design/plan or modifying GitHub issues. Publish #100 handoff as approved; no shell redesign or new release waiver. Luna executes approved plan inline, raises PR only after applicable local gates pass, then ensures all required hosted CI/SonarCloud checks on final head pass; no merge/issue closure without final owner review. Repository docs use relative links for in-repo files. If any `docs/ai/` change is later explicitly approved, regenerate index through `sync-docs-index` rather than edit it manually.

## 10. Owner-approved acceptance catalogue

Source: [#80](https://github.com/krishna916/horizon/issues/80) has five initial acceptance checklist items and six additional required handoff checklist items. The installed `e2e-coverage` skill requires one ID per item (split only for distinct proof levels), owner-approved levels before creating catalogue. The following owner-approved IDs retain source order. Text below summarizes the source; detailed requirements elsewhere in this spec. No existing #80 catalogue found. No waiver or new baseline entry approved. Lower-level supporting tests still required even where a criterion is `e2e`.

| Approved ID | Source / criterion | Level | Reason |
|---|---|---|---|
| AC-80.1 | Initial 1: approved previews render securely/read-only for owned Note files | e2e | Real owner-scoped fetch and storage plus browser render |
| AC-80.2 | Initial 2: download-only and previewable originals download safely | e2e | Real original-byte download |
| AC-80.3 | Initial 3: Markdown/Mermaid not introduced as editable Note authoring | any | UI/editor schema and renderer behavior |
| AC-80.4 | Initial 4: preview/download deny foreign, trashed, unassociated resources | e2e | Real ownership and lifecycle contract |
| AC-80.5 | Initial 5: unsupported content cannot execute as active web content | any | Browser security fixture and server allowlist proof; real access contracts covered elsewhere |
| AC-80.6 | Handoff 1 (file access): approved formats preview/download; other originals download-only | e2e | Real file/format/API contract; no authoring also proven by AC-80.3 |
| AC-80.7 | Handoff 2: Note-scoped authenticated reads, live association/role/lifecycle, archive access, safe 404 | e2e | Real auth, cross-owner and backend behavior |
| AC-80.8 | Handoff 3 (headers): safe type/disposition, escaped filename, nosniff/private cache | e2e | Real HTTP read contract, browser original download |
| AC-80.9 | Handoff 3 (execution): browser restrictions, no active uploaded HTML/SVG/executable/sniffing | any | Adversarial fixture browser and backend security tests |
| AC-80.10 | Handoff 4: restricted Markdown/Mermaid sanitization, no unsafe URLs/resources/HTML/script | any | Deterministic browser security tests with untrusted fixtures |
| AC-80.11 | Handoff 5 (interaction): loading/failure/retry, failed download, missing-object fault handling, keyboard/focus/accessibility | any | UI failure injection, local modal behavior, deterministic provider fault tests |
| AC-80.12 | Handoff 5 (real storage): provider-agnostic/private access, no direct or presigned browser links | e2e | Real file/storage contract and browser retrieval |
| AC-80.13 | Handoff 6 (real contracts): MIME spoofing, role, PDF delivery, original headers, cross-user/lifecycle/session | e2e | Real backend and authenticated browser checks; real acceptance required |
| AC-80.14 | Handoff 6 (hostile rendering): malicious Markdown/Mermaid payload tests | any | Deterministic security fixture tests; complement AC-80.10 |

Granularity note: handoff items 3, 5 and 6 split by proof level; overlapping original and handoff requirements are preserved, and a test can cover multiple IDs. Handoff item 1's no-authoring requirement is covered by AC-80.3 as well as applicable UI proof; the combined real format item remains e2e. Missing-object fault handling (AC-80.11, any) needs deterministic provider fault injection at Spring integration level and corresponding browser failure behavior; actual missing-object fixture is also part of AC-80.7 where reproducible via real storage. No test-only production endpoint or fake real proof. Real storage access (AC-80.12, e2e) must use actual authenticated Note endpoints. This classification was explicitly approved by the owner; if a real catalogue requirement cannot be proven, request an explicit split/level revision or waiver before weakening any gate. Actual PDF viewer visual proof is additionally manual/real-browser evidence regardless of CI native viewer limitations. Isolated 390px modal proof in #80 is not the integrated 390px workflow; #100 gets that separate deferred criterion after owner-approved publication.

## 11. Review clarifications, limits and escalation

Approved architecture is complete. The owner explicitly approved these consolidation details and the catalogue on 2026-12-13:

1. **Mermaid excess-count behavior:** retain surrounding Markdown, consider at most the first 20 Mermaid blocks in document order (invalid or restricted blocks also count toward the budget) and show inert localized unavailable states for the remainder. This is the approved concrete interpretation of the approved per-document budget and local-failure behavior; no silently omitted diagram. Document-wide Markdown limit still fails the whole preview.
2. **Failed-diagram source action:** preserve the D80-04 illustrated Copy source action as a local, explicit clipboard operation for inert diagram source when available. No retry for deterministic syntax/complexity errors; transient renderer failures may offer Retry per D80-09. No automatic copy or additional editor workflow. This reconciliation is approved (D80-04 illustration vs D80-09 failure table).
3. **Authorization/stream semantics:** when policy rejection happens after inspection, confirm admission before returning a preview-specific 422; no streaming success headers until final authorization. Post-commit I/O failures terminate incomplete response; no appended JSON. This is the approved precise expression of D80-08/M80-01, preserving owner-safe errors and stream cleanup.
4. **Catalogue levels and IDs:** §10 was separately approved by the owner before plan authoring. No waiver requested.

Open empirical gates (not unapproved architectural choices): native PDF actual rendering/security and external-action handling; Mermaid opaque-frame local bundle/CSP compatibility, resource and navigation isolation; budget performance, parser work and iframe responsiveness; embedded viewer keyboard/focus; exact compatible dependency versions under M80-05 rules; actual screenshots and browser evidence; final exact sandbox entry assets and test path mapping in detailed plan. Do not resolve failed gates by weakening security, removing supported formats, changing limits or swapping architecture without owner approval. If security review identifies a change to accepted ADR/security architecture, follow ENG-001 §15 and obtain approval before implementation.

Review method: inline self-review against original issue, approved decisions, repository context and #68 source. No subagent used. Sources were inspected via GitHub and project PRDs; actual application, PDF, Mermaid, original screenshot files and stress fixtures were not executed or independently visually rendered. No code, dependencies, branches, GitHub comments, catalogue YAML or source documents changed.

Implementation-plan source check: `NoteAttachmentDownloadIntegrationTest.admittedDownloadFinishesAcrossDetachAndTrashButLaterReadsAreDenied` currently blocks inside provider open and expects 200. That expectation precedes D80-08. Update the test to expect 404 and closure for removal committed before final admission, and retain a separate regression proving transfers already past final admission can finish. This is an application of D80-08/C80-03, not a general regression waiver.

## 12. Approved D80-10 handoff text for #100 (publish only with later authorization)

> ### #80 attachment-preview mobile verification handoff (D80-10)
>
> The owner approved deferring genuine 390×844 end-to-end Notes attachment-preview acceptance to this issue. Desktop and tablet workflow verification, together with independent mobile-width attachment modal verification, remain mandatory in #80.
>
> - [ ] Following implementation of the approved responsive application shell, verify the complete 390×844 Note editor → attachment preview → download/close → editor workflow.
> - [ ] Verify image, native PDF or supported fallback, Markdown, embedded Mermaid, standalone Mermaid and download-only attachments.
> - [ ] Verify loading, failure, retry, original download, touch accessibility, keyboard navigation, focus restoration and preservation of editor context.
> - [ ] Verify no horizontal document overflow, clipped modal controls or inaccessible attachment filenames.
> - [ ] Capture sanitized browser evidence and link results to #80.
>
> This is a tracked deferral, not a passed mobile test or a release waiver. #100 is not a merge prerequisite for #80 once all remaining approved acceptance and verification gates pass. Preserve all previously approved #78 and #79 acceptance criteria.

