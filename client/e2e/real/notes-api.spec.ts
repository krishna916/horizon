import { randomUUID } from 'node:crypto';
import type { APIResponse } from '@playwright/test';
import {
  createApi,
  type CreateNoteInput,
  type CreatedNote,
  type NoteDetail,
  type NoteListRawParams,
} from '../support/api';
import { expect, test } from '../support/fixtures';
import { createOtherOwnerContext, uniqueTagName } from '../support/tag-test-helpers';

type NotesApi = ReturnType<typeof createApi>;

interface NoteProblemDetails {
  type?: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  errors?: Record<string, string>;
}

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

function textDocument(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function epochNanoseconds(value: string): bigint {
  const epochMilliseconds = Date.parse(value);
  if (Number.isNaN(epochMilliseconds)) throw new Error(`Invalid Note timestamp: ${value}`);
  const fraction = value.match(/\.(\d+)(?=Z$|[+-]\d{2}:\d{2}$)/)?.[1] ?? '';
  const fractionNanoseconds = BigInt(fraction.padEnd(9, '0').slice(0, 9) || '0');
  return BigInt(epochMilliseconds) * 1_000_000n + (fractionNanoseconds % 1_000_000n);
}

function sortByUpdatedAt(notes: NoteDetail[], direction: 'asc' | 'desc'): NoteDetail[] {
  return [...notes].sort((left, right) => {
    const leftTime = epochNanoseconds(left.updatedAt);
    const rightTime = epochNanoseconds(right.updatedAt);
    if (leftTime !== rightTime) {
      const ascending = leftTime < rightTime ? -1 : 1;
      return direction === 'asc' ? ascending : -ascending;
    }
    return direction === 'asc' ? left.id - right.id : right.id - left.id;
  });
}

async function readProblemDetails(
  response: APIResponse,
  expectedStatus: number
): Promise<NoteProblemDetails> {
  expect(response.status()).toBe(expectedStatus);
  expect(response.headers()['content-type']).toContain('application/problem+json');
  const body = await response.text();
  expect(body).not.toMatch(/stackTrace|Exception|com\.krishnamurti\.horizon/i);
  const problem = JSON.parse(body) as NoteProblemDetails;
  if (problem.type !== undefined) expect(problem.type).toBe('about:blank');
  expect(problem.status).toBe(expectedStatus);
  return problem;
}

async function expectValidationProblem(response: APIResponse): Promise<NoteProblemDetails> {
  // NoteExceptionHandler.validationFailure defines the shared Note validation envelope.
  const problem = await readProblemDetails(response, 400);
  expect(problem).toMatchObject({
    title: 'Validation Failed',
    detail: 'The Note request contains invalid fields.',
    instance: '/api/v1/notes',
  });
  expect(Object.keys(problem.errors ?? {})).not.toHaveLength(0);
  return problem;
}

async function expectNoNotes(api: NotesApi): Promise<void> {
  const response = await api.listNotes();
  expect(response.items).toHaveLength(0);
  expect(response.counts).toEqual({ active: 0, archived: 0 });
}

async function requireNote(api: NotesApi, id: number): Promise<NoteDetail> {
  const result = await api.getNote(id);
  expect(result.status).toBe(200);
  if (!result.note) throw new Error(`Note ${id} was not returned`);
  return result.note;
}

function expectSameProblemShape(problems: NoteProblemDetails[]): void {
  const reference = problems[0];
  if (!reference) throw new Error('Expected owner-safe not-found responses');
  const keys = Object.keys(reference).sort();
  for (const problem of problems) {
    expect(Object.keys(problem).sort()).toEqual(keys);
    expect(problem.status).toBe(reference.status);
    expect(problem.title).toBe(reference.title);
    expect(problem.detail).toBe(reference.detail);
  }
}

test(
  'keeps Note reads, writes, lists, and counts scoped to the owner',
  { tag: ['@AC-69.1', '@AC-69.7', '@AC-69.8'] },
  async ({ api, browser, baseURL }) => {
    const firstActive = await api.createNote({ title: uniqueTitle('Owner A active') });
    const secondActive = await api.createNote({ title: uniqueTitle('Owner A active') });
    const archivedTitle = uniqueTitle('Owner A archived');
    const archived = await api.createNote({ title: archivedTitle });
    const deletedTitle = uniqueTitle('Owner A deleted');
    const deleted = await api.createNote({ title: deletedTitle });

    const archiveResponse = await api.archiveNote(archived.id, archived.version);
    expect(archiveResponse.status()).toBe(200);
    const deleteResponse = await api.deleteNote(deleted.id, deleted.version);
    expect(deleteResponse.status()).toBe(200);

    const otherContext = await createOtherOwnerContext(browser, baseURL);
    try {
      const otherApi = createApi(otherContext.request);
      const foreignTitle = uniqueTitle('Owner B private');
      const foreign = await otherApi.createNote({ title: foreignTitle });
      const foreignArchived = await otherApi.createNote({
        title: uniqueTitle('Owner B archived'),
      });
      const foreignArchiveResponse = await otherApi.archiveNote(
        foreignArchived.id,
        foreignArchived.version
      );
      expect(foreignArchiveResponse.status()).toBe(200);
      const missingId = -1;
      const hiddenResponses = await Promise.all([
        api.getNoteRaw(missingId),
        api.updateNoteRaw(missingId, {
          expectedVersion: 0,
          title: uniqueTitle('Missing update'),
        }),
        api.getNoteRaw(foreign.id),
        api.updateNoteRaw(foreign.id, {
          expectedVersion: foreign.version,
          title: uniqueTitle('Foreign update'),
        }),
        api.getNoteRaw(deleted.id),
        api.updateNoteRaw(deleted.id, {
          expectedVersion: deleted.version,
          title: uniqueTitle('Deleted update'),
        }),
      ]);
      const problems = await Promise.all(
        hiddenResponses.map((response) => readProblemDetails(response, 404))
      );
      expectSameProblemShape(problems);
      for (const problem of problems) {
        expect(problem).toMatchObject({
          title: 'Note Not Found',
          detail: 'The requested Note was not found.',
          instance: '/api/v1/notes',
        });
        for (const privateValue of [
          String(missingId),
          String(foreign.id),
          String(deleted.id),
          foreignTitle,
          deletedTitle,
          archivedTitle,
        ]) {
          expect(problem.detail).not.toContain(privateValue);
        }
      }

      const [activePageZero, activePageOne, archivedPage, foreignPage, foreignArchivedPage] =
        await Promise.all([
          api.listNotes({ collection: 'active', page: 0 }),
          api.listNotes({ collection: 'active', page: 1, size: 1 }),
          api.listNotes({ collection: 'archived', page: 0 }),
          otherApi.listNotes({ collection: 'active', page: 0 }),
          otherApi.listNotes({ collection: 'archived', page: 0 }),
        ]);
      const activeIds = activePageZero.items.map((note) => note.id);
      expect(activeIds).toHaveLength(2);
      expect(activeIds).toEqual(expect.arrayContaining([firstActive.id, secondActive.id]));
      expect(activeIds).not.toContain(foreign.id);
      expect(activeIds).not.toContain(deleted.id);
      expect(activeIds).not.toContain(archived.id);
      expect(activePageZero.counts).toEqual({ active: 2, archived: 1 });
      expect(activePageOne.counts).toEqual(activePageZero.counts);
      expect(activePageOne.items).toHaveLength(1);
      const pageOneNote = activePageOne.items[0];
      if (!pageOneNote) throw new Error('Expected an active Note on page one');
      expect([firstActive.id, secondActive.id]).toContain(pageOneNote.id);
      expect(archivedPage.items.map((note) => note.id)).toEqual([archived.id]);
      expect(archivedPage.items.map((note) => note.id)).not.toContain(foreignArchived.id);
      expect(archivedPage.counts).toEqual(activePageZero.counts);
      expect(foreignPage.items.map((note) => note.id)).toEqual([foreign.id]);
      expect(foreignPage.counts).toEqual({ active: 1, archived: 1 });
      expect(foreignArchivedPage.items.map((note) => note.id)).toEqual([foreignArchived.id]);
      expect(foreignArchivedPage.counts).toEqual({ active: 1, archived: 1 });

      expect((await requireNote(api, firstActive.id)).title).toBe(firstActive.title);
      expect((await requireNote(otherApi, foreign.id)).title).toBe(foreignTitle);
    } finally {
      await otherContext.close();
    }
  }
);

test(
  'requires canonical idempotency keys, replays one Note, and rejects conflicting reuse',
  { tag: ['@AC-69.5'] },
  async ({ api }) => {
    const input = { title: uniqueTitle('Idempotent Note') };
    await expectValidationProblem(await api.createNoteRaw(input, null));
    await expectValidationProblem(await api.createNoteRaw(input, 'not-a-uuid'));
    await expectNoNotes(api);

    const key = randomUUID();
    const firstResponse = await api.createNoteRaw(input, key);
    const replayResponse = await api.createNoteRaw(input, key);

    // NoteController.create (server/src/main/java/com/krishnamurti/horizon/note/web/NoteController.java:47-57)
    // uses ResponseEntity.created for both new and replayed results.
    expect([firstResponse.status(), replayResponse.status()]).toEqual([201, 201]);
    const [first, replay] = await Promise.all([
      firstResponse.json() as Promise<NoteDetail>,
      replayResponse.json() as Promise<NoteDetail>,
    ]);
    expect(replay.id).toBe(first.id);
    expect(replay.title).toBe(first.title);
    const persisted = await api.listNotes({ size: 100 });
    expect(persisted.items.map((note) => note.id)).toEqual([first.id]);
    expect(persisted.counts).toEqual({ active: 1, archived: 0 });

    const conflictResponse = await api.createNoteRaw(
      { title: uniqueTitle('Conflicting idempotent Note') },
      key
    );
    await readProblemDetails(conflictResponse, 409);
    expect((await api.listNotes({ size: 100 })).items.map((note) => note.id)).toEqual([first.id]);
  }
);

test(
  'coalesces concurrent idempotent creates and lets a failed body reuse its key',
  { tag: ['@AC-69.5'] },
  async ({ api }) => {
    const failedKey = randomUUID();
    await expectValidationProblem(await api.createNoteRaw({}, failedKey));
    await expectNoNotes(api);

    const recoveredTitle = uniqueTitle('Recovered idempotent Note');
    const recoveredResponse = await api.createNoteRaw({ title: recoveredTitle }, failedKey);
    expect(recoveredResponse.status()).toBe(201);
    const recovered = (await recoveredResponse.json()) as NoteDetail;
    expect((await requireNote(api, recovered.id)).title).toBe(recoveredTitle);

    const concurrentKey = randomUUID();
    const concurrentTitle = uniqueTitle('Concurrent idempotent Note');
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => api.createNoteRaw({ title: concurrentTitle }, concurrentKey))
    );
    const statuses = responses.map((response) => response.status());
    // Concurrent replays pass through the same 201 response mapping as the original create.
    expect(statuses).toEqual(Array.from({ length: 8 }, () => 201));
    const results = await Promise.all(
      responses.map((response) => response.json() as Promise<NoteDetail>)
    );
    const createdId = results[0]?.id;
    if (createdId === undefined) throw new Error('Expected an idempotent Note result');
    expect(results.map((note) => note.id)).toEqual(Array.from({ length: 8 }, () => createdId));
    expect(results.every((note) => note.title === concurrentTitle)).toBe(true);

    const persisted = await api.listNotes({ size: 100 });
    expect(persisted.items).toHaveLength(2);
    expect(new Set(persisted.items.map((note) => note.id))).toEqual(
      new Set([recovered.id, createdId])
    );
  }
);

