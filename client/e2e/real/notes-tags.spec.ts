import type { Page } from '@playwright/test';
import { createApi, type NoteDetail } from '../support/api';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { onlyTag, uniqueTagName } from '../support/tag-test-helpers';
import { requireTask, taskRow, uniqueTitle } from '../support/task-visibility';
import { expectUiInvariants } from '../support/ui-invariants';

type NotesApi = ReturnType<typeof createApi>;

interface RecordedApiRequest {
  method: string;
  pathname: string;
  body?: unknown;
}

function recordApiRequests(page: Page): RecordedApiRequest[] {
  const requests: RecordedApiRequest[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith('/api/v1/')) return;
    const record: RecordedApiRequest = { method: request.method(), pathname };
    if (record.method === 'POST' && pathname === '/api/v1/notes') {
      record.body = request.postDataJSON();
    }
    requests.push(record);
  });
  return requests;
}

async function requireNote(api: NotesApi, id: number): Promise<NoteDetail> {
  const result = await api.getNote(id);
  expect(result.status).toBe(200);
  if (!result.note) throw new Error(`Note ${id} was not returned`);
  return result.note;
}

function sortedTagNames(note: NoteDetail): string[] {
  return note.tags.map((tag) => tag.name).sort();
}

/**
 * Runs an editor tag action and waits for the autosave PATCH that persists exactly
 * `expectedNames`, so a "Saved" label left over from an earlier save cannot satisfy it.
 */
async function saveNoteTags(
  page: Page,
  api: NotesApi,
  noteId: number,
  expectedNames: string[],
  action: () => Promise<void>
): Promise<NoteDetail> {
  const expected = [...expectedNames].sort();
  const saved = page.waitForResponse(async (response) => {
    if (response.request().method() !== 'PATCH') return false;
    if (new URL(response.url()).pathname !== `/api/v1/notes/${noteId}`) return false;
    if (response.status() !== 200) return false;
    const body = (await response.json()) as NoteDetail;
    return JSON.stringify(sortedTagNames(body)) === JSON.stringify(expected);
  });
  await action();
  const savedNote = (await (await saved).json()) as NoteDetail;
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expectUiInvariants(page, { step: 'after saving Note tag changes' });
  const persisted = await requireNote(api, noteId);
  expect(sortedTagNames(persisted)).toEqual(expected);
  expect(persisted.version).toBe(savedNote.version);
  return persisted;
}

