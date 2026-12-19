# Issue #100 — Responsive shell and integrated mobile Notes implementation plan

> **For Luna:** REQUIRED SUB-SKILL: superpowers:executing-plans. Execute inline in the approved feature branch, using superpowers:test-driven-development and verification-before-completion. No worktrees, subagents, or delegated implementation. Check off steps as completed; stop for material deviations, unresolved requirements, or failing gates. Krishna approved this plan and its implementation mechanics on 2026-12-19. Begin execution when the issue #100 handoff is published; follow the guardrails below.
>
> **Review amendments (2026-12-19, approved by Krishna):** A100-01–04 and plan corrections PC-1–4 in the [Review amendments](#review-amendments-2026-12-19) section are binding and are folded into Tasks 1, 3–7 and 11 below. Where an amendment and older wording differ, the amendment wins.

**Goal:** Deliver the approved adaptive authenticated shell with desktop layout choices and restore all three deferred 390×844 Notes user journeys, retaining established Task, Note, session and navigation contracts.

**Architecture:** Application-layer presentation state and shared navigation surface; independent owner-scoped preferences; mobile/hidden modal drawer; one stable outlet and workspace scroll host. Reuse existing primitives, feature-local reflow, and the measured 845px Task split/overlay threshold. Verify meaningful behavior against the real backend, with deterministic UI failure injection in existing mocked suites.

**Tech stack:** Existing React, TypeScript, TanStack Router, Tailwind, installed Radix dialog primitives, Vitest, Playwright, Spring/Postgres/SeaweedFS real stack. No new dependencies, backend or schema changes.

**Design:** [Approved design](../specs/2026-12-19-issue-100-responsive-shell-design.md), D100-01–09. **Plan date:** 2026-12-19. **Status:** approved by Krishna on 2026-12-19. **Issue:** [#100](https://github.com/krishna916/horizon/issues/100). **Approved delivery branch:** `feature/100-responsive-shell`. **Evidence report:** `docs/superpowers/verification/2026-12-19-issue-100-responsive-shell.md`.

---

## Execution contract

- Read repository root and client AGENTS.md and the mandatory align-context skill first. Read docs/ai/INDEX.md, DESIGN.md, PRODUCT.md, #68 Tasks and Notes design specs, accepted design linked above, issue #100 and transferred acceptance from #78, #79, #80; check current #14 roadmap. Load testing-frontend, e2e-coverage and their referenced guides. Respect existing component ownership, named React imports, design tokens and patterns. Use current repository files over stale project attachments. Use installed-library docs if needed; no speculative dependency changes.
- Before editing, record `git status --short`, branch, `git rev-parse HEAD`, `git rev-parse origin/master` after fetch. Compare current source with planning observations; stop if meaningful drift invalidates the approved plan. Never discard other work. The planning inspection was via GitHub; not a local baseline checkout or executed test run.
- For every behavioral change: write regression test first, run that test and confirm expected behavioral red rather than a broken fixture/import. Implement minimum green change, rerun targeted tests plus affected suite, refactor only as needed. Record evidence; commit coherent tested increments on the approved branch. A previously passing preservation test is intentional coverage, not a fabricated failure. Do not weaken old tests, skip tests, inflate timeouts to conceal a race, add coverage waivers, or alter the coverage baseline. The catalogue may report expected unfinished coverage during local development; no PR or completion until it is green.
- Current product scope only. Do not implement placeholders (search, capture, help, notifications, pending destinations), change Task or Note business fields, change file mutations/security/download contract, replace route or guard behavior, broadly refactor features, change ADR numbering, implement #98, or introduce new dependencies. Ask before widening scope or changing approved mechanics.
- The plan mechanics below (small layout hook, finite local storage schema, shared route metadata, stable Task detail host, test placement) were approved as part of the plan, not additional product decisions. Use existing equivalent abstractions if found; do not introduce parallel helpers. If a material difference is needed, stop and ask.
- No hard-coded screen-specific app copies. No forced browser fullscreen, global overflow-clipping workaround, duplicate navigation trees, hidden focusable controls, or viewport-keyed remount of the outlet. Keep one semantic primary main, existing scroll-to-top behavior and actual route/selection state.
- Keep accessibility and session privacy as functional requirements. Real tests use API-backed isolated owner fixtures from `client/e2e/support/fixtures.ts`, no SQL, no fake real endpoints, no mocked success responses. Use mocked suite for synthetic network uncertainty and failures that cannot be reliably induced on real backend. Use real contract failures (e.g. conflict/denied resource) where feasible. Real tests use production build. Test touch emulation, not claimed physical device or screen-reader verification.
- Commands below assume repo root unless prefaced `cd client`. For focused unit tests: `cd client && npm test -- <path-relative-to-client>`. For browser tests use `npm run test:e2e -- <spec>` or `npm run test:e2e:real -- <spec>`. Start the full real stack using repository instructions (`./start.sh`), wait for readiness; run browser suites sequentially. Do not run test scripts against production data. Full gates in Task 12.

## Review amendments (2026-12-19)

Plan review against the code at `18c1d26` found four gaps and four plan corrections. Krishna approved all of them on 2026-12-19.

| ID | Decision / correction | Applies to |
| --- | --- | --- |
| A100-01 | **Sign-out failure is shown at shell level.** Today `logoutError` and `consumeLogoutFailure()` live in `AppSidebar`'s `useState`. Hoist the logout state and handler into the stable authenticated shell. Show the failure alert at header level in every mode (expanded, compact, hidden, mobile), and also inside the navigation surface when that is visible. Consume the stored failure exactly once at shell mount, never from a drawer that mounts on open. Do not auto-open the drawer. | Tasks 3, 4, 5 |
| A100-02 | **Layout-driven Task transitions keep focus in place.** When a resize or shell-mode change moves the detail across 845px, the focused field, caret/selection and scroll position stay where they were: suppress Radix `onOpenAutoFocus` / `onCloseAutoFocus` for transitions caused by layout, capture `document.activeElement` (and selection) before the stable host moves, and restore it after the move. Opening and closing the overlay by the user keeps today's focus behaviour. | Task 6 |
| A100-03 | **ENG-002 and ADR-004: prepare text only.** Neither `docs/ai/ENG-002 - Frontend Engineering Guide.md` nor the knowledge-store copy (which already differ) is edited in the #100 PR. Put the exact ENG-002 convention text and ADR-004 amendment text in the evidence report for separate owner-authorised publication. | Task 11 |
| A100-04 | **Rail labels use the installed `radix-ui` Tooltip** plus `aria-label`. No new dependency and no new shadcn component unless needed locally. Tooltips show on hover and on keyboard focus; touch users rely on the accessible name and the drawer's visible labels. | Task 3 |
| PC-1 | **Geometry must not rely on document scrollWidth alone.** `AppShell`'s root has `overflow-hidden`, so `document.documentElement.scrollWidth ≤ 390` already passes on the broken layout. Every 390 geometry assertion must also check the `main` scroll host (`scrollWidth ≤ clientWidth`) and the right edge (`getBoundingClientRect().right ≤ viewport width`) of the filename, toolbar, picker and Download/Remove/Retry controls, and that the filename has positive width. The Task 1 baseline must show these checks failing. | Tasks 1, 7, 8–11 |
| PC-2 | **Drawer follows repo conventions, not `TaskOverlay`.** Import `Dialog` (and `Tooltip`) from `radix-ui`, not `@radix-ui/react-dialog`. Flat surface with border structure: no `shadow-2xl`, no `backdrop-blur`, no gradients (root AGENTS.md §4). Do not restyle `TaskOverlay` in this issue. | Task 3 |
| PC-3 | **Band known on first render.** Compute the viewport band synchronously from `window.matchMedia` in the initial state, so mobile never paints the 256px sidebar first. Add a test `matchMedia` stub (follow the guard in `components/theme-provider.tsx`), with the ability to change the matched band in tests. | Tasks 2, 4 |
| PC-4 | **Cover both guard kinds.** The Note guard (`NoteEditorNavigationGuard`) is a native `<dialog>` (top layer); the Task guard (`TaskDraftNavigationGuard`) is Radix. Task 5 tests must prove drawer-close → guard-open → cancel/confirm focus and route behaviour for each kind. | Task 5 |

## Plan map

| Task | Outcome | Depends on | Evidence |
| --- | --- | --- | --- |
| 1 | Pin baseline, reproduce issue, catalogue | — | AC-100.1–11 |
| 2 | Shared route metadata, layout state and preferences | 1 | AC-100.5–6 |
| 3 | Single navigation content, sidebar/rail/drawer | 2 | AC-100.5–6 |
| 4 | Responsive shell/header/content geometry | 3 | AC-100.2, .6 |
| 5 | Drawer navigation guards, focus, auth privacy | 3–4 | AC-100.5–6 |
| 6 | Task split transitions preserve detail/draft | 4–5 | AC-100.5–6 |
| 7 | Note editor, toolbar and Files responsive reflow | 4–5 | AC-100.2, .4, .9, .11 |
| 8 | Real first-file and mobile failure journey (#78) | 7 | AC-100.3–4 |
| 9 | Real first-inline-image and mobile failures (#79) | 7 | AC-100.8–9 |
| 10 | Integrated previews and mobile failures (#80) | 7–9 | AC-100.10–11 |
| 11 | Real navigation/layout regressions and doc alignment | 5–10 | AC-100.5–7 |
| 12 | Full verification, evidence, issue/PR delivery | all | AC-100.1–11 |

## Task 1 — Reproduce and catalogue the exact approved scope

**Files:** create `client/e2e/catalog/stories/100.yaml`; create evidence report at path above; existing `client/e2e/catalog/baseline.json` stays unchanged.

- [ ] Inspect #100, #78–80 and the #103 catalogue harness. Run the extractor as a draft, not as truth: `gh issue view 100 --json number,title,body | node .agents/skills/e2e-coverage/scripts/extract-criteria.mjs > /tmp/horizon-100-catalog.yaml`. Compare with the approved design §5. Do not reassign IDs. Use actual schema from e2e-coverage reference and adjacent story YAML; confirm framework installed. If issue criteria have changed materially, stop.
- [ ] Start actual app on the pinned baseline. Fresh isolated user, 390×844 browser, create/open note and attach a real file with a long filename; if current editor is unusable, seed through existing API fixture and navigate to it. Capture sanitized before screenshot(s), measured viewport/document/main/sidebar/filename widths (include `document.documentElement.scrollWidth`, actual bounding boxes and clipped descendants); record whether picker, editor, download/remove and filename are reachable. Reproduce the #99 reported 256/134/0 scenario or document actual measurements, not a forced result. Capture desktop 1440 and tablet 768/1024 baseline samples; record root rem effect where relevant. Separately record initial real/mocked suite or focused existing regression results; report existing failures before proceeding.
- [ ] Create approved catalogue using exact identifiers, level and behavior below. No baseline entry, waiver, retirement, or new journey identifier is authorized.

| ID | Level | Catalogue intent |
| --- | --- | --- |
| AC-100.1 | any | actual baseline/after responsive measurements and evidence |
| AC-100.2 | any | 390 usable editor/Files, no document overflow, long names/actions |
| AC-100.3 | e2e | first-file create, original download, versioned detach, persisted counts |
| AC-100.4 | any | actionable file failures/uncertainty/retry, keyboard/focus |
| AC-100.5 | e2e | router/history/deep link/refresh, auth/logout, Task/Note guards |
| AC-100.6 | any | shell modes/preferences/boundaries, resize state, accessibility/themes |
| AC-100.7 | e2e | integrated real regression and complete quality verification |
| AC-100.8 | e2e | first inline image create/render/card thumbnail/cancel/remove |
| AC-100.9 | any | image progress/failure/retry/uncertainty and mobile interaction |
| AC-100.10 | e2e | editor-to-preview/download/close all supported/fallback/download-only formats |
| AC-100.11 | any | mobile preview loading/failure/retry/focus/controls |

- [ ] Write initial mobile regression in `client/e2e/real/notes-attachments.spec.ts`, reusing real fixtures. Assert viewport/document width **and** the PC-1 `main` scroll-host and per-control right-edge checks, nonzero usable filename column, named reachable controls, no hidden overflow cheating. Tag only criteria actually asserted (e.g. geometry AC-100.2). Run and record expected failure; retain the test to turn green in Task 7. Screenshot/report proof supplements automated geometry tests for AC-100.1; never claim a marker proves before/after evidence by itself.
- [ ] Checkpoint baseline report and catalogue with initial regression; keep unfinished catalogue/test changes on local branch only. Complete green commit(s) when behavior proven; no artificial passing baseline.

## Task 2 — Layout state, owner preferences and route metadata

**Files:** create `client/src/app/layout/shellLayout.ts`, `shellLayout.test.ts`, `useShellLayout.ts`, `useShellLayout.test.tsx`, `navigation.ts`, `navigation.test.ts` in same directory (proposed names). Inspect auth provider and existing `client/src/note/viewPreference.ts`. No global store.

- [ ] RED: parameterized tests `viewport bands include exact boundaries` (390, 767, 768, 1024, 1151, 1152, 1440), `independent saved desktop and tablet modes`, `mobile always hidden`, `invalid or unavailable storage uses defaults`, `owner switch never reads previous owner preference`, `blocked write still changes visible mode in memory`; `nested routes match segment boundaries` for /, /tasks, /tasks/id, /notes, /notes/new, /notes/id, /tasks-extra, /notes-extra and other existing destinations. Tag meaningful tests AC-100.6 and relevant AC-100.5 supplemental tests.
- [ ] GREEN: define exact finite model (adapt user ID to existing verified auth type, no coercion of invalid IDs):

```ts
type ViewportBand = 'desktop' | 'tablet' | 'mobile';
type SidebarMode = 'expanded' | 'compact' | 'hidden';
type SidebarPreferences = {
  desktop: SidebarMode;
  tablet: 'compact' | 'hidden';
};

getViewportBand(width: number): ViewportBand
resolveSidebarMode(band: ViewportBand, prefs: SidebarPreferences): SidebarMode
readSidebarPreferences(userId: number): SidebarPreferences
writeSidebarPreferences(userId: number, prefs: SidebarPreferences): void
```

  Store only validated enum values under the proposed `horizon:shell:layout:${userId}` key, following Notes view preference storage pattern (positive safe integer, try/catch, defaults expanded/compact). Reject invalid values with per-band default; never persist drawer open state, user content, token, profile or mobile preference. Do not read before auth verification. Hook owns viewport subscription (matchMedia for 768 and 1152 with cleanup, avoid stale listeners; initial band read synchronously per PC-3), current owner's preferences and temporary drawer state. Owner change resets state; same-owner transient verification preserves draft and existing layout when verified again. Disallowed mode cannot be written; tablet choice leaves desktop unchanged. Resize is presentation, not navigation. Use shared route metadata for existing destination label/path/icon/group and match exact or pathname + '/', exact root. Keep existing titles for other implemented routes; preserve search query/history.
- [ ] Verify direct unit runs and inspect render without new app store; commit `feat(client): model responsive shell modes and owner preferences (#100)`.

## Task 3 — Shared nav surface and selector

**Files:** modify `client/src/app/layout/AppSidebar.tsx`; create proposed `AppNavigationContent.tsx`, `AppNavigationDrawer.tsx`, `SidebarLayoutSelector.tsx` and focused colocated tests; inspect shared component primitives and `AppShell.test.tsx`.

- [ ] RED: `expanded, compact, hidden selector choices follow band`, `compact links have accessible names and active state`, `drawer contains the same links, Capture placeholder, profile and sign-out`, `drawer opens with accessible title and close control`, `escape/outside click/close returns focus`, `mobile drawer has no mode selector`, `hidden desktop can restore expanded mode without navigating`, `closed drawer has no focusable duplicates`, `rail tooltip shows on keyboard focus`, `stored sign-out failure is consumed once and shown at header level while the drawer is closed` (AC-100.6). Test both physical interaction and role/name; retain original sidebar and header regression assertions.
- [ ] GREEN: extract one navigation content implementation from AppSidebar: existing groups, Link targets, icons, Capture placeholder, profile/email, Settings, sign-out. Render in-flow expanded (256px) or rail (64px) or temporary modal drawer (280px capped to viewport). Rail accessible icons with `aria-label` and `radix-ui` Tooltip on hover/focus (A100-04) and visible active style, current link `aria-current="page"` when matched. Layout selector exposes explicit supported modes, current preference, accessible names. Drawer uses `Dialog` from `radix-ui` (PC-2: flat, border structure, no `shadow-2xl`/blur) and accessible title/close, focus containment and dismissal; arrange authenticated portal ownership, covered in Task 5. Keep actual logout logic in stable authenticated shell scope, not per-surface mounting (A100-01: hoist `logoutError`/`consumeLogoutFailure` out of `AppSidebar`); no new API or shortcuts. Shared nav scrolls vertically on short viewport, with reachability of footer actions. Do not render two interactive nav copies or keep invisible focusable sidebar.
- [ ] Run nav/selector tests and old sidebar/header tests. Commit `feat(client): share navigation across sidebar rail and drawer (#100)`.

## Task 4 — Responsive shell, header and main geometry

**Files:** modify `client/src/app/layout/AppShell.tsx`, `AppHeader.tsx`, `AppContent.tsx`, `AppShell.test.tsx`, `client/src/index.css` only if necessary. Add a full shell integration test (use existing test harness, not a mocked sidebar-only snapshot).

- [ ] RED: `outlet is the same instance across all mode and viewport transitions` (stateful child); `desktop expanded/compact/hidden and tablet compact/hidden render intended widths`; `mobile header hides placeholder controls and opens navigation`; `tablet search flexes without clipping title/menu`; `resizing while drawer open to in-flow removes modal/backdrop`; `first render at mobile width never renders the in-flow sidebar` (PC-3); `sign-out failure alert visible at header level in hidden and mobile modes` (A100-01). Browser geometry later proves CSS, not jsdom widths.
- [ ] GREEN: stable authenticated shell -> in-flow nav if selected + flex main column (min-w-0) -> header + one `main` (existing scroll host) containing unchanged Outlet. Use measured CSS px for 256/64/280 rather than root rem; size to available width and mobile viewport height, let header and content shrink, preserve one primary scroll host. Do not key Outlet or replace provider tree on viewport/mode changes. Preserve design tokens and desktop actions, reduce tablet spacing and let search shrink, mobile title/menu only (hide nonfunctional search, Notifications and Help). Hidden desktop/tablet header menu same drawer, Capture still in nav. Route title and active state from shared metadata; no layout-induced route/history changes. Respect reduced motion. Measure actual geometry in browser and adjust local flex shrink/spacing rather than global overflow hiding.
- [ ] Run layout tests, targeted browser navigation/geometry checks, old desktop/tablet tests. Document intentional width change if existing root fonts made sidebar wider at desktop. Commit `feat(client): adapt authenticated shell to available viewport (#100)`.

## Task 5 — Preserve guard, focus and session boundaries

**Files:** `AppShell.tsx`, `AppNavigationDrawer.tsx`, `AppNavigationContent.tsx`, `AppShell.test.tsx`, `AuthenticatedSessionBoundary.tsx` / `AuthenticatedSessionBoundary.test.tsx` only as needed; inspect `AuthSessionProvider`, existing `TaskDraftNavigationGuard.tsx`, `NoteEditorNavigationGuard.tsx`.

- [ ] RED integration tests: `drawer closes before blocked Task navigation and guard owns focus` and the same for a blocked Note navigation (native `<dialog>` guard, PC-4); cancel remains on original route with dirty draft and safe visible focus; confirm follows original destination; `pending Note write keeps established guard`; `sign-out guard cancellation never calls logout`; `logout failure preserves existing recovery/back behavior`; `unverified session removes private portal and profile synchronously`; same-owner reverify preserves draft; owner replacement does not display previous owner; drawer dismissals don't add history entries. Use existing guard and session tests for consistency. Keep real backend proofs in Task 11.
- [ ] GREEN: route/action selection closes temporary drawer without mutating mode, then invokes existing router/guard. Maintain Link semantics for modified clicks/new tab; no manual double navigation. Ensure drawer close auto-focus doesn't steal focus from a newly opened guard; ordinary Escape/outside/Close restores trigger, cancelled navigation leaves reachable logical focus. Keep existing sign-out sequence: beginLogoutNavigation token, await router navigation to /login, mutate only if still current and final path /login, preserve saveLogoutFailure and history.back failure handling. No bypass of Task/Note guards or pending-write semantics.
- [ ] Protect portaled UI using existing Radix portal container within auth boundary and verified phase/owner render gating. Close/hide drawer on unverified phase/owner change, no cached user email in detached portal, no focus into inert area. On denied session preserve existing active Task draft discard and redirect; don't key outlet on verification or layout state. No second modal focus trap alongside a guard or feature overlay.
- [ ] Run existing auth/guard unit tests and targeted integration tests; commit `fix(client): keep responsive navigation guarded and session-private (#100)`.

## Task 6 — Preserve Task detail through 845px workspace transition

**Files:** `client/src/task/TaskSplitView.tsx`, `TaskSplitView.test.tsx`, `TaskOverlay.tsx`; inspect `TaskWorkspace.tsx`, TasksListPage, TaskCreateSurface and TaskDetailSurface.

- [ ] RED: extend existing ResizeObserver-driven tests for measured 844→845→844px boundary. Render stateful detail child (input increment/mount cleanup counter) and list/selection, type a draft, transition in both directions and assert one mounted owner, same value/selected item/route, no discarded dirty state. Assert separator remains 5px, list min 480px/detail min 360px, requested ratio restored across mode changes; modal behavior below 845, focus and existing guard on dismissal. Add integrated browser task draft proof in Task 11. Do not merely test static detail text.
- [ ] GREEN: existing split view conditionally mounts separate inline and modal detail trees; avoid that remount. Proposed minimal mechanical solution: one stable DOM host and one React portal target for detail (React's `createPortal(detail, stableHost)` retains the detail owner). Relocate the *same* host between in-flow slot and content slot of existing TaskOverlay before paint on width changes. Use ref/layout-effect-managed attach/detach, do not switch target, don't key detail by layout, don't duplicate components; preserve existing ResizeObserver and threshold, split keyboard/pointer ratio behavior, overlay Dialog modal/title/focus guard. On actual task identity change, preserve its existing mount/reset semantics. Keep list mounted; stable host scoped to workspace and cleanup on genuine unmount; no detached private content after auth denial. Per A100-02, layout-driven transitions suppress Radix auto-focus/close-focus restore and re-focus the previously focused element (and selection) after the host moves; add RED cases `typing in detail survives 844↔845 with focus and caret intact` in both directions, and `user-initiated overlay open/close keeps existing focus behaviour`. Tests must prove stable draft, focus safety and guards, not settle for portal implementation that loses focus or exposes content. If this cannot be safely achieved in a bounded change (e.g. nested focus/portal semantics), stop and bring alternative design to Krishna instead of hoisting or rewriting drafts arbitrarily.
- [ ] Run TaskSplitView/overlay/workspace/draft/navigation tests and existing real task journey. Test 1024 compact workspace and hidden/expanded transitions; use actual measured workspace, not window band. Commit `fix(client): preserve Task editor across adaptive split modes (#100)`.

## Task 7 — Note editor, toolbar and files reflow

**Files:** `client/src/note/NoteEditorPage.tsx`, `client/src/note/attachments/NoteFilesSection.tsx`, `AttachmentRow.tsx` in attachments directory, `client/src/components/rich-text/RichTextToolbar.tsx` and existing styles/tests. Inspect NotesRoute, NoteEditorNavigationGuard, NotesWorkspacePage, NoteListRow, NoteImagesSection and attachment/image removal dialogs, preview dialog; edit those only when a red test demonstrates necessary local layout correction.

- [ ] RED: real initial mobile geometry regression from Task 1; component/browser tests for `sticky note header actions remain reachable at narrow width`, `long file name and Download/Remove retain accessible full name`, `toolbar commands and link popover remain usable`, pending/status actions, long Notes card/list content, focus/keyboard and local scroll. Add actual 390 viewport checks for document/main bounds (PC-1: `main` scrollWidth ≤ clientWidth), filename and button rects and vertical reachability; avoid relying solely on CSS class assertions.
- [ ] GREEN: preserve direct editor and route promotion, 808px outer / 736px prose max. Local adaptive padding and header actions wrap; long filename wraps or truncates with accessible full name; flex children min-w-0 and controls do not shrink into zero-width. Existing picker/progress/retry/download/remove controls operable by touch/keyboard, not hidden. Keep separate Files below body, existing original byte download and mutation contract. Prefer toolbar wrapping so absolute link popover is not clipped by scroll container; if intentional local scroll required, prove popovers/commands remain reachable. Feature-local dialogs and preview body: change only demonstrated clipping, focus or overflow; keep existing native modal/useNoteModal semantics. Preserve title optionality, autosave, pending/uncertain response and canonical promotion without remount.
- [ ] Run focused notes/rich-text component tests and real geometry regression until green. Check default desktop/tablet renders, themes and long names. Commit `fix(client): reflow narrow Note editor and file controls (#100)`.

## Task 8 — Close #78 mobile file acceptance on real backend

**Files:** extend `client/e2e/real/notes-attachments.spec.ts`, `client/e2e/mocked/notes-attachments.spec.ts`; use existing fixture helpers and colocated attachment tests. Keep all existing scenarios.

- [ ] Add focused real test `390px first-file note preserves bytes and versioned detach` with AC-100.2/.3 (and actual geometry marker .1 when supplemented by Task 12 evidence). Use 390×844, fresh owner, /notes/new, pick TEXT_FILE/long-named fixture before title/body. Observe real create before prepare/upload, FILE_FIRST intent, same editor route promoted to canonical ID, no duplicate note, actual attachment filename/action width. Download via named UI action, read saved bytes with node fs and compare exact fixture bytes. Assert persisted note attachment count, list/summary after reload. Cancel remove, verify no detach/count change; then confirm, observe existing versioned request using current version, success response, persisted count becomes zero and detached resource no longer accessible under existing contract. Reload same note and check count/list, return navigation. Do not invent new version parameter or expectation: use existing #78 tests/backend schema as reference.
- [ ] Add 390 mocked deterministic failures/uncertain upload response, retry/dismiss and removal failure/confirmation, keyboard/focus restoration (AC-100.4); reuse existing fixtures, don't mock real suite. Preserve genuine insecure HTTP tests; exercise uncertain operation handling rather than introducing automatic repeat.
- [ ] Run both spec files independently; record real vs mocked proof, fix only scoped defects via TDD; if difference is a File contract problem outside #100, stop. Commit `test(e2e): prove integrated 390px first-file journey (#100)`.

## Task 9 — Close #79 mobile inline image acceptance on real backend

**Files:** extend `client/e2e/real/notes-inline-images.spec.ts`, `client/e2e/mocked/notes-inline-images.spec.ts`; inspect existing `NoteImagesSection.tsx`, NoteImageRemovalDialog and image tests.

- [ ] Real test `390px first inline image creates note and survives reload until confirmed removal` (AC-100.8): fresh owner/mobile /notes/new, choose PNG_IMAGE via the existing Insert image / Choose inline images picker before title/text; observe real canonical creation and persisted document/image IDs, authenticated editor image loaded (not only broken img tag), verify actual source bytes/content via existing API helper. Follows existing #79 intent/ownership rules; assert one note, live image count, reload and render. Navigate Notes cards, verify authenticated thumbnail is loaded, reopen. Cancel removal leaves doc/asset intact; confirm existing versioned removal, verify document, count, access and card thumbnail after reload. Use existing `requireNote`, `imageFileIds`, note helpers; no direct SQL or artificial mock URL.
- [ ] Mocked 390 test cases for progress, rejected/uncertain response, explicit retry/recovery per existing rules, cancel/confirm and failure state, keyboard/focus and touch picker (AC-100.9). Assert no doc overflow and accessible tooltip/controls. Retain already approved secure/insecure origin coverage.
- [ ] Run two image specs and relevant component tests; bounded TDD corrections only. Commit `test(e2e): prove integrated 390px inline-image journey (#100)`.

## Task 10 — Close #80 integrated attachment preview acceptance

**Files:** extend `client/e2e/real/notes-attachment-previews.spec.ts`, `client/e2e/mocked/notes-attachment-previews.spec.ts`; reuse `client/e2e/support/preview-files.ts` fixture factory `createIssue80AttachmentFixtures()`; inspect `client/src/note/attachments/preview/AttachmentPreviewDialog.tsx` only for proven local fixes.

- [ ] RED/coverage: in real 390×844 editor (not isolated modal), table-driven existing previewable fixtures: image, PDF (native when supported, otherwise existing explicit fallback), Markdown including embedded Mermaid, standalone Mermaid. Each opens via actual filename Preview action, checks supported content or fallback and accessible dialog controls, original UI download matches fixture bytes, close/escape returns to same canonical editor/selected note and logical trigger focus, no horizontal document overflow. For every existing download-only fixture, assert no unsupported preview action, direct download exact bytes and editor context unchanged. Preserve existing 768 and 1440 both-theme scenarios and standalone mobile-modal coverage. Add AC-100.10; do not claim native PDF rendering if environment exercises fallback only.
- [ ] Mocked integrated mobile scenarios: loading/failed preview and retry, close during load/failed state, keyboard Escape and focus return, touch affordance and reachable long filename actions; where existing UI supports it, exercise retry then successful content and actual download handoff. Reuse existing mocked helpers; preserve security/content parsing policy, inert modal and known fallback/download-only UI. Tag AC-100.11. No parser changes or broadened formats.
- [ ] Run both preview specs and existing preview tests; fix only measured responsive integration failures. Commit `test(e2e): prove integrated 390px attachment previews (#100)`.

## Task 11 — Real shell and guard regressions; bounded documentation

**Files:** create proposed `client/e2e/real/responsive-shell.spec.ts` and `client/e2e/mocked/responsive-shell.spec.ts` where needed; extend existing real `notes-session.spec.ts`, `notes-browsing.spec.ts` and real Task guard specs only if reuse is clearer than duplicating. Modify `docs/ai/HORIZON_DECISION_SUMMARY.md`, `docs/ai/HORIZON_PRODUCT_CONTEXT.md`; sync index with repository skill. Do not alter canonical knowledge-store repo without separate authorization.

- [ ] Real matrix: 390×844 touch and keyboard, 767/768, 1024, 1151/1152, 1440 (1440×900 and 768×900 retain existing coverage). Measure sidebar/rail/drawer/wrapper bounds, main width and document scrollWidth; ensure 256/64/280 capped actual CSS px and no clipped controls. For desktop choose Expanded→Compact→Hidden→open drawer→restore; reload retains choice; tablet independent Compact/Hidden; resize mobile and back retains correct desktop/tablet choice, drawer transient only. Invalid/blocked storage fallback from unit/mocked tests; separate owners using real auth establish no leakage; both themes, reduced motion, small-height drawer scrolling, active link and visible focus. Tag AC-100.6, .2 where genuine. No hard-coded screenshots as assertions.
- [ ] Real navigation: use actual router links across implemented Home, Today, Inbox, Tasks, Notes, Settings (preserve existing placeholder destinations/actions); deep links /notes/new, canonical note/task, refresh, list/back/origin and active title; drawer open/close and mode change do not add history entries. On Task create/edit dirty draft, measured split crossing (incl. 844/845 in unit test) preserves input and selected route; cancel then confirm guard navigation; real saved Task unaffected. On Note with real in-flight write, hold then continue real request using existing intercept pattern, attempt drawer/navigation where applicable; assert existing guard behavior, route promotion and saved note. Existing feature overlay may itself be modal: close via its own guard before opening shell drawer; never bypass modal focus. Sign-out cancellation no mutation, confirmed sign-out uses real session and /login; auth expiry or owner change while drawer open hides private profile/actions immediately and blocks private content, same-owner verification keeps draft. Use real API/session fixtures and existing session spec conventions, no route.fulfill/abort in real. Tag AC-100.5 and AC-100.7 on the integrated real regression that actually proves navigation & preserved workflows (full CI proof separately).
- [ ] Verify representative Home/Today/Inbox/Settings/Notes browse and Task list width; local corrective edits only with red tests. If a previously unimplemented feature is exposed, leave it unchanged. Don't skip/replace desktop/tablet scenarios.
- [ ] Run named real/mocked shell specs and relevant auth/Task/Notes suites. Commit `test(e2e): cover responsive modes navigation and session safety (#100)`.
- [ ] Correct only stale universal side-panel rule in two repo AI docs to already approved Notes direct-full-page exception; leave Tasks panel-first, taxonomy/origin/route semantics intact. Run `node .agents/skills/sync-docs-index/scripts/sync-index.mjs` and inspect diff for unrelated changes. Per A100-03, do not edit either ENG-002 copy; prepare proven responsive convention text for ENG-002 and narrow amendment text for canonical UI Foundations ADR actual file `20-Architecture/ADRs/ADR-004 - UI-foundations.md` in `krishna916/horizon-knowledge-store`: desktop-first preserved; mode bands/dimensions, manual desktop/tablet choices and local owner preference, mobile temporary drawer, workspace-local thresholds, stable routes/state/accessibility. No PRD-009 exclusion edit, other PRD/Constitution changes or ADR renumbering. Include prepared exact amendment and ENG-002 convention in evidence report for separate owner-authorized knowledge-store update, not cross-repo mutation by Luna without authority. Commit `docs: align responsive navigation context with accepted product rules (#100)`.

## Task 12 — Full verification, proof and delivery

**Files:** evidence report path above, catalogue and test markers, only scoped corrections if gates reveal actual defects.

- [ ] Reproduce baseline scenario on implemented app at 390×844 and representative 768/1024/1440. Attach sanitized before/after screenshots (real isolated fixture, no credentials or private content); report actual viewport, root/rem, document/main/sidebar/drawer/filename geometry, visible actions and local vs document scroll. Include exact artifact paths/Playwright attachments and linked screenshots in report as feasible; record commands, SHA, fixture context, light/dark, touch emulation, limitations. Distinguish measured facts from prior #99 report. AC-100.1 requires this record even if tagged test passes.
- [ ] Review every catalogue row: Playwright `test('…', { tag: ['@AC-100.3'] }, …)` and colocated Vitest `// @covers AC-100.6` immediately before test. AC-100.1/.2 can share focused geometry regression only if asserted and accompanied by measured report; .3/.5/.7/.8/.10 must have genuine real-browser tags. .7 still requires actual suite/hosted CI proof, not just marker. Confirm existing #78–80 and applicable old IDs remain covered. Baseline JSON unchanged, no waiver, no skipped tests, no unknown IDs.
- [ ] From client, execute full required commands on final candidate, not just impacted tests:
  ```bash
  npm run verify
  npm run e2e:coverage -- --gate
  npm run test:e2e
  npm run test:e2e:real
  ```
  Real stack running via `./start.sh` and ready, production build used by real config. Check current root/backend engineering verification instructions; run applicable backend/build checks as prescribed, even with no backend source change. Record actual commands and exits; investigate flakes as defects (no retries-to-green), make fixes test-first and rerun affected and final full gates. Validate no formatting, type, lint, coverage, build or test regressions. Inspect git diff for scope, privacy, guard and accessibility safety; check no accidental artifacts/secrets. Verify report paths resolve and committed changes match scope.
- [ ] Commit evidence and final scoped fixes. Push approved feature branch only after local gates pass. Create one PR targeting current repository integration branch (master) per AGENTS.md, link #100, include before/after evidence, full coverage table with file/level/status for AC-100.1–11, changes to transferred #78/#79/#80 criteria, exact commands/results, known limitations and pending knowledge-store publication if any. Do not claim physical-device testing, native PDF render, baseline reproduction, or existing CI evidence without actual proof.
- [ ] Monitor all hosted required checks including playwright-real and SonarCloud on final PR head SHA; review bot/reviewer findings against actual code, fix valid in-scope issues via TDD and rerun appropriate gates. No merge/closure with failing, missing, waived, flaky or stale check. Record final head/check results and any inability to verify in PR, then report to Krishna; owner controls merge and closure. Add evidence reference to #100 and related issue handoffs only as authorized at delivery. No independently opening/closing extra issues or modifying other repos.

## Review focus and completion conditions

| Risk | Required proof |
| --- | --- |
| Viewport remount loses edits | Task stateful child boundary regression plus real dirty Task flow; Note canonical promotion/outlet identity preserved |
| Drawer steals focus or leaks profile | Escape/outside/Close, cancelled/confirmed navigation, sign-out and auth privacy through actual portal |
| 390 app looks smaller but remains unusable | Real document/filename dimensions, stable actions, reachable long-name/picker/dialog controls, before/after evidence |
| Mocked success hides backend contract defects | Real isolated first-file, first-image, preview/download/detach and persisted counts/integrity |
| Coverage gate creates false confidence | Exact IDs, real levels, unmodified baseline, report actual suites and hosted checks separately |
| Unnecessary product redesign | unchanged PRD/task statuses/file semantics, #68 hierarchy, no new deps or backend, small feature-local fixes |

**Done:** D100-01–09 implemented with no unresolved material deviations; every AC-100.1–11 proven at approved level; integrated 390×844 #78/#79/#80 deferrals restored; desktop/tablet and existing insecure-origin cases retained; all local gates pass; evidence and PR coverage documented; hosted required checks and SonarCloud pass final SHA; owner reviews. Knowledge-store amendment and ENG-002 publication remain separately coordinated (prepared text and evidence cannot be silently omitted).

**Planning self-review:** Tasks 1/7/12 cover geometry and evidence; 2–6/11 cover all shell modes, persistence, privacy, navigation, Task threshold and state; 8/9/10 each restore one transferred mobile journey without changing original feature contract; 11/12 cover documentation and quality. No server changes, new dependency, PRD rewrite or broad implementation assumed. File names for newly created modules/specs, finite storage key, stable portal-host approach and catalogue/test granularity were approved as plan-specific choices; material deviations still require owner approval. The task-level test instructions reference actual existing source and fixtures; line numbers and current head must be revalidated by Luna before edits. No browser baseline, application tests or CI were executed during planning. The approved planning documents are published on the delivery branch; implementation and actual verification remain Luna’s responsibility.