test(
  'requires expectedVersion, distinguishes null from missing, and preserves no-op timestamps',
  { tag: ['@AC-69.1', '@AC-69.6'] },
  async ({ api }) => {
    const content = textDocument('Content retained when title is cleared.');
    const created = await api.createNote({ title: uniqueTitle('Versioned Note'), content });
    const beforeInvalidPatch = await requireNote(api, created.id);

    const missingVersion = await api.updateNoteRaw(
      created.id,
      JSON.stringify({ title: uniqueTitle('Missing expected version') })
    );
    const missingVersionProblem = await readProblemDetails(missingVersion, 400);
    expect(Object.keys(missingVersionProblem.errors ?? {})).toContain('expectedVersion');
    expect(await requireNote(api, created.id)).toEqual(beforeInvalidPatch);

    const firstUpdate = await api.updateNoteRaw(created.id, {
      expectedVersion: beforeInvalidPatch.version,
      title: uniqueTitle('Updated versioned Note'),
    });
    expect(firstUpdate.status()).toBe(200);
    const updated = (await firstUpdate.json()) as NoteDetail;
    expect(updated.version).toBe(beforeInvalidPatch.version + 1);

    const staleUpdate = await api.updateNoteRaw(created.id, {
      expectedVersion: beforeInvalidPatch.version,
      title: uniqueTitle('Stale Note update'),
    });
    await readProblemDetails(staleUpdate, 409);
    expect(await requireNote(api, created.id)).toEqual(updated);

    const invalidPatchTitle = uniqueTitle('Title from rejected mixed patch');
    const invalidContentPatch = await api.updateNoteRaw(created.id, {
      expectedVersion: updated.version,
      title: invalidPatchTitle,
      content: { type: 'doc', content: [{ type: 'unsupportedNode' }] },
    });
    await expectValidationProblem(invalidContentPatch);
    const afterInvalidContentPatch = await requireNote(api, created.id);
    expect(afterInvalidContentPatch.title).toBe(updated.title);
    expect(afterInvalidContentPatch.content).toEqual(updated.content);
    expect(afterInvalidContentPatch.version).toBe(updated.version);

    const clearTitle = await api.updateNoteRaw(created.id, {
      expectedVersion: updated.version,
      title: null,
    });
    expect(clearTitle.status()).toBe(200);
    const cleared = (await clearTitle.json()) as NoteDetail;
    expect(cleared.title).toBeNull();
    expect(cleared.content).toEqual(content);
    expect(cleared.version).toBe(updated.version + 1);

    const titleToKeep = uniqueTitle('Title retained when content is cleared');
    const setTitle = await api.updateNoteRaw(created.id, {
      expectedVersion: cleared.version,
      title: titleToKeep,
    });
    expect(setTitle.status()).toBe(200);
    const titled = (await setTitle.json()) as NoteDetail;
    expect(titled.content).toEqual(content);

    const clearContent = await api.updateNoteRaw(created.id, {
      expectedVersion: titled.version,
      content: null,
    });
    expect(clearContent.status()).toBe(200);
    const contentCleared = (await clearContent.json()) as NoteDetail;
    expect(contentCleared.title).toBe(titleToKeep);
    expect(contentCleared.content).toBeNull();
    expect(contentCleared.version).toBe(titled.version + 1);

    const beforeNoOp = await requireNote(api, created.id);
    const noOpResponse = await api.updateNoteRaw(created.id, {
      expectedVersion: beforeNoOp.version,
    });
    expect(noOpResponse.status()).toBe(200);
    const noOpResult = (await noOpResponse.json()) as NoteDetail;
    expect(noOpResult.version).toBe(beforeNoOp.version);
    expect(noOpResult.updatedAt).toBe(beforeNoOp.updatedAt);
    const afterNoOp = await requireNote(api, created.id);
    expect(afterNoOp.version).toBe(beforeNoOp.version);
    expect(afterNoOp.updatedAt).toBe(beforeNoOp.updatedAt);
    expect(afterNoOp).toEqual(beforeNoOp);
  }
);

