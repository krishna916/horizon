import { randomUUID } from 'node:crypto';
import type { APIResponse } from '@playwright/test';
import { createApi, type NoteDetail } from '../support/api';
import { expect, test } from '../support/fixtures';
import { createOtherOwnerContext, onlyTag, uniqueTagName } from '../support/tag-test-helpers';
import { requireTask, uniqueTitle } from '../support/task-visibility';

type NotesApi = ReturnType<typeof createApi>;

interface NoteProblemDetails {
  title?: string;
  status: number;
  detail?: string;
  instance?: string;
  errors?: Record<string, unknown>;
}

async function readProblemDetails(
  response: APIResponse,
  expectedStatus: number
): Promise<NoteProblemDetails> {
  expect(response.status()).toBe(expectedStatus);
  expect(response.headers()['content-type']).toContain('application/problem+json');
  const problem = (await response.json()) as NoteProblemDetails;
  expect(problem.status).toBe(expectedStatus);
  return problem;
}

async function requireNote(api: NotesApi, id: number): Promise<NoteDetail> {
  const result = await api.getNote(id);
  expect(result.status).toBe(200);
  if (!result.note) throw new Error(`Note ${id} was not returned`);
  return result.note;
}

test(
  'replays one tagged Note and rejects conflicting tag reuse',
  { tag: ['@AC-72.3'] },
  async ({ api }) => {
    const firstTagName = uniqueTagName();
    const secondTagName = uniqueTagName();
    const conflictingTagName = uniqueTagName();
    const input = {
      title: uniqueTitle('Idempotent tagged Note'),
      tags: [{ name: firstTagName }, { name: secondTagName }],
    };
    const key = randomUUID();

    const firstResponse = await api.createNoteRaw(input, key);
    const replayResponse = await api.createNoteRaw(input, key);
    expect([firstResponse.status(), replayResponse.status()]).toEqual([201, 201]);
    const [first, replay] = await Promise.all([
      firstResponse.json() as Promise<NoteDetail>,
      replayResponse.json() as Promise<NoteDetail>,
    ]);
    expect(replay.id).toBe(first.id);

    const persisted = await api.listNotes({ size: 100 });
    expect(persisted.items.map((note) => note.id)).toEqual([first.id]);
    const persistedNote = await requireNote(api, first.id);
    expect(persistedNote.tags.map((tag) => tag.name).sort()).toEqual(
      [firstTagName, secondTagName].sort()
    );
    for (const tagName of [firstTagName, secondTagName]) {
      const suggestions = await api.suggestTags(tagName);
      expect(suggestions).toHaveLength(1);
      expect(suggestions[0]?.name).toBe(tagName);
    }

    const conflictResponse = await api.createNoteRaw(
      { ...input, tags: [{ name: conflictingTagName }] },
      key
    );
    await readProblemDetails(conflictResponse, 409);
    expect((await api.listNotes({ size: 100 })).items.map((note) => note.id)).toEqual([first.id]);
    expect(await requireNote(api, first.id)).toEqual(persistedNote);
    expect(await api.suggestTags(conflictingTagName)).toEqual([]);
  }
);

test(
  'rejects an invalid tagged Note atomically and accepts a corrected retry',
  { tag: ['@AC-72.3'] },
  async ({ api, browser, baseURL }) => {
    const otherContext = await createOtherOwnerContext(browser, baseURL);
    try {
      const otherApi = createApi(otherContext.request);
      const foreignTask = await otherApi.createTask({
        title: uniqueTitle('Foreign Note tag source'),
        tags: [{ name: uniqueTagName() }],
      });
      const foreignTag = onlyTag(await requireTask(otherApi, foreignTask.id));
      const title = uniqueTitle('Atomic tagged Note');
      const candidateTagName = uniqueTagName();
      const failedKey = randomUUID();

      const invalidResponse = await api.createNoteRaw(
        { title, tags: [{ name: candidateTagName }, { id: foreignTag.id }] },
        failedKey
      );
      const problem = await readProblemDetails(invalidResponse, 400);
      expect(problem.errors?.tags).toBeDefined();
      const afterRejectedCreate = await api.listNotes();
      expect(afterRejectedCreate.items).toEqual([]);
      expect(afterRejectedCreate.counts).toEqual({ active: 0, archived: 0 });
      expect(await api.suggestTags(candidateTagName)).toEqual([]);

      const corrected = await api.createNote(
        { title, tags: [{ name: candidateTagName }] },
        randomUUID()
      );
      const persisted = await requireNote(api, corrected.id);
      expect(persisted.tags.map((tag) => tag.name)).toEqual([candidateTagName]);
      expect((await api.listNotes()).items.map((note) => note.id)).toEqual([corrected.id]);
    } finally {
      await otherContext.close();
    }
  }
);

