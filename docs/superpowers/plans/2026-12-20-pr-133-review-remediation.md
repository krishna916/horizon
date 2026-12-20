# PR #133 review remediation plan (Issue #100)

Status: **APPROVED by the owner on 2026-12-20** (RD-1 to RD-5, all as recommended). Recorded as E100-05.

- PR: [krishna916/horizon#133](https://github.com/krishna916/horizon/pull/133), reviewed head `1258ea41`.
- Parent plan: [2026-12-19-issue-100-responsive-shell.md](./2026-12-19-issue-100-responsive-shell.md). This plan amends it as E100-05.
- Sources:
  - Sol's independent review [6428226179](https://github.com/krishna916/horizon/pull/133#pullrequestreview-6428226179), findings F133-01 to F133-06.
  - CodeRabbit review 6428206049, whose fixes the owner approved on 2026-12-20 as E100-04 (batch in progress with Codex, not committed).

Guardrails are unchanged from the parent plan:

- No API, schema, backend or dependency changes.
- No skipped tests, waivers or longer timeouts. baseline.json stays unchanged.
- No route.fulfill, route.abort or SQL in the real specs.
- No edits to either ENG-002 copy.
- Owner isolation and the existing guards stay as they are. No design decision is reopened.
- Each bug gets a failing test before its fix. Visibility and focus behaviour is proven in a real browser, not only in jsdom.

## 1. What each finding is, after checking the code

| ID       | Severity          | Check against the code at `1258ea4`                                                                                                                                                                                                                                                                                                                          | Overlaps E100-04                                                                                                        | Disposition                                              |
| -------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| F133-01  | High              | **Confirmed.** `<aside>` (`AppSidebar.tsx:30`) is `h-full shrink-0` with no flex and no overflow. Master had `flex flex-col`. `AppShell` clips overflow, so at short heights the footer controls are cut off.                                                                                                                                                | E100-04 #2 restores `flex flex-col` only. That is **not enough** for F133-01.                                           | Fix (R1)                                                 |
| F133-02  | High              | **Confirmed.** `ownerPreferences` is initialised once (`useShellLayout.ts:54-60`). When the hook mounts during verifying, the key stays `null` after verification, so the next same-owner verification returns `hidden`.                                                                                                                                     | E100-04 #3 covers the owner-change case. Same root cause.                                                               | Fix (R2), absorbs E100-04 #3                             |
| F133-03A | Medium            | **Confirmed in Chromium:** `checkVisibility()` gives `false` for a `display:contents` wrapper and `true` for its child. The drawer portal (`AppShell.tsx:112`) is `contents`, so `findOpenModal` drops the open drawer.                                                                                                                                      | E100-04 #1, same fix                                                                                                    | Fix (R3), absorbs E100-04 #1                             |
| F133-03B | Medium            | **Confirmed.** `MODAL_SELECTOR` matches `dialog[open]`. The link popup (`RichTextToolbar.tsx:212`) is a non-modal `<dialog open>`. **Caveat:** every real app modal (Note guard, removal dialogs, preview) is also `<dialog open>` without `showModal()`, and they mark themselves with `aria-modal="true"`. A `:modal` selector would therefore break them. | No                                                                                                                      | Fix (R3)                                                 |
| F133-03C | Medium            | Plausible. Focus helpers stop if the first candidate refuses focus.                                                                                                                                                                                                                                                                                          | No                                                                                                                      | Fix (R3)                                                 |
| F133-04  | Medium            | **Confirmed.** In-flow mode buttons call `onModeChange` directly. Focus is only restored in the drawer's `onCloseAutoFocus` (`AppNavigationDrawer.tsx:40-48`), so an in-flow Expanded↔Compact or →Hidden change loses focus to `body`.                                                                                                                       | E100-04 #B5 covered the drawer case only                                                                                | Fix (R4)                                                 |
| F133-05  | Medium (test gap) | **Confirmed.** `notes-attachments.spec.ts:165-180` samples only the Bold button. The toolbar has 17+ commands, including Insert image, Insert table and table row/column controls that apply inside a table.                                                                                                                                                 | E100-06 additionally authorizes fixing #131 because the table-command reachability check depends on live toolbar state. | Add test (R5), plus reactive toolbar state under E100-06 |
| F133-06  | Low               | **Confirmed.** The evidence report says "pending/not run" (lines 81, 102, 142) while line 50 says the runs passed. It does not cite hosted CI run 50568922519 on `1258ea4`. The PR description says CI is pending.                                                                                                                                           | E100-04 #9                                                                                                              | Fix last (R6), absorbs E100-04 #9                        |

E100-04 items that Sol did not raise stay as approved:

- Cross-tab write of only the changed band (#4).
- Sign-out contrast, reduced motion and `cn()` (#5–7).
- Plan `cd client` (#8).
- Copy-list additions (#9 part).
- `@AC-100.1` tag (#10).
- #134 for `--ring` and the z-index scale.

## 2. Owner decisions (approved 2026-12-20: recommendation chosen for each)

| #    | Decision                                               | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                 | Alternative                                                                                                                                                                      |
| ---- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RD-1 | Scroll strategy for the in-flow sidebar (F133-01)      | **One scroll column.** The `<aside>` becomes `flex flex-col overflow-y-auto overscroll-contain`, and the content is `min-h-full flex-col` with the footer `mt-auto`. When it fits, the footer sits at the bottom. When it doesn't, the whole column scrolls, so every control stays reachable. The primary nav's own `overflow-y-auto` is removed to avoid nested scrolling.                                   | Keep branding and footer fixed and scroll only the middle, with a fallback to whole-column scroll when the fixed parts alone overflow. That is more code and two scroll regions. |
| RD-2 | Focus after an in-flow mode change (F133-04)           | **Use Sol's destinations.** →Hidden: header "Open navigation" trigger. Expanded↔Compact: the newly selected mode button. Drawer→in-flow: unchanged. Only after a user-initiated mode change, and never while an editor, guard or confirmation modal owns focus.                                                                                                                                                | Always focus the selected mode button. That is impossible for Hidden, since the sidebar is removed.                                                                              |
| RD-3 | What counts as a modal (F133-03B)                      | **Native `dialog` only when `aria-modal="true"`** (or opened by `showModal()`, `:modal`). Radix `role=dialog`/`alertdialog` with `data-state=open` stays as today, so the Task overlay and guard layering is unchanged.                                                                                                                                                                                        | Use `:modal` only. That would break every app modal, which is rendered as `<dialog open aria-modal>`.                                                                            |
| RD-4 | Toolbar reachability scope (F133-05)                   | **Every visible command at 390×844 touch**, including Insert image (Notes) and the table row/column commands with the cursor inside a table. Each must have a non-zero target and an accessible name, be reachable with Tab and scroll into view inside the viewport. No command is activated except table insertion to show the table commands. A real defect found this way is fixed minimally and recorded. | Only the always-visible commands, which leaves the table commands unproven.                                                                                                      |
| RD-5 | Sequencing with the Codex E100-04 turn already running | **Let it finish, but don't commit it on its own.** Review its diff and then send this plan as one follow-up. That way R1/R2/R3 extend Codex's #1–3 fixes rather than racing them, and one E100-04+E100-05 commit set lands.                                                                                                                                                                                    | Stop the running turn now and restart from this plan. That wastes the work already done and risks half-applied edits.                                                            |

## 3. Tasks (each one Codex turn, test first)

### R1 — Sidebar height and scroll (F133-01 + E100-04 #2)

- **Failing test first.** Real Playwright in `e2e/real/responsive-shell.spec.ts`, at desktop Expanded 1280×360, desktop Compact 1280×360 and tablet Compact 1024×360:
  - every primary destination, the mode controls, Settings and Sign out can be reached by pointer after local scrolling of the aside, and by Tab;
  - each control's bounds are inside the viewport once focused or scrolled to;
  - no document scroll in either direction (`scrollHeight == clientHeight` and `scrollWidth == clientWidth` on the documentElement);
  - at 1440×900 the footer's bottom equals the aside's bottom (±1px).
- Keep the existing short-height mobile drawer test.
- **Fix** per RD-1. Widths of 256/64px and the breakpoints stay the same.

### R2 — Owner-tagged preference snapshot (F133-02 + E100-04 #3, #4)

- **Failing tests first** in `useShellLayout.test.tsx`:
  - mount while verifying, verify for an owner with Compact stored (repeat with Expanded), re-verify for the same owner with no `setMode`: the mode is kept;
  - the same after `ownerRevision` changes to a new owner;
  - tablet and desktop preferences stay independent;
  - storage blocked or throwing: the in-memory preference is kept;
  - an owner change or expiry still gives `hidden` and does not leak the previous owner's preferences;
  - a cross-tab change to desktop followed by `setMode` on tablet does not revert desktop.
- **Fix:**
  - when a verified `ownerKey` appears or changes, commit `{ownerKey, preferences}` to state, using a state-sync during render or a layout effect, with no flash;
  - when persisting, re-read storage and change only the active band;
  - keep the epoch and owner-revision checks;
  - `AuthenticatedSessionBoundary` stays the same.
- **Real-browser check:**
  - hold `/me` during a same-owner re-verification at a tablet width near the Task 845px switch;
  - the measured workspace width and the Task split/overlay state must not change.

### R3 — Focus helper correctness (F133-03 A/B/C + E100-04 #1)

- **Failing tests first.**
  - **Unit:** stub `checkVisibility` to mimic Chromium for `contents`; a non-`aria-modal` `<dialog open>` is not a modal; an `aria-modal` one is; when the first candidate refuses focus, the next one in scope gets it.
  - **Real browser:**
    - (a) the drawer under its `contents` portal is recognised and its controls are valid focus targets. Escape or close returns focus to the header trigger, or to the mode button after a mode change.
    - (b) with the Note link popup open, a drawer or guard close does not send focus into the popup.
    - (c) the Task and Note guards still get and keep focus.
    - (d) at tablet Hidden 900px with Task detail open, open the drawer and resize to 844px: focus stays in the drawer; Escape closes the drawer first, and only then does the Task overlay take focus.
- **Fix:**
  - in `isExposed`, skip `checkVisibility` on `display: contents` ancestors and keep every other check;
  - change `MODAL_SELECTOR` per RD-3;
  - the focus transfer falls through to the next eligible candidate;
  - the Task layout-transition restore gets the same fall-through;
  - the active-guard focus priority stays.

### R4 — Keyboard focus on in-flow mode changes (F133-04)

- **Failing tests first** in real Playwright, desktop and tablet as applicable, using the keyboard (Enter/Space) on each mode button:
  - Expanded→Compact and Compact→Expanded: the selected mode button is focused;
  - Expanded→Hidden and Compact→Hidden: "Open navigation" is focused and works;
  - drawer→in-flow: unchanged;
  - an unrelated resize or re-verification does not move focus out of an active editor or guard.
- **Fix:**
  - `AppSidebar` / `SidebarLayoutSelector` record a "pending mode-change focus" intent on user activation;
  - after commit, a layout effect focuses the RD-2 destination with `focusTargetSafely`;
  - no timers;
  - skipped if a modal or guard owns focus.

### R5 — Toolbar reachability at 390px (F133-05)

- E100-06 amends E100-02: fix #131 in this PR because the RD-4 table reachability check depends on the toolbar reflecting editor transactions and selection changes. Add Vitest coverage for Bold active/inactive and table command enabled/disabled state for both Note and Task description toolbar labels.
- Add one real test to `e2e/real/notes-attachments.spec.ts` (tag `@AC-100.2` or whichever criterion covers the 390px editor; confirm in `catalog/stories/100.yaml`).
- Enumerate commands from `getByRole('toolbar', { name: /formatting/ })` → `getByRole('button')`, then insert a table to bring up the table commands. Assert per command:
  - a non-zero box and an accessible name;
  - reachable by Tab, following the toolbar's own key model;
  - after `scrollIntoViewIfNeeded`, the box is inside the viewport and inside the toolbar's scroll container.
- Failure messages name the command, the viewport and the bounds.
- Don't filter out zero-size or clipped commands.
- The existing Bold/Link and attachment assertions stay.

### R6 — Evidence and PR description (F133-06 + E100-04 #8–10)

Done last, after the final head's CI result. It covers:

- the final SHA plus a link to its hosted CI run and SonarCloud gate;
- the locally tested SHAs;
- separating the `f96f708` screenshots from later runs, without claiming a recapture;
- reconciling the pending wording, the verification table, AC-100.7 and the acceptance mapping;
- keeping the touch-emulation and PDF-fallback limitations;
- adding E100-04 and E100-05 rows to the parent plan;
- updating the PR description.

## 4. Verification before push (Claude)

Run on the final candidate:

- `npm run verify`;
- the coverage gate (0 gaps, 0 new waivers);
- the full mocked Playwright suite;
- the full real Playwright suite;
- the new R1/R3/R4/R5 specs three times in a row.

The backend is unchanged, so the backend suite is not rerun (no `server/` diff).

After that:

- push and reply on each CodeRabbit and Sol thread, then resolve it;
- hosted CI on the final head decides AC-100.7.
