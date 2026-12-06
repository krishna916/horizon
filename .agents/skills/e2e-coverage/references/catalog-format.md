# Catalogue format

## `client/e2e/catalog/stories/<issue>.yaml`

```yaml
issue: 71
title: "[Notes] Create and edit rich-text Notes with reliable autosave"
epic: 4                     # parent epic number if the issue names one
snapshotAt: 2026-12-06      # date the criteria were last imported/refreshed
criteria:
  - id: AC-71.1
    text: >-
      A Note is not created on opening an untouched blank editor, including when
      the UI renders a title placeholder or `Untitled note` fallback.
    level: e2e
  - id: AC-71.4
    text: >-
      On optimistic-locking 409 Conflict, autosave pauses; the newest local draft
      remains intact and the user chooses Keep my version or Load latest version.
    level: any
  - id: AC-71.8
    source: policy          # came from an "Approved … policy" section, not the AC checklist
    text: "Test session-expiry/relogin to same owner, mismatch/other owner, explicit logout…"
    level: e2e
  - id: AC-71.9
    text: "…"
    level: e2e
    waiver: "Needs a forced browser crash; covered by Vitest only"
  - id: AC-71.3
    status: retired         # removed from the issue; ID is never reused
```

Fields:

| Field | Required | Notes |
|---|---|---|
| `issue`, `title` | yes | From the GitHub issue. |
| `epic` | no | Parent epic number. |
| `snapshotAt` | yes | `YYYY-MM-DD`. |
| `criteria[].id` | yes | `AC-<issue>.<n>` or `BUG-<issue>.<n>`; `n` starts at 1 and only grows. |
| `criteria[].text` | yes unless retired | Close to the issue wording; trim but don't reinterpret. |
| `criteria[].level` | yes unless retired | `e2e` or `any`. |
| `criteria[].source` | no | `ac` (default) or `policy`. |
| `criteria[].waiver` | no | Reason string. Only meaningful on `e2e`. |
| `criteria[].status` | no | `retired` only. |

## `client/e2e/catalog/journeys.yaml`

```yaml
- id: J-NOTE-SIGNOUT-UNSAVED
  title: Sign out with unsaved Note edits shows the decision dialog
  relatedIssues: [87, 71, 43]
  steps: |
    login → open note → type → sign out → dialog → cancel keeps draft → confirm discards
```

Journeys are always level `e2e` and need a test under `client/e2e/real/`. Use them for flows that cross features or stories, where bugs tend to hide between two individually-tested pieces.

## `client/e2e/catalog/baseline.json`

```json
{ "gaps": ["AC-16.2", "AC-17.1"] }
```

Sorted list of IDs that were uncovered at the initial import (`npm run e2e:coverage -- --write-baseline`). The gate fails if a listed ID becomes covered (remove it) or if a gap appears that isn't listed.