test(
  'allows only one concurrent Note patch at the same expectedVersion',
  { tag: ['@AC-69.6'] },
  async ({ api }) => {
    const created = await api.createNote({ title: uniqueTitle('Racing Note') });
    const candidates = [uniqueTitle('Race winner candidate'), uniqueTitle('Race winner candidate')];
    const responses = await Promise.all(
      candidates.map((title) =>
        api.updateNoteRaw(created.id, { expectedVersion: created.version, title })
      )
    );

    expect(
      responses.map((response) => response.status()).sort((left, right) => left - right)
    ).toEqual([200, 409]);
    const winnerIndex = responses.findIndex((response) => response.status() === 200);
    const conflictIndex = responses.findIndex((response) => response.status() === 409);
    if (winnerIndex < 0 || conflictIndex < 0)
      throw new Error('Expected one winner and one conflict');

    const winnerResponse = responses[winnerIndex];
    const conflictResponse = responses[conflictIndex];
    if (!winnerResponse || !conflictResponse) throw new Error('Expected both race responses');
    const winner = (await winnerResponse.json()) as NoteDetail;
    await readProblemDetails(conflictResponse, 409);
    expect(winner.title).toBe(candidates[winnerIndex]);
    expect(winner.version).toBe(created.version + 1);
    expect(await requireNote(api, created.id)).toEqual(winner);
  }
);

