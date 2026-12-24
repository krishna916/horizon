import type { Locator, Page } from '@playwright/test';
import { createApi, type CreatedTask, type TaskDetail } from '../support/api';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';
import { createOtherOwnerContext, onlyTag, uniqueTagName } from '../support/tag-test-helpers';
import { openTaskCreateForm } from '../support/task-create';
import { requireTask, taskRow, uniqueTitle } from '../support/task-visibility';

type TaskApi = ReturnType<typeof createApi>;

async function openCreateTaskForm(page: Page, title: string) {
  const createForm = await openTaskCreateForm(page);
  await expectUiInvariants(page, {
    step: 'after opening the Task form for tag entry',
    allowBodyFocus: true,
  });
  await createForm.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
  await expectUiInvariants(page, { step: 'after entering the tagged Task title' });
  return createForm;
}

async function submitCreateTaskForm(
  page: Page,
  api: TaskApi,
  createForm: Awaited<ReturnType<typeof openCreateTaskForm>>,
  title: string
): Promise<TaskDetail> {
  await createForm.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/tasks\?task=\d+$/);
  // known defect #144: the route-changing Create action can leave focus on body.
  await expectUiInvariants(page, {
    step: 'after creating a Task with tags',
    allowBodyFocus: true,
  });
  const taskId = new URL(page.url()).searchParams.get('task');
  if (!taskId) throw new Error('The create form did not navigate to the created task');

  const created = await requireTask(api, Number(taskId));
  expect(created.title).toBe(title);
  await expect(
    page.getByTestId('task-detail-pane').getByRole('heading', { name: title, exact: true })
  ).toBeVisible();
  // known defect #144: the Create action's route change can leave focus on body.
  await expectUiInvariants(page, {
    step: 'after opening the created tagged Task detail',
    allowBodyFocus: true,
  });
  return created;
}

async function createTaskThroughUi(
  page: Page,
  api: TaskApi,
  title: string,
  tagNames: readonly string[]
): Promise<TaskDetail> {
  const createForm = await openCreateTaskForm(page, title);
  const tagInput = createForm.getByRole('combobox', { name: 'Add tags' });
  for (const name of tagNames) {
    await tagInput.fill(name);
    const createOption = createForm.getByRole('option', {
      name: `Create tag “${name}”`,
      exact: true,
    });
    await expect(createOption).toBeVisible();
    await expectUiInvariants(page, { step: `after finding the tag suggestion ${name}` });
    await createOption.click();
    await expectUiInvariants(page, { step: `after selecting the new tag ${name}` });
  }
  return submitCreateTaskForm(page, api, createForm, title);
}

async function openTaskDetail(page: Page, task: CreatedTask): Promise<void> {
  await page.goto('/tasks');
  const opener = taskRow(page, 'Active', task);
  await expect(opener).toBeVisible();
  await expectUiInvariants(page, {
    step: 'after loading the Task row for tag editing',
    allowBodyFocus: true,
  });
  await opener.click();
  await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
  await expect(
    page.getByTestId('task-detail-pane').getByRole('heading', { name: task.title, exact: true })
  ).toBeVisible();
  // known defect #144: opening a Task row re-renders its opener and can leave focus on body.
  await expectUiInvariants(page, {
    step: 'after opening the Task for tag editing',
    allowBodyFocus: true,
  });
}

function detailPane(page: Page) {
  return page.getByTestId('task-detail-pane');
}

/** Saves the tag draft and waits until the field is back in read mode, i.e. the PATCH succeeded. */
async function saveTags(detail: Locator): Promise<void> {
  const page = detail.page();
  const tagInput = detail.getByRole('combobox', { name: 'Add tags' });
  const save = detail.getByRole('button', { name: 'Save tags' });
  const read = detail.getByRole('button', { name: 'Edit tags' });
  await pressAndExpectFocus(page, 'Tab', save, {
    target: tagInput,
    step: 'after reaching Save tags',
  });
  await expectUiInvariants(page, { step: 'after reaching Save tags' });
  await pressAndExpectFocus(page, 'Enter', read, {
    target: save,
    step: 'after saving Task tag changes',
  });
  await expectUiInvariants(page, { step: 'after saving Task tag changes' });
}

