import { randomUUID } from 'node:crypto';
import type { APIResponse } from '@playwright/test';
import { createApi, type CreateNoteInput, type CreatedNote, type NoteDetail } from '../support/api';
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
  { tag: ['@AC-69.1', '@AC-69.8'] },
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

      const [activePageZero, activePageOne, archivedPage, foreignPage] = await Promise.all([
        api.listNotes({ collection: 'active', page: 0 }),
        api.listNotes({ collection: 'active', page: 1, size: 1 }),
        api.listNotes({ collection: 'archived', page: 0 }),
        otherApi.listNotes({ collection: 'active', page: 0 }),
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
      expect(archivedPage.counts).toEqual(activePageZero.counts);
      expect(foreignPage.items.map((note) => note.id)).toEqual([foreign.id]);
      expect(foreignPage.counts).toEqual({ active: 1, archived: 0 });

      expect((await requireNote(api, firstActive.id)).title).toBe(firstActive.title);
      expect((await requireNote(otherApi, foreign.id)).title).toBe(foreignTitle);
    } finally {
      await otherContext.close();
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