test(
  'sorts and paginates the owner’s Active Notes with validated parameters',
  { tag: ['@AC-69.7'] },
  async ({ api }) => {
    const titlePrefix = uniqueTitle('Sortable Note');
    const createdNotes: CreatedNote[] = [];
    for (let index = 0; index < 31; index += 1) {
      createdNotes.push(
        await api.createNote({
          title: `${titlePrefix} ${String(index).padStart(2, '0')}`,
        })
      );
    }
    const seededNotes = await Promise.all(createdNotes.map((note) => requireNote(api, note.id)));
    expect(seededNotes).toHaveLength(31);

    // NoteController.list defaults page/size to 0/30 and caps size at 100
    // (server/src/main/java/com/krishnamurti/horizon/note/web/NoteController.java:126-136).
    // NoteRequestMapper.parseSort defaults to updated_desc
    // (server/src/main/java/com/krishnamurti/horizon/note/web/NoteRequestMapper.java:175-181).
    // NoteCollectionRepository.findPage orders title_asc by LOWER(title) ASC with nulls last,
    // updated_desc by updated_at DESC then id DESC, and updated_asc by updated_at ASC then id ASC
    // (server/src/main/java/com/krishnamurti/horizon/note/infrastructure/NoteCollectionRepository.java:31-35).
    const expectedUpdatedDesc = sortByUpdatedAt(seededNotes, 'desc');
    const defaultPage = await api.listNotes();
    expect(defaultPage.page).toBe(0);
    expect(defaultPage.size).toBe(30);
    expect(defaultPage.hasNext).toBe(true);
    expect(defaultPage.counts).toEqual({ active: 31, archived: 0 });
    expect(defaultPage.items.map((note) => note.id)).toEqual(
      expectedUpdatedDesc.slice(0, 30).map((note) => note.id)
    );

    const secondPage = await api.listNotes({ page: 1 });
    expect(secondPage.page).toBe(1);
    expect(secondPage.size).toBe(30);
    expect(secondPage.hasNext).toBe(false);
    expect(secondPage.items.map((note) => note.id)).toEqual(
      expectedUpdatedDesc.slice(30).map((note) => note.id)
    );

    const maximumPage = await api.listNotes({ size: 100 });
    expect(maximumPage.page).toBe(0);
    expect(maximumPage.size).toBe(100);
    expect(maximumPage.hasNext).toBe(false);
    expect(maximumPage.items.map((note) => note.id)).toEqual(
      expectedUpdatedDesc.map((note) => note.id)
    );

    const updatedAscending = await api.listNotes({ sort: 'updated_asc', size: 100 });
    expect(updatedAscending.items.map((note) => note.id)).toEqual(
      sortByUpdatedAt(seededNotes, 'asc').map((note) => note.id)
    );
    const expectedTitleAscending = [...seededNotes].sort((left, right) => {
      const leftTitle = left.title?.toLowerCase() ?? null;
      const rightTitle = right.title?.toLowerCase() ?? null;
      if (leftTitle === null && rightTitle !== null) return 1;
      if (leftTitle !== null && rightTitle === null) return -1;
      if (leftTitle !== rightTitle) return (leftTitle ?? '') < (rightTitle ?? '') ? -1 : 1;
      return left.id - right.id;
    });
    const titleAscending = await api.listNotes({ sort: 'title_asc', size: 100 });
    expect(titleAscending.items.map((note) => note.id)).toEqual(
      expectedTitleAscending.map((note) => note.id)
    );

    const invalidQueries: NoteListRawParams[] = [
      { size: 101 },
      { size: 0 },
      { page: -1 },
      { collection: 'bogus' },
      { sort: 'bogus' },
    ];
    for (const params of invalidQueries) {
      await expectValidationProblem(await api.listNotesRaw(params));
    }
  }
);