test(
  'keeps Note tag patches owner-scoped and atomic at invalid or stale versions',
  { tag: ['@AC-72.5'] },
  async ({ api, browser, baseURL }) => {
    const ownerTagName = uniqueTagName();
    const created = await api.createNote({
      title: uniqueTitle('Owner scoped Note tags'),
      tags: [{ name: ownerTagName }],
    });
    const ownerNote = await requireNote(api, created.id);
    const ownerTag = ownerNote.tags[0];
    if (!ownerTag) throw new Error('Expected the owner Note tag');

    const otherContext = await createOtherOwnerContext(browser, baseURL);
    try {
      const otherApi = createApi(otherContext.request);
      const otherCreated = await otherApi.createNote({ title: uniqueTitle('Other owner Note') });
      const otherBefore = await requireNote(otherApi, otherCreated.id);
      expect(await otherApi.suggestTags(ownerTagName)).toEqual([]);

      const foreignTagPatch = await otherApi.updateNoteRaw(otherCreated.id, {
        expectedVersion: otherBefore.version,
        tags: [{ id: ownerTag.id }],
      });
      const foreignTagProblem = await readProblemDetails(foreignTagPatch, 400);
      expect(foreignTagProblem.errors?.tags).toBeDefined();
      expect(await requireNote(otherApi, otherCreated.id)).toEqual(otherBefore);

      const unpersistedTagName = uniqueTagName();
      const missingTagPatch = await api.updateNoteRaw(created.id, {
        expectedVersion: ownerNote.version,
        tags: [{ name: unpersistedTagName }, { id: Number.MAX_SAFE_INTEGER }],
      });
      const missingTagProblem = await readProblemDetails(missingTagPatch, 400);
      expect(missingTagProblem.errors?.tags).toBeDefined();
      expect(await requireNote(api, created.id)).toEqual(ownerNote);
      expect(await api.suggestTags(unpersistedTagName)).toEqual([]);

      const committedTagName = uniqueTagName();
      const committedResponse = await api.updateNoteRaw(created.id, {
        expectedVersion: ownerNote.version,
        tags: [{ name: committedTagName }],
      });
      expect(committedResponse.status()).toBe(200);
      const committedNote = (await committedResponse.json()) as NoteDetail;
      expect(committedNote.version).toBe(ownerNote.version + 1);
      expect(committedNote.tags.map((tag) => tag.name)).toEqual([committedTagName]);

      const staleTagName = uniqueTagName();
      const stalePatch = await api.updateNoteRaw(created.id, {
        expectedVersion: ownerNote.version,
        tags: [{ name: staleTagName }],
      });
      await readProblemDetails(stalePatch, 409);
      expect(await requireNote(api, created.id)).toEqual(committedNote);
      expect(await api.suggestTags(staleTagName)).toEqual([]);
    } finally {
      await otherContext.close();
    }
  }
);

test(
  'reuses one case-insensitive tag identity across Notes and Tasks after associations are removed',
  { tag: ['@AC-72.6', '@AC-72.8'] },
  async ({ api }) => {
    const firstSpelling = uniqueTagName();
    const firstNoteCreated = await api.createNote({
      title: uniqueTitle('First case variant Note'),
      tags: [{ name: firstSpelling }],
    });
    const firstNote = await requireNote(api, firstNoteCreated.id);
    const firstTag = firstNote.tags[0];
    if (!firstTag) throw new Error('Expected the first Note tag');

    const secondNoteCreated = await api.createNote({
      title: uniqueTitle('Second case variant Note'),
    });
    const secondNoteBefore = await requireNote(api, secondNoteCreated.id);
    const secondNoteResponse = await api.updateNoteRaw(secondNoteCreated.id, {
      expectedVersion: secondNoteBefore.version,
      tags: [{ name: firstSpelling.toLowerCase() }],
    });
    expect(secondNoteResponse.status()).toBe(200);
    const secondNote = (await secondNoteResponse.json()) as NoteDetail;

    const taskCreated = await api.createTask({
      title: uniqueTitle('Task case variant'),
      tags: [{ name: firstSpelling.toUpperCase() }],
    });
    const task = await requireTask(api, taskCreated.id);
    const secondTag = secondNote.tags[0];
    const taskTag = onlyTag(task);
    if (!secondTag) throw new Error('Expected the second Note tag');

    expect(new Set([firstTag.id, secondTag.id, taskTag.id]).size).toBe(1);
    expect(firstTag.name).toBe(firstSpelling);
    expect(secondTag.name).toBe(firstSpelling);
    expect(taskTag.name).toBe(firstSpelling);
    expect(await api.suggestTags(firstSpelling)).toEqual([firstTag]);

    const [removeFirst, removeSecond, removeTask] = await Promise.all([
      api.updateNoteRaw(firstNote.id, { expectedVersion: firstNote.version, tags: [] }),
      api.updateNoteRaw(secondNote.id, { expectedVersion: secondNote.version, tags: [] }),
      api.updateTask(task.id, { tags: [] }),
    ]);
    expect(removeFirst.status()).toBe(200);
    expect(removeSecond.status()).toBe(200);
    expect(removeTask.tags).toEqual([]);
    expect((await requireNote(api, firstNote.id)).tags).toEqual([]);
    expect((await requireNote(api, secondNote.id)).tags).toEqual([]);
    expect((await requireTask(api, task.id)).tags).toEqual([]);

    const remainingSuggestion = await api.suggestTags(firstSpelling);
    expect(remainingSuggestion).toEqual([firstTag]);
    expect(remainingSuggestion[0]?.id).toBe(firstTag.id);
  }
);