async function removeNoteTag(page: Page, name: string, step: string): Promise<void> {
  const input = page.getByRole('combobox', { name: 'Add tags' });
  const remove = page.getByRole('button', { name: `Remove tag ${name}`, exact: true });
  await remove.focus();
  await pressAndExpectFocus(page, 'Enter', input, { target: remove, step });
  await expectUiInvariants(page, { step });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Matches the visible chip texts in order, whatever elements or spacing render them. */
function orderedChipText(parts: string[]): RegExp {
  return new RegExp(`^\\s*${parts.map(escapeRegExp).join('\\s*')}\\s*$`);
}

async function addNewNoteTag(page: Page, name: string): Promise<void> {
  const input = page.getByRole('combobox', { name: 'Add tags' });
  await input.fill(name);
  const createOption = page.getByRole('option', { name: `Add tag “${name}”`, exact: true });
  await expect(createOption).toBeVisible();
  await expectUiInvariants(page, { step: 'after showing new Note tag option' });
  await createOption.click();
  await expectUiInvariants(page, { step: 'after staging new Note tag' });
}

async function addSuggestedNoteTag(page: Page, prefix: string, name: string): Promise<void> {
  const input = page.getByRole('combobox', { name: 'Add tags' });
  await input.fill(prefix);
  const suggestion = page.getByRole('option', { name, exact: true });
  await expect(suggestion).toBeVisible();
  await expectUiInvariants(page, { step: 'after showing suggested Note tag' });
  await suggestion.click();
  await expectUiInvariants(page, { step: 'after staging suggested Note tag' });
}

test(
  'creates one Note with a Task tag suggestion and a new staged tag',
  { tag: ['@AC-72.1', '@AC-72.3', '@AC-72.8'] },
  async ({ api, page }) => {
    const taskCreated = await api.createTask({
      title: uniqueTitle('Task tag suggested in Notes'),
      tags: [{ name: uniqueTagName() }],
    });
    const taskTag = onlyTag(await requireTask(api, taskCreated.id));
    const newTagName = uniqueTagName();
    const noteTitle = uniqueTitle('Note with staged shared tags');
    const requests = recordApiRequests(page);

    await page.goto('/notes/new');
    await addSuggestedNoteTag(page, taskTag.name, taskTag.name);
    await addNewNoteTag(page, newTagName);

    const createResponsePromise = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === '/api/v1/notes' &&
        response.request().method() === 'POST'
      );
    });
    await page.getByRole('textbox', { name: 'Note title' }).fill(noteTitle);
    const createResponse = await createResponsePromise;
    expect(createResponse.status()).toBe(201);
    await expect(page).toHaveURL(/\/notes\/\d+$/);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expectUiInvariants(page, { step: 'after creating tagged Note' });

    const createRequests = requests.filter(
      (request) => request.method === 'POST' && request.pathname === '/api/v1/notes'
    );
    expect(createRequests).toHaveLength(1);
    expect(createRequests[0]?.body).toMatchObject({
      title: noteTitle,
      tags: expect.arrayContaining([{ id: taskTag.id }, { name: newTagName }]),
    });

    const noteId = Number(new URL(page.url()).pathname.split('/').at(-1));
    expect(noteId).toBeGreaterThan(0);
    await page.reload();
    const persisted = await requireNote(api, noteId);
    expect(persisted.tags.map((tag) => tag.name).sort()).toEqual([taskTag.name, newTagName].sort());
    const createdTag = persisted.tags.find((tag) => tag.name === newTagName);
    if (!createdTag) throw new Error('Expected the Note to retain its newly staged Tag');
    expect(persisted.tags.map((tag) => tag.id).sort((left, right) => left - right)).toEqual(
      [taskTag.id, createdTag.id].sort((left, right) => left - right)
    );
    expect(persisted.tags.find((tag) => tag.id === taskTag.id)).toEqual(taskTag);
    await expect(page.getByRole('button', { name: `Remove tag ${taskTag.name}` })).toBeVisible();
    await expect(page.getByRole('button', { name: `Remove tag ${newTagName}` })).toBeVisible();
    await expectUiInvariants(page, { step: 'after reloading tagged Note', allowBodyFocus: true });

    const notes = await api.listNotes({ size: 100 });
    expect(notes.items.map((note) => note.id)).toEqual([noteId]);
    expect(notes.counts).toEqual({ active: 1, archived: 0 });
    expect(await api.suggestTags(taskTag.name)).toEqual([taskTag]);
    expect(await api.suggestTags(newTagName)).toEqual([createdTag]);
  }
);