test(
  'creates title-only, text-only, table-only, and horizontal-rule-only Notes',
  { tag: ['@AC-69.2'] },
  async ({ api }) => {
    const bodyContent = textDocument('Body-only Note content.');
    const titleOnly = uniqueTitle('Title-only Note');
    // NoteContentPolicy considers tables and horizontalRule nodes meaningful without text.
    const tableContent = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }],
            },
          ],
        },
      ],
    };
    const ruleContent = { type: 'doc', content: [{ type: 'horizontalRule' }] };
    const cases: { input: CreateNoteInput; title: string | null; content: unknown }[] = [
      { input: { title: titleOnly }, title: titleOnly, content: null },
      { input: { content: bodyContent }, title: null, content: bodyContent },
      { input: { content: tableContent }, title: null, content: tableContent },
      { input: { content: ruleContent }, title: null, content: ruleContent },
    ];

    const ids: number[] = [];
    for (const candidate of cases) {
      const response = await api.createNoteRaw(candidate.input);
      expect(response.status()).toBe(201);
      const created = (await response.json()) as CreatedNote;
      ids.push(created.id);
      const detail = await requireNote(api, created.id);
      expect(detail.title).toBe(candidate.title);
      expect(detail.content).toEqual(candidate.content);
    }

    const list = await api.listNotes();
    expect(list.items.map((note) => note.id)).toEqual(expect.arrayContaining(ids));
  }
);