async function addTagThroughDetail(
  page: Page,
  task: CreatedTask,
  inputValue: string,
  optionName: string,
  displayName: string
): Promise<void> {
  await openTaskDetail(page, task);
  const detail = page.getByTestId('task-detail-pane');
  const edit = detail.getByRole('button', { name: 'Edit tags' });
  const tagInput = detail.getByRole('combobox', { name: 'Add tags' });
  await pressAndExpectFocus(page, 'Enter', tagInput, {
    target: edit,
    step: 'after opening the Task tag editor',
  });
  await expectUiInvariants(page, { step: 'after opening the Task tag editor' });

  await tagInput.fill(inputValue);
  const option = detail.getByRole('option', { name: optionName, exact: true });
  await expect(option).toBeVisible();
  await expectUiInvariants(page, { step: 'after finding the Task tag option' });
  await pressAndExpectFocus(page, 'ArrowDown', tagInput, {
    target: tagInput,
    step: 'after highlighting the Task tag option',
  });
  await pressAndExpectFocus(page, 'Enter', tagInput, {
    target: tagInput,
    step: 'after selecting the Task tag option',
  });
  await expectUiInvariants(page, { step: 'after selecting the Task tag option' });
  await saveTags(detail);
  await expect(detail.getByText(displayName, { exact: true })).toBeVisible();
}