test(
  'suggests a Note-created tag in the Task detail editor and reuses its identity',
  { tag: ['@AC-72.1', '@AC-72.8'] },
  async ({ api, page }) => {
    const noteTagName = uniqueTagName();
    const noteTitle = uniqueTitle('Note tag suggested in Tasks');

    await page.goto('/notes/new');
    await addNewNoteTag(page, noteTagName);
    const createResponsePromise = page.waitForResponse((response) => {
      return (
        new URL(response.url()).pathname === '/api/v1/notes' &&
        response.request().method() === 'POST'
      );
    });
    await page.getByRole('textbox', { name: 'Note title' }).fill(noteTitle);
    expect((await createResponsePromise).status()).toBe(201);
    await expect(page).toHaveURL(/\/notes\/\d+$/);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expectUiInvariants(page, { step: 'after creating Note with reusable Tag' });
    const noteId = Number(new URL(page.url()).pathname.split('/').at(-1));
    const noteTag = (await requireNote(api, noteId)).tags[0];
    if (!noteTag) throw new Error('Expected the Note editor to save its Tag');
    expect(noteTag.name).toBe(noteTagName);

    await page.reload();
    await expect(page.getByRole('button', { name: `Remove tag ${noteTagName}` })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading Note with reusable Tag',
      allowBodyFocus: true,
    });

    const taskCreated = await api.createTask({ title: uniqueTitle('Task reusing Note tag') });
    await page.goto('/tasks');
    const taskOpener = taskRow(page, 'Active', taskCreated);
    await expect(taskOpener).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening Task list for shared Tag',
      allowBodyFocus: true,
    });
    await taskOpener.click();
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${taskCreated.id}$`));
    // known defect #144: the Task opener unmounts after route change.
    await expectUiInvariants(page, {
      step: 'after opening Task detail for shared Tag',
      allowBodyFocus: true,
    });
    const detail = page.getByTestId('task-detail-pane');
    const editTags = detail.getByRole('button', { name: 'Edit tags', exact: true });
    const taskTagInput = detail.getByRole('combobox', { name: 'Add tags' });
    await pressAndExpectFocus(page, 'Enter', taskTagInput, {
      target: editTags,
      step: 'after opening shared Tag in Task editor',
    });
    await taskTagInput.fill(noteTagName);
    const suggestion = detail.getByRole('option', { name: noteTagName, exact: true });
    await expect(suggestion).toBeVisible();
    await expectUiInvariants(page, { step: 'after finding shared Tag in Task editor' });
    await suggestion.click();
    const saveTags = detail.getByRole('button', { name: 'Save tags', exact: true });
    await pressAndExpectFocus(page, 'Tab', saveTags, {
      target: taskTagInput,
      step: 'after tabbing to Save shared Task Tag',
    });
    await pressAndExpectFocus(page, 'Enter', editTags, {
      target: saveTags,
      step: 'after saving shared Tag in Task editor',
    });
    await expect(editTags).toBeVisible();
    await expectUiInvariants(page, { step: 'after saving shared Tag in Task editor' });

    await expect
      .poll(async () => (await requireTask(api, taskCreated.id)).tags.map((tag) => tag.id))
      .toEqual([noteTag.id]);
    expect((await requireTask(api, taskCreated.id)).tags).toEqual([noteTag]);
    await page.reload();
    await expect(detail.getByText(noteTagName, { exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading Task with shared Tag',
      allowBodyFocus: true,
    });
    expect((await requireTask(api, taskCreated.id)).tags).toEqual([noteTag]);
  }
);

test(
  'keeps tag-only drafts local, preserves them on Stay, and discards them on leave',
  { tag: ['@AC-72.2'] },
  async ({ api, page }) => {
    const sourceTask = await api.createTask({
      title: uniqueTitle('Existing tag for a Note draft'),
      tags: [{ name: uniqueTagName() }],
    });
    const sourceTag = onlyTag(await requireTask(api, sourceTask.id));
    const stagedTagName = uniqueTagName();
    const requests = recordApiRequests(page);

    await page.goto('/notes/new');
    await expect(page.getByRole('combobox', { name: 'Add tags' })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening new Note tag draft',
      allowBodyFocus: true,
    });
    const tagInteractionStart = requests.length;
    await addSuggestedNoteTag(page, sourceTag.name, sourceTag.name);
    await addNewNoteTag(page, stagedTagName);
    await removeNoteTag(page, sourceTag.name, 'after removing suggested Tag from draft');

    const tagRequests = requests.slice(tagInteractionStart);
    expect(tagRequests.length).toBeGreaterThan(0);
    expect(
      tagRequests.every(
        (request) => request.method === 'GET' && request.pathname === '/api/v1/tags/suggestions'
      )
    ).toBe(true);

    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('Tags');
    await expectUiInvariants(page, { step: 'after opening unsaved Tag navigation guard' });
    const beforeStay = requests.length;
    await page.getByRole('button', { name: 'Stay', exact: true }).click();
    await expect(page.getByRole('button', { name: `Remove tag ${stagedTagName}` })).toBeVisible();
    await expect(page.getByRole('button', { name: `Remove tag ${sourceTag.name}` })).toHaveCount(0);
    expect(requests).toHaveLength(beforeStay);
    await expectUiInvariants(page, { step: 'after staying in tagged Note draft' });

    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('Leave without adding these Tags?');
    await page.getByRole('button', { name: 'Discard Tags and Leave', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    // known defect #144: leaving after an unmounted action can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after discarding staged Note Tags',
      allowBodyFocus: true,
    });
    expect(
      requests.filter((request) => ['POST', 'PATCH', 'DELETE'].includes(request.method))
    ).toEqual([]);

    const notes = await api.listNotes();
    expect(notes.items).toEqual([]);
    expect(notes.counts).toEqual({ active: 0, archived: 0 });
    expect(await api.suggestTags(stagedTagName)).toEqual([]);
  }
);

test(
  'adds and removes persisted Note tags through the editor and reuses the unassigned Tag',
  { tag: ['@AC-72.4'] },
  async ({ api, page }) => {
    const tagName = uniqueTagName();
    const firstCreated = await api.createNote({ title: uniqueTitle('Note for tag editing') });
    const firstBefore = await requireNote(api, firstCreated.id);
    await page.goto(`/notes/${firstCreated.id}`);

    const afterAdd = await saveNoteTags(page, api, firstCreated.id, [tagName], () =>
      addNewNoteTag(page, tagName)
    );
    expect(afterAdd.version).toBe(firstBefore.version + 1);
    const originalTag = afterAdd.tags[0];
    if (!originalTag) throw new Error('Expected the editor to persist the new Tag');

    await page.reload();
    await expect(page.getByRole('button', { name: `Remove tag ${tagName}` })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading Note with persisted Tag',
      allowBodyFocus: true,
    });
    const afterAddReload = await requireNote(api, firstCreated.id);
    expect(afterAddReload.tags).toEqual([originalTag]);
    expect(afterAddReload.version).toBe(afterAdd.version);

    const afterRemove = await saveNoteTags(page, api, firstCreated.id, [], () =>
      removeNoteTag(page, tagName, 'after removing the persisted Note tag')
    );
    expect(afterRemove.version).toBe(afterAdd.version + 1);
    await page.reload();
    await expect(page.getByRole('button', { name: `Remove tag ${tagName}` })).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after reloading Note without removed Tag',
      allowBodyFocus: true,
    });
    expect((await requireNote(api, firstCreated.id)).tags).toEqual([]);
    expect(await api.suggestTags(tagName)).toEqual([originalTag]);

    const secondCreated = await api.createNote({ title: uniqueTitle('Note reusing removed Tag') });
    const secondBefore = await requireNote(api, secondCreated.id);
    await page.goto(`/notes/${secondCreated.id}`);
    const reused = await saveNoteTags(page, api, secondCreated.id, [tagName], () =>
      addSuggestedNoteTag(page, tagName, tagName)
    );
    expect(reused.version).toBe(secondBefore.version + 1);
    expect(reused.tags).toEqual([originalTag]);
    await page.reload();
    expect((await requireNote(api, secondCreated.id)).tags).toEqual([originalTag]);
    await expect(page.getByRole('button', { name: `Remove tag ${tagName}` })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading second Note with reused Tag',
      allowBodyFocus: true,
    });
  }
);

test(
  'shows the sorted Note tag set in the editor, Card, and List after replacing one tag',
  { tag: ['@AC-72.5'] },
  async ({ api, page }) => {
    const stem = uniqueTagName();
    const alpha = `${stem}-alpha`;
    const bravo = `${stem}-bravo`;
    const charlie = `${stem}-charlie`;
    const delta = `${stem}-delta`;
    const title = uniqueTitle('Note with multiple Tags');
    const created = await api.createNote({ title });
    let note = await requireNote(api, created.id);
    await page.goto(`/notes/${created.id}`);

    for (const name of [alpha, bravo, charlie]) {
      const previousVersion = note.version;
      note = await saveNoteTags(
        page,
        api,
        created.id,
        [...note.tags.map((tag) => tag.name), name],
        () => addNewNoteTag(page, name)
      );
      expect(note.version).toBe(previousVersion + 1);
    }

    note = await saveNoteTags(page, api, created.id, [alpha, charlie], () =>
      removeNoteTag(page, bravo, 'after removing a middle Note tag')
    );
    expect(note.version).toBe(created.version + 4);
    note = await saveNoteTags(page, api, created.id, [alpha, charlie, delta], () =>
      addNewNoteTag(page, delta)
    );
    expect(note.version).toBe(created.version + 5);

    await page.reload();
    const expectedNames = [alpha, charlie, delta].sort();
    expect((await requireNote(api, created.id)).tags.map((tag) => tag.name)).toEqual(expectedNames);
    for (const name of expectedNames) {
      await expect(
        page.getByRole('button', { name: `Remove tag ${name}`, exact: true })
      ).toBeVisible();
    }
    await expectUiInvariants(page, {
      step: 'after reloading sorted Note Tags',
      allowBodyFocus: true,
    });

    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page.getByRole('list', { name: 'Notes cards' })).toBeVisible();
    // known defect #144: Back to Notes can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after returning to Note Cards from tag editor',
      allowBodyFocus: true,
    });
    const card = page.locator('article[data-note-row]').filter({ hasText: title });
    const cardTagGroup = card.locator('[aria-label="Note Tags"]');
    await expect(cardTagGroup).toHaveText(orderedChipText([...expectedNames.slice(0, 2), '+1']));

    await page.getByRole('button', { name: 'List', exact: true }).click();
    const notesList = page.getByRole('list', { name: 'Notes list' });
    await expect(notesList).toBeVisible();
    await expectUiInvariants(page, { step: 'after switching tagged Notes to List' });
    const row = notesList.getByRole('listitem').filter({ hasText: title });
    const rowTagGroup = row.locator('[aria-label="Note Tags"]');
    await expect(rowTagGroup).toHaveText(orderedChipText(expectedNames));
    await expect(rowTagGroup).not.toContainText(bravo);
  }
);