test(
  'rejects contentless and tag-only Notes without persisting a Note or Tag',
  { tag: ['@AC-69.2'] },
  async ({ api }) => {
    const tagName = uniqueTagName();
    // NoteRequestMapper accepts each Tag reference as exactly { id } or { name }.
    const rejectedBodies: CreateNoteInput[] = [
      {},
      { title: '   ' },
      { content: { type: 'doc', content: [] } },
      { tags: [{ name: tagName }] },
    ];

    for (const body of rejectedBodies) {
      await expectValidationProblem(await api.createNoteRaw(body));
      await expectNoNotes(api);
    }
    expect(await api.suggestTags(tagName)).toEqual([]);
  }
);

test(
  'normalizes nullable Note fields and keeps an emptied Note active',
  { tag: ['@AC-69.3'] },
  async ({ api }) => {
    const content = textDocument('Note body without a title.');
    const bodyOnly = await api.createNote({ content });
    const bodyOnlyDetail = await requireNote(api, bodyOnly.id);
    expect(bodyOnlyDetail.title).toBeNull();
    expect(bodyOnlyDetail.content).toEqual(content);

    const beforePatchList = await api.listNotes();
    const bodyOnlySummary = beforePatchList.items.find((note) => note.id === bodyOnly.id);
    expect(bodyOnlySummary).toBeDefined();
    expect(bodyOnlySummary?.title).toBeNull();

    const blankTitle = await api.createNote({ title: '   ', content });
    expect((await requireNote(api, blankTitle.id)).title).toBeNull();
    const paddedTitle = uniqueTitle('Trimmed Note title');
    const paddedTitleNote = await api.createNote({ title: `  ${paddedTitle}  `, content });
    expect((await requireNote(api, paddedTitleNote.id)).title).toBe(paddedTitle);

    // Note.normalizeTitle trims whitespace and NoteContentPolicy normalizes an empty document to null.
    const emptyDocument = { type: 'doc', content: [] };
    const updateResponse = await api.updateNoteRaw(bodyOnly.id, {
      expectedVersion: bodyOnlyDetail.version,
      title: '   ',
      content: emptyDocument,
    });
    expect(updateResponse.status()).toBe(200);

    const emptied = await requireNote(api, bodyOnly.id);
    expect(emptied.title).toBeNull();
    expect(emptied.content).toBeNull();
    expect(emptied.version).toBe(bodyOnlyDetail.version + 1);
    expect(emptied.archivedAt).toBeNull();

    const activeList = await api.listNotes({ collection: 'active' });
    const emptiedSummary = activeList.items.find((note) => note.id === bodyOnly.id);
    expect(emptiedSummary).toBeDefined();
    expect(emptiedSummary?.title).toBeNull();
    expect(emptiedSummary?.preview).toBeNull();
    expect(emptiedSummary?.archivedAt).toBeNull();
    expect(
      (await api.listNotes({ collection: 'archived' })).items.map((note) => note.id)
    ).not.toContain(bodyOnly.id);
  }
);