test(
  'reuses one tag when tasks receive case variants through the detail editor',
  { tag: ['@AC-27.1'] },
  async ({ api, page }) => {
    const name = uniqueTagName();
    const firstTask = await api.createTask({ title: uniqueTitle('First tagged task') });
    const secondTask = await api.createTask({ title: uniqueTitle('Second tagged task') });

    await addTagThroughDetail(page, firstTask, name, `Create tag “${name}”`, name);
    await page.reload();
    const firstAfterReload = await requireTask(api, firstTask.id);
    const tag = onlyTag(firstAfterReload);
    expect(tag.name).toBe(name);
    await expect(detailPane(page).getByText(name, { exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the first tagged Task',
      allowBodyFocus: true,
    });

    const lowercaseName = name.toLowerCase();
    await addTagThroughDetail(page, secondTask, lowercaseName, name, name);
    await page.reload();

    const firstFinal = await requireTask(api, firstTask.id);
    const secondFinal = await requireTask(api, secondTask.id);
    expect(onlyTag(firstFinal)).toEqual(tag);
    expect(secondFinal.tags).toEqual([tag]);
    await expect(detailPane(page).getByText(name, { exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the reused Task tag',
      allowBodyFocus: true,
    });
    expect(await api.suggestTags(name)).toEqual([tag]);
  }
);

test(
  'creates a tag in the task form and reuses its suggestion from another task',
  { tag: ['@AC-27.2'] },
  async ({ api, page }) => {
    const name = uniqueTagName();
    const prefix = name.slice(0, -2);
    const otherTask = await api.createTask({ title: uniqueTitle('Task for tag suggestion reuse') });
    const created = await createTaskThroughUi(page, api, uniqueTitle('Create task with new tag'), [
      name,
    ]);

    await page.reload();
    const createdAfterReload = await requireTask(api, created.id);
    const tag = onlyTag(createdAfterReload);
    await expect(detailPane(page).getByText(name, { exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the Task created with a tag',
      allowBodyFocus: true,
    });
    expect(await api.suggestTags(prefix)).toEqual([tag]);

    await addTagThroughDetail(page, otherTask, prefix, name, name);
    await page.reload();
    expect(onlyTag(await requireTask(api, otherTask.id))).toEqual(tag);
    await expect(detailPane(page).getByText(name, { exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the reused Task tag suggestion',
      allowBodyFocus: true,
    });
  }
);

test(
  'keeps a removed last-use tag suggested and reusable through the detail editor',
  { tag: ['@AC-27.3'] },
  async ({ api, page }) => {
    const name = uniqueTagName();
    const prefix = name.slice(0, -2);
    const firstTask = await api.createTask({
      title: uniqueTitle('Last-use tag task'),
      tags: [{ name }],
    });
    const secondTask = await api.createTask({ title: uniqueTitle('Reusable tag task') });
    const originalTag = onlyTag(await requireTask(api, firstTask.id));

    await openTaskDetail(page, firstTask);
    const detail = detailPane(page);
    const edit = detail.getByRole('button', { name: 'Edit tags' });
    const tagInput = detail.getByRole('combobox', { name: 'Add tags' });
    await pressAndExpectFocus(page, 'Enter', tagInput, {
      target: edit,
      step: 'after reopening the Task tag editor',
    });
    await expectUiInvariants(page, { step: 'after reopening the Task tag editor' });
    const remove = detail.getByRole('button', { name: `Remove tag ${name}`, exact: true });
    await pressAndExpectFocus(page, 'Shift+Tab', remove, {
      target: tagInput,
      step: 'after removing the last Task tag',
    });
    await expectUiInvariants(page, { step: 'after reaching the Task tag removal control' });
    await pressAndExpectFocus(page, 'Enter', tagInput, {
      target: remove,
      step: 'after removing the last Task tag',
    });
    await expectUiInvariants(page, { step: 'after removing the last Task tag' });
    await saveTags(detail);

    await page.reload();
    await expect(detail.getByText('No tags yet', { exact: true })).toBeVisible();
    expect((await requireTask(api, firstTask.id)).tags).toEqual([]);
    expect(await api.suggestTags(prefix)).toEqual([originalTag]);
    await expectUiInvariants(page, {
      step: 'after reloading the Task with no tags',
      allowBodyFocus: true,
    });

    await addTagThroughDetail(page, secondTask, prefix, name, name);
    await page.reload();
    expect(onlyTag(await requireTask(api, secondTask.id))).toEqual(originalTag);
    await expect(detailPane(page).getByText(name, { exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the reused removed Task tag',
      allowBodyFocus: true,
    });
  }
);

test(
  'shows the edited tag set in detail and list metadata after reload',
  { tag: ['@AC-27.4'] },
  async ({ api, page }) => {
    const initialTags = [uniqueTagName(), uniqueTagName()];
    const [removedName, retainedName] = initialTags;
    if (!removedName || !retainedName) throw new Error('Two initial tag names are required');
    const addedName = uniqueTagName();
    const taskTitle = uniqueTitle('Task with multiple UI tags');
    const created = await createTaskThroughUi(page, api, taskTitle, initialTags);

    await page.reload();
    const initialDetail = await requireTask(api, created.id);
    expect(initialDetail.tags.map((tag) => tag.name).sort()).toEqual([...initialTags].sort());
    for (const name of initialTags) {
      await expect(detailPane(page).getByText(name, { exact: true })).toBeVisible();
      await expect(taskRow(page, 'Active', created).getByText(name, { exact: true })).toBeVisible();
    }
    await expectUiInvariants(page, {
      step: 'after reloading the initial Task tags',
      allowBodyFocus: true,
    });

    const detail = detailPane(page);
    const edit = detail.getByRole('button', { name: 'Edit tags' });
    const tagInput = detail.getByRole('combobox', { name: 'Add tags' });
    await pressAndExpectFocus(page, 'Enter', tagInput, {
      target: edit,
      step: 'after opening the Task tag editor for replacement',
    });
    await expectUiInvariants(page, { step: 'after opening the Task tag editor for replacement' });
    const remove = detail.getByRole('button', { name: `Remove tag ${removedName}`, exact: true });
    await remove.focus();
    await pressAndExpectFocus(page, 'Enter', tagInput, {
      target: remove,
      step: 'after removing a Task tag before replacement',
    });
    await expectUiInvariants(page, { step: 'after removing a Task tag before replacement' });
    await tagInput.fill(addedName);
    const createOption = detailPane(page).getByRole('option', {
      name: `Create tag “${addedName}”`,
      exact: true,
    });
    await expect(createOption).toBeVisible();
    await expectUiInvariants(page, { step: 'after finding the replacement Task tag' });
    await pressAndExpectFocus(page, 'ArrowDown', tagInput, {
      target: tagInput,
      step: 'after highlighting the replacement Task tag',
    });
    await pressAndExpectFocus(page, 'Enter', tagInput, {
      target: tagInput,
      step: 'after selecting the replacement Task tag',
    });
    await expectUiInvariants(page, { step: 'after selecting the replacement Task tag' });
    await saveTags(detailPane(page));

    await page.reload();
    const updatedDetail = await requireTask(api, created.id);
    const updatedNames = updatedDetail.tags.map((tag) => tag.name).sort();
    expect(updatedNames).toEqual([retainedName, addedName].sort());
    const summary = (await api.listTasks()).find((item) => item.id === created.id);
    expect(summary?.tags.map((tag) => tag.name).sort()).toEqual(updatedNames);

    const updatedRow = taskRow(page, 'Active', created);
    await expect(updatedRow.getByText(removedName, { exact: true })).toHaveCount(0);
    for (const name of [retainedName, addedName]) {
      await expect(detailPane(page).getByText(name, { exact: true })).toBeVisible();
      await expect(updatedRow.getByText(name, { exact: true })).toBeVisible();
    }
    await expectUiInvariants(page, {
      step: 'after reloading the updated Task tag set',
      allowBodyFocus: true,
    });
  }
);

test(
  'isolates tag suggestions and IDs between owners, rejecting foreign IDs on create and patch',
  { tag: ['@AC-27.5'] },
  async ({ api, browser, baseURL }) => {
    const name = uniqueTagName();
    const ownerTask = await api.createTask({
      title: uniqueTitle('First owner task tag'),
      tags: [{ name }],
    });
    const ownerBefore = await requireTask(api, ownerTask.id);
    const ownerTag = onlyTag(ownerBefore);
    const otherContext = await createOtherOwnerContext(browser, baseURL);

    try {
      const otherApi = createApi(otherContext.request);
      expect(await otherApi.suggestTags(name)).toEqual([]);

      const otherPage = await otherContext.newPage();
      const otherTaskTitle = uniqueTitle('Second owner task tag');
      const createForm = await openCreateTaskForm(otherPage, otherTaskTitle);
      const tagInput = createForm.getByRole('combobox', { name: 'Add tags' });
      await tagInput.fill(name);
      await expect(createForm.getByText('No matching tags', { exact: true })).toBeVisible();
      const createOption = createForm.getByRole('option', {
        name: `Create tag “${name}”`,
        exact: true,
      });
      await expect(createOption).toBeVisible();
      await expectUiInvariants(otherPage, {
        step: 'after finding the other owner tag option',
      });
      await createOption.click();
      await expectUiInvariants(otherPage, {
        step: 'after selecting the other owner tag option',
      });
      const otherTask = await submitCreateTaskForm(otherPage, otherApi, createForm, otherTaskTitle);
      const otherTag = onlyTag(otherTask);
      expect(otherTag.id).not.toBe(ownerTag.id);

      await otherPage.reload();
      expect(onlyTag(await requireTask(otherApi, otherTask.id))).toEqual(otherTag);
      await expect(detailPane(otherPage).getByText(name, { exact: true })).toBeVisible();
      await expectUiInvariants(otherPage, {
        step: 'after reloading the other owner Task tag',
        allowBodyFocus: true,
      });
      expect(await otherApi.suggestTags(name)).toEqual([otherTag]);

      const otherTasksBeforeAttack = await otherApi.listTasks();
      const createForeignTagResponse = await otherContext.request.post('/api/v1/tasks', {
        data: {
          title: uniqueTitle('Rejected foreign tag create'),
          tags: [{ id: ownerTag.id }],
        },
      });
      expect(createForeignTagResponse.status()).toBe(404);
      expect(await otherApi.listTasks()).toEqual(otherTasksBeforeAttack);

      const otherTaskBeforePatch = await requireTask(otherApi, otherTask.id);
      const patchForeignTagResponse = await otherContext.request.patch(
        `/api/v1/tasks/${otherTask.id}`,
        { data: { tags: [{ id: ownerTag.id }] } }
      );
      expect(patchForeignTagResponse.status()).toBe(404);
      expect(await requireTask(otherApi, otherTask.id)).toEqual(otherTaskBeforePatch);
      expect((await requireTask(otherApi, otherTask.id)).tags).toEqual([otherTag]);

      expect(await requireTask(api, ownerTask.id)).toEqual(ownerBefore);
      expect(await api.suggestTags(name)).toEqual([ownerTag]);
      expect(await otherApi.suggestTags(name)).toEqual([otherTag]);
      await otherPage.reload();
      await expect(detailPane(otherPage).getByText(name, { exact: true })).toBeVisible();
      await expectUiInvariants(otherPage, {
        step: 'after reloading the other owner Task after rejected tag updates',
        allowBodyFocus: true,
      });
    } finally {
      await otherContext.close();
    }
  }
);
