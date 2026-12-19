# Issue #100 — Responsive application shell and 390px Notes acceptance

**Date:** 2026-12-19 · **Owner:** Krishna · **Intended implementer:** Luna  
**Status:** D100-01–09 and consolidated design approved by Krishna on 2026-12-19. Implementation plan, feature branch and Luna handoff approved by Krishna on 2026-12-19. Execution follows the issue #100 handoff. Review amendments A100-01–04 and follow-up refinements F100-01–04 approved by Krishna on 2026-12-19 (§§3.1–3.2).  
**Issue:** [#100](https://github.com/krishna916/horizon/issues/100) · **Roadmap:** [#14](https://github.com/krishna916/horizon/issues/14) · **Related:** [Notes epic #4](https://github.com/krishna916/horizon/issues/4), [#68](https://github.com/krishna916/horizon/issues/68), [#19](https://github.com/krishna916/horizon/issues/19), [#78](https://github.com/krishna916/horizon/issues/78), [#79](https://github.com/krishna916/horizon/issues/79), [#80](https://github.com/krishna916/horizon/issues/80).

## 1. Intent and scope

Make the existing authenticated web application usable at narrow viewport widths without compromising the desktop-first experience. A shared responsive shell, not per-feature shell hacks, must restore the three deferred 390×844 Notes acceptance journeys. Also let users reclaim workspace width on desktop by selecting a compact rail or hiding the sidebar.

The PR #99 report records a 256px sidebar, 134px workspace, and a zero-width filename column at 390×844. This was reported by Luna, not independently reproduced by the planning consultant. The existing shell source confirms fixed sidebar and header constraints. Reproduce and capture sanitized baseline measurements before editing; do not treat the existing 768×900 attachment test or the #80 mobile modal-only test as integrated mobile acceptance.

**In scope:** application shell, header, navigation and drawer; per-user device-local layout preference; necessary feature-local responsive/accessibility fixes; real and mocked browser coverage; bounded documentation alignment. Preserve implemented navigation, session privacy, feature state, existing route semantics and all previous acceptance criteria.

**Out of scope:** server/API/schema changes, storage/recovery policy or lifecycle behavior, new Search/Capture/Notifications/Help/Inbox/Today/Trash features, a native app, new design system, Task workflow redesign, unrelated refactors, new dependencies without explicit owner approval, #98 release/per-installation gates, new release or milestone policy.

## 2. Sources and reconciliation

| Source | Binding interpretation / observation |
| --- | --- |
| #100 and #14 | #78, #79 and #80 are merged; the 390×844 criteria remain outstanding, not waived. #100 is the approved next focus; no new scheduling decision. |
| PRD-009 Navigation v1.1 §§5, 16; FR-008–011 | Responsive shell sizing/collapse is excluded. Preserve taxonomy, canonical paths, deep links, origin/history and the Notes-only direct full-page exception. |
| PRD-005 Notes v1.1 FR-003–006, FR-017–018, §§8, 12 | Optional title, direct editor, autosave, file and image ownership, confirmation and preview; unchanged. |
| PRD-004 Tasks §8, #19 and approved Tasks design | Tasks retain contextual panel-first behavior, canonical full page and existing guarded editing. #19 already implements a measured-workspace narrow overlay below 845px. |
| PRD-000 §9; HORIZON_CONSTITUTION v1.1 §2.4 | Separate Tasks and Notes navigation; facts over states; no lifecycle changes. |
| ENG-002 §7; root and client AGENTS.md; DESIGN.md | Shared layout belongs to application layer; existing feature ownership, grayscale design and named React imports, existing theme, approved testing conventions. |
| [#68 Notes DESIGN-SPEC](https://github.com/krishna916/horizon/blob/master/docs/design/notes-workspace/DESIGN-SPEC.md) | 256px desktop sidebar, 900/600px mockup rail/hidden were Notes-only reference, not global production contract; preserve full-page document hierarchy, 808px outer/736px prose max, accessible compact toolbar and separate Files. |
| [UI Foundations ADR](https://github.com/krishna916/horizon-knowledge-store/blob/main/20-Architecture/ADRs/ADR-004%20-%20UI-foundations.md) | Accepted desktop-first philosophy; responsive standards previously deferred. Issue/PRDs refer to ADR-001 but actual knowledge-store file is ADR-004 - UI-foundations.md; do not renumber. |
| [HORIZON_DECISION_SUMMARY](https://github.com/krishna916/horizon/blob/master/docs/ai/HORIZON_DECISION_SUMMARY.md), [HORIZON_PRODUCT_CONTEXT](https://github.com/krishna916/horizon/blob/master/docs/ai/HORIZON_PRODUCT_CONTEXT.md) | Stale universal panel-first statements; correct only to the already-accepted Notes exception, not broader scope. |
| [PR #99](https://github.com/krishna916/horizon/pull/99), #79, #80 | Deferrals transfer integrated mobile acceptance only; retain existing tests and File semantics. |
| [#103 coverage workflow](https://github.com/krishna916/horizon/blob/master/.agents/skills/e2e-coverage/SKILL.md) | Catalogue IDs, real-backend tests for persisted/session behavior, mocked tests for deterministic failures, no baseline additions or unapproved waiver. |

Attached HORIZON_STATUS snapshot predates merged #76–80; use the current roadmap/issues, not that stale delivery checklist. The existing source of truth is the canonical knowledge store and accepted decisions. No claim of independently reproducing the reported baseline, inspecting the original local screenshot or running tests in planning.

## 3. Approved decisions and approaches

All nine decisions approved by Krishna in this brainstorming session on 2026-12-19.

| ID | Approved decision | Alternatives / rationale |
| --- | --- | --- |
| D100-01 | Three-mode adaptive shell: expanded desktop, compact tablet rail, hidden mobile navigation drawer. | Two-mode desktop/drawer simpler but loses immediate tablet navigation; bottom navigation adds new taxonomy/presentation and consumes editor height. |
| D100-02 | Desktop may explicitly select Expanded, Compact or Hidden. | Two-state toggle cannot offer both rail and maximum workspace. Hidden is not browser fullscreen. |
| D100-03 | Desktop ≥1152 CSS px, tablet 768–1151px, mobile ≤767px; Expanded 256px, rail 64px, drawer 280px capped to available viewport. | #68 mockup 900/600px does not reflect Task 845px workspace threshold; at 1024px rail leaves 960px, while expanded leaves 768px. Exact CSS pixel dimensions prevent rem/root-font-dependent widths; measure actual desktop baseline and document intentional size delta if present. |
| D100-04 | Sidebar layout selector; hidden header control opens temporary drawer. Same drawer for mobile and Hidden layout; accessible labels, Escape, outside click, focus restoration, no history entries, existing guards authoritative. | No separate desktop/mobile navigation logic; avoid extra header clutter. |
| D100-05 | Independent owner-scoped, device-local desktop and tablet preferences; defaults expanded and compact; transient drawer; invalid/blocked storage fallback. | Session-only loses preference; account-level sync unjustified. |
| D100-06 | Existing desktop header design; tablet flexible search and reduced spacing; minimal mobile header. Hide nonfunctional search, notification and help placeholders on mobile; retain current Capture placeholder, profile and sign-out access in drawer. Correct route title/active matching. | No new global feature interactions. |
| D100-07 | Necessary feature-local responsiveness/accessibility corrections only, retain Task and Note contracts; preserve selection/drafts on resize. | No global overflow-clipping workaround or unrelated UI redesign. |
| D100-08 | Approved coverage catalogue AC-100.1–11, mobile 390×844 plus 767/768, 1024, 1151/1152 and 1440 width regressions, real and mocked suites, full CI. | Distinguish mocked failures, real persistence and touch emulation from physical devices/screen-reader testing. |
| D100-09 | Issue-specific design/plan/verification records in Horizon, narrow UI Foundations ADR amendment in canonical knowledge store, proven ENG-002 layout convention after implementation; correct stale repo AI navigation statements; no other PRD/Constitution edits or ADR renumbering. | Responsive standards extend existing desktop-first ADR without new architecture or product policy. |

### 3.1 Review amendments (approved 2026-12-19)

A plan review against the code at `18c1d26` surfaced four gaps. Krishna approved these decisions on 2026-12-19; the matching plan corrections (PC-1–4) are in the [implementation plan](../plans/2026-12-19-issue-100-responsive-shell.md#review-amendments-2026-12-19).

| ID | Approved decision | Alternatives / rationale |
| --- | --- | --- |
| A100-01 | Sign-out failure alert shown at shell (header) level in every mode, and in the navigation surface when visible; logout state hoisted out of `AppSidebar`. Consume safely after commit; avoid duplicate announcements (F100-03). | Auto-opening the drawer forces a modal on the user; showing it only in the drawer hides it on mobile/Hidden. |
| A100-02 | Resize- or mode-driven Task split/overlay transitions preserve focus, caret and scroll where the previous target remains valid for the new presentation; modal/guard focus takes precedence (F100-01). User-initiated overlay open/close keeps existing focus behaviour. | Treating a layout change as a dialog open pulls focus out of an active draft. |
| A100-03 | ENG-002 (both copies) and ADR-004 amendment text are prepared in the evidence report only; neither copy is edited in the #100 PR. | Matches the handoff; the repo and knowledge-store ENG-002 copies already differ. |
| A100-04 | Rail labels use the installed `radix-ui` Tooltip plus `aria-label`. | Native `title` does not show on keyboard focus or touch. |

### 3.2 Follow-up review refinements (approved 2026-12-19)

Krishna approved these four implementation refinements after reviewing the Opus amendments at `f4f3f67`. They clarify existing behavior and acceptance, do not change D100-01–09, and take precedence over any conflicting earlier wording. The implementation plan maps them to the affected tasks without creating new acceptance IDs.

| Finding | Binding refinement |
| --- | --- |
| F100-01 | Task layout transitions preserve editor identity/draft and restore focus/caret only when the previous target is connected, visible, focusable and belongs to the currently permitted focus scope. If a split-to-overlay transition starts with focus in the list/sidebar/drawer, focus a logical control inside the new Task modal instead. An active navigation guard or other permitted topmost modal owns focus; never steal it or focus inert/private UI. Coordinate closing the drawer and opening the Task modal, avoid competing focus traps, preserve relevant scroll positions within the new containers' valid range and retain user-initiated overlay behavior. Prove both directions and the drawer-mode transition in a real browser. |
| F100-02 | Preserve #80's existing download-only experience for DOCX/XLSX/PPTX/TXT/CSV: selecting the filename opens the existing **Download to open** modal, with no preview API request or unsupported content renderer; Download original and direct row download retain exact original bytes, Close/Escape returns focus and editor context. Do not remove the filename action or change File contracts. |
| F100-03 | Consume the stored logout failure from a committed, lifecycle-safe shell operation, not a destructive render-time initializer. Repeated StrictMode setup must not clear the already displayed failure; mode/drawer changes must not re-consume it. Show the header error in every mode and the navigation-surface copy when visible without duplicate live announcements; respect active modal and verified-session scope. Preserve existing logout sequence and retry. |
| F100-04 | Geometry assertions cover document and main scroll hosts, positive usable filename width, left/right bounds and actual reachability/interaction of visible controls. Intentional local toolbar/code/table/preview scrolling remains permitted; scroll each toolbar command into view or keyboard-focus it and prove usable, rather than requiring every control to fit simultaneously. Modal controls are operable within their modal bounds. The baseline must reproduce a meaningful usability failure (record actual failed assertions, not demand every metric fail or fabricate a known result). |

## 4. Production experience

### Shell modes and preferences

| Viewport | First-ever/default mode | Explicit available choices | Rendered navigation |
| --- | --- | --- | --- |
| ≥1152px | expanded | expanded, compact, hidden | 256px sidebar, 64px rail or header-triggered drawer |
| 768–1151px | compact | compact, hidden | 64px rail or header-triggered drawer |
| ≤767px | hidden | none; drawer open/close only | full-width workspace, header-triggered drawer |

Persist only the two finite enum values for the current verified user, scoped to this browser/device. Tablet choices do not overwrite desktop values. Mobile has no stored mode. Do not persist open drawer, route, user content, credentials or draft state. Unavailable storage, exceptions, unknown or invalid values yield defaults and in-memory operation; keep active state usable. Apply preferences only once session owner is verified; on logout, owner revision change or session denial close/hide navigation and do not expose previous owner information. No server changes.

Opening/closing a drawer or selecting a shell preference is layout state, not a navigation route or history operation. A resize adjusts presentation only: do not remount the application outlet, active Note editor, Task state providers, or replace the route merely because a breakpoint changes. Close obsolete drawer when switching to an in-flow navigation mode; ensure focus is safe and no stale backdrop remains. Preserve currently selected item, draft, caret/scroll where practical, saved/failed/uncertain operation states, query and route context.

### Navigation and header

Reuse one set of workspace destinations, action callbacks, profile/session/logout logic and active-route rules. Existing Home, Today, Inbox, Tasks, Notes, Settings only. Workspace grouping and route taxonomy unchanged. Home matches exact root; match nested paths at segment boundaries, including Notes new/id and Tasks id, without matching unrelated /tasks-extra or /notes-extra. Preserve existing accessible link semantics and actual router navigation/actions. Desktop header retains existing visual style, header title and existing placeholders. Tablet search can shrink and header spacing can reduce; no document overflow. Mobile title + visible accessible menu button, no nonfunctional search/notification/help placeholders. Capture placeholder remains available in navigation surface until its own epic; no new Capture functionality.

Expanded sidebar exposes layout selector; rail exposes accessible icon selector with labels/tooltips. Hidden header exposes navigation trigger; its temporary 280px capped drawer contains labeled navigation, Capture, profile, Settings, sign-out and layout selector appropriate to viewport (tablet two modes, desktop three; no layout selector on mobile). A closed drawer contains no focusable hidden duplicates. Drawer navigation does not alter saved mode. Reuse existing installed modal primitives where feasible (existing Radix dialog usage in Task), not new dependencies.

### Approved interaction and privacy mechanics

- On drawer dismissal via Escape, backdrop or explicit Close, restore focus to trigger where available. On choosing a destination/sign-out, hand off to existing router/action; close temporary drawer so a blocked-draft confirmation can own focus. If route is blocked and user stays, remain on original route with draft retained and focus returned to a visible logical control. Do not skip guards or start sign-out mutation before the existing navigation succeeds.
- Keep drawer content behind the authenticated-session boundary, including any portal layer. On verification/denial/owner change, close or hide drawer immediately and avoid restoring focus to inert private UI. Do not expose cached profile/email after auth is no longer verified. Never persist private data or introduce a separate auth mechanism.
- Maintain focus containment, dialog title, accessible names, visible focus, touch affordance, reduced motion and vertical navigation scrolling on short screens. Avoid two simultaneous navigation/draft modal traps; never let Escape dismiss unrelated unsafe writes. Preserve existing Note/Task modal behavior.
- Size shell using real available width, allow main/header flex children to shrink, maintain one primary workspace scroll container and viewport usable height on narrow/mobile browsers. Avoid hiding document overflow to make a test pass; local intentional scrolling only for rich text, toolbar, long code/table or preview bodies.

### Feature-local requirements

Notes: direct editor for New and existing notes, first meaningful creation promotes the route in place without losing caret, no Note side panel. Preserve 808px document/736px prose max design; adapt narrow padding and sticky action row. Visible toolbar commands remain reachable even if toolbar scrolls locally or wraps; focus/menus must not clip. Files below body; flexible filename column with accessible full name, long names wrap or truncate, usable picker/download/remove/retry/progress controls. Confirm removal and failure/uncertainty keep existing mutation/ownership semantics. Preview is existing file modal; image, native PDF or supported fallback, Markdown with embedded Mermaid, standalone Mermaid. Download-only formats keep the existing Download to open modal with no preview API request, original download from modal and row, and return/focus (F100-02). Maintain editor return/focus and original bytes; scope does not change rendering security or File APIs.

Tasks: preserve existing list/detail and create flows, selected task query, canonical /tasks/{id}, Back/origin context, resizable split at workspace width ≥845px and modal overlay below; retain last requested ratio and draft/selection during mode transitions. Verify no state loss; if layout refactoring would introduce product/guard changes, stop and ask. No new Task data or lifecycle fields.

Home/Today/Inbox/Settings and Notes browse: verify representative existing surfaces, reflow long content and controls as needed only. Existing Cards/List preference and canonical route preserved. No new pending features.

## 5. Acceptance, traceability and proof

| ID | Approved test level | Required evidence / implementation surface |
| --- | --- | --- |
| AC-100.1 | any | Reproduce 390×844 baseline on actual running app; record actual viewport, document/main/sidebar/filename metrics and sanitized screenshots before/after; design report. |
| AC-100.2 | any | Actual browser at 390×844: document scrollWidth ≤390 and main scrollWidth ≤ clientWidth, positive usable filename width, actual reachability and both horizontal bounds of visible controls after intentional local scrolling if needed; check long filename/actions and not merely hidden overflow. AppShell, header/sidebar/content, NoteEditorPage, Files/AttachmentRow. |
| AC-100.3 | e2e | Real first-file Note create, upload, original byte download, cancel/confirm versioned detach, correct counts including reload. |
| AC-100.4 | any | Deterministic uncertain/failure/retry states, keyboard focus, Escape/Cancel and actionable failures for files. Retain existing insecure-origin coverage. |
| AC-100.5 | e2e | Mobile/tablet/desktop navigation, route/title/active, deep link, refresh, Back/origin, logout/session privacy, dirty Task/Note navigation; actual router and real backend for persisted/session contract. |
| AC-100.6 | any | Breakpoint borders, drawer focus/escape/outside-click/scroll, layout persistence and invalid storage, resize without remount or losing selection, visible controls, placeholder treatment, both themes, reduced motion, keyboard/touch, representative current workspaces. |
| AC-100.7 | e2e | Full real and mocked Playwright suites, frontend verify and actual hosted CI+SonarCloud final SHA. Tagged real E2E regression plus recorded command/hosted evidence; a test tag alone is not proof CI ran. |
| AC-100.8 | e2e | 390×844 first-image create, authenticated editor rendering and card thumbnails, confirmed removal/cancel and saved content. |
| AC-100.9 | any | 390×844 progress/retry/failed and uncertain image states, keyboard/touch/focus, guard and no overflow. |
| AC-100.10 | e2e | 390×844 integrated editor→preview→original download/close→same context for image, native PDF or supported fallback, Markdown+Mermaid and standalone Mermaid; download-only filename→Download to open modal (no preview API), modal and row byte-identical downloads and restored context. |
| AC-100.11 | any | 390×844 integrated preview loading/failure/retry, focus, touch/keyboard, no inaccessible filenames or clipped actions; retain #80 modal-only test. |

Run representative widths 390×844, 767/768, 1024, 1151/1152, 1440 (existing tablet 768×900 and desktop 1440×900 retained). Measure actual rendered geometry, including main content and any clipped descendants; test 390 with touch emulation and keyboard, both themes and prefers-reduced-motion. The desktop and tablet journeys already have regression baselines. Use actual app browser evidence, clearly label real backend versus injected failure/mock. Do not claim physical-device or screen-reader validation unless performed. Record any limitations honestly; no silent waiver.

Follow #103 e2e-coverage workflow: create story 100 catalogue with the approved IDs and levels, tag tests accurately, no skipped tests, no new baseline gaps/waivers, preserve existing IDs and existing #78–80 tests. Use actual real backend fixtures and existing mocked failure harness; no fake real coverage. Required commands from client/package.json: npm run verify, npm run test:e2e, npm run test:e2e:real, npm run e2e:coverage -- --gate. Run applicable backend verification per current repo and all hosted required checks including playwright-real and SonarCloud on final head. Report actual results and screenshot paths; link #78/79/80 handoff criteria. No PR until local verification passes; final review and hosted CI before closure.

## 6. Documentation and delivery

Proposed repository paths approved in D100-09:
- docs/superpowers/specs/2026-12-19-issue-100-responsive-shell-design.md
- docs/superpowers/plans/2026-12-19-issue-100-responsive-shell.md
- docs/superpowers/verification/2026-12-19-issue-100-responsive-shell.md (Luna produces actual evidence)

Amend only responsive shell policy in the canonical UI Foundations ADR at its verified existing path; note issue #100 and #68 reference and preserve desktop-first principle. Do not edit the PRD-009 exclusions, product taxonomy or Constitution. Correct the stale two repo AI-context statements about universal side panels (Notes direct editor only). After proven implementation, prepare reusable responsive convention text for ENG-002 in the evidence report (A100-03: neither ENG-002 copy is edited in the #100 PR); run sync-docs-index for any changed docs/ai markdown per AGENTS.md. Coordinate knowledge-repo amendment as separate authorized documentation action, no arbitrary cross-repo commit or renumbering. Do not mix unrelated document updates or close issues solely from planning.

Implementation planning follows approved design review. Luna executes inline, no worktrees, subagents or delegation, TDD, task-by-task focused verification and commits, complete local/hosted quality gates, one dedicated issue/PR for #100. This document records the approved design; implementation and verification evidence are produced by Luna. No product code has been written as part of planning.