test(
  'rejects inline binaries, unsafe documents, malformed JSON, and oversized Note content safely',
  { tag: ['@AC-69.4'] },
  async ({ api }) => {
    // NoteContentPolicy caps serialized content at 1,048,576 bytes.
    // NoteRequestBodyLimitAdvice separately caps raw JSON bodies at 2,097,152 bytes.
    const oversizedDocument = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'x'.repeat(1_048_577) }],
        },
      ],
    };
    expect(JSON.stringify(oversizedDocument).length).toBeGreaterThan(1_048_576);
    expect(JSON.stringify({ content: oversizedDocument }).length).toBeLessThan(2_097_152);

    const invalidDocuments = [
      // NoteContentPolicy allows only fileId/alt image attrs; inline data in src is unsupported.
      {
        type: 'doc',
        content: [
          {
            type: 'image',
            attrs: { src: 'data:image/png;base64,iVBORw0KGgo=' },
          },
        ],
      },
      { type: 'doc', content: [{ type: 'unsupportedNode' }] },
      {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'unsafe link',
                marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
              },
            ],
          },
        ],
      },
      oversizedDocument,
    ];

    await expectValidationProblem(await api.createNoteRaw('{"title":'));
    await expectNoNotes(api);
    for (const content of invalidDocuments) {
      await expectValidationProblem(await api.createNoteRaw({ content }));
      await expectNoNotes(api);
    }

    const saved = await api.createNote({
      title: uniqueTitle('Safe Note before rejected patch'),
      content: textDocument('Stored content remains unchanged.'),
    });
    const beforePatch = await requireNote(api, saved.id);
    const patchResponse = await api.updateNoteRaw(saved.id, {
      expectedVersion: beforePatch.version,
      content: oversizedDocument,
    });
    await expectValidationProblem(patchResponse);
    const afterPatch = await requireNote(api, saved.id);
    expect(afterPatch.version).toBe(beforePatch.version);
    expect(afterPatch.content).toEqual(beforePatch.content);
    const persistedList = await api.listNotes();
    expect(persistedList.items.map((note) => note.id)).toEqual([saved.id]);
  }
);
