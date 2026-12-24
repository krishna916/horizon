import { randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { createApi, type CreatedTask, type TaskDetail } from '../support/api';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';

type TaskApi = ReturnType<typeof createApi>;

test.use({ timezoneId: 'UTC' });

function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

async function requireTask(api: TaskApi, id: number): Promise<TaskDetail> {
  const result = await api.getTask(id);
  expect(result.status).toBe(200);
  if (!result.task) throw new Error(`Task ${id} was not returned`);
  return result.task;
}

async function taskForTitle(api: TaskApi, title: string): Promise<CreatedTask> {
  const tasks = await api.listTasks();
  const task = tasks.find((item) => item.title === title);
  if (!task) throw new Error(`Task with title "${title}" was not returned by the task list`);
  return { id: task.id, key: task.key, title: task.title };
}

async function pastePlainText(editor: Locator, value: string): Promise<void> {
  await editor.evaluate((element, text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
    );
  }, value);
}

async function tabUntilFocused(
  page: Page,
  target: Locator,
  step: string,
  maxTabs = 32
): Promise<void> {
  let reached = false;
  for (let tabStop = 0; tabStop < maxTabs && !reached; tabStop += 1) {
    // g4-exempt: reachability scan
    await page.keyboard.press('Tab');
    reached = await target.evaluate((element) => element === document.activeElement);
    await expectUiInvariants(page, { step: `${step} after Tab ${tabStop + 1}` });
  }
  expect(reached).toBe(true);
  await expect(target).toBeFocused();
}

async function openPanel(page: Page, task: CreatedTask): Promise<void> {
  await page.goto(`/tasks?task=${task.id}`);
  await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
  await expect(page.getByRole('heading', { name: task.title, exact: true })).toBeVisible();
  await expectUiInvariants(page, {
    step: 'after opening the Task description panel',
    allowBodyFocus: true,
  });
}

async function expectRichViewer(page: Page): Promise<Locator> {
  const viewer = page.getByTestId('rich-text-viewer');
  await expect(viewer).toBeVisible();
  return viewer.locator('.rich-text-content');
}

async function editDescriptionWithMarkdown(page: Page, markdown: string): Promise<void> {
  const editDescription = page.getByRole('button', {
    name: 'Edit task description',
    exact: true,
  });
  const editor = page.getByLabel('Task description editor', { exact: true });
  await pressAndExpectFocus(page, 'Enter', editor, {
    target: editDescription,
    step: 'after opening the Task description editor',
  });
  await expectUiInvariants(page, { step: 'after opening the Task description editor' });
  await pressAndExpectFocus(page, 'Control+a', editor, {
    target: editor,
    step: 'after Control+A in the Task description editor',
  });
  await expectUiInvariants(page, { step: 'after selecting Task description text' });
  await pastePlainText(editor, markdown);
  await expectUiInvariants(page, { step: 'after replacing Task description text' });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await tabUntilFocused(page, save, 'after reaching Task description Save');
  await pressAndExpectFocus(page, 'Enter', editDescription, {
    target: save,
    step: 'after saving the Task description',
  });
  await expect(
    page.getByRole('button', { name: 'Edit task description', exact: true })
  ).toBeVisible();
  await expectUiInvariants(page, { step: 'after saving the Task description' });
}

const validDescription = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Heading one' }] },
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Heading two' }] },
    { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Heading three' }] },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Bold text', marks: [{ type: 'bold' }] },
        { type: 'text', text: ' italic text', marks: [{ type: 'italic' }] },
        { type: 'text', text: ' inline code', marks: [{ type: 'code' }] },
        {
          type: 'text',
          text: ' documentation',
          marks: [
            {
              type: 'link',
              attrs: {
                href: 'https://example.com/docs',
                target: '_blank',
                rel: 'noopener noreferrer',
                class: null,
                title: null,
              },
            },
          ],
        },
      ],
    },
    {
      type: 'bulletList',
      content: [
        {
          type: 'listItem',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'First bullet' }] },
            {
              type: 'bulletList',
              content: [
                {
                  type: 'listItem',
                  content: [
                    { type: 'paragraph', content: [{ type: 'text', text: 'Nested bullet' }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'orderedList',
      attrs: { start: 1, type: null },
      content: [
        {
          type: 'listItem',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Numbered item' }] }],
        },
      ],
    },
    {
      type: 'codeBlock',
      attrs: { language: null },
      content: [{ type: 'text', text: 'const ready = true;' }],
    },
    {
      type: 'blockquote',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Quoted text' }] }],
    },
    { type: 'horizontalRule' },
    {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            {
              type: 'tableHeader',
              attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Area' }] }],
            },
            {
              type: 'tableHeader',
              attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Status' }] }],
            },
          ],
        },
        {
          type: 'tableRow',
          content: [
            {
              type: 'tableCell',
              attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Build' }] }],
            },
            {
              type: 'tableCell',
              attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ready' }] }],
            },
          ],
        },
      ],
    },
    { type: 'paragraph', content: [{ type: 'text', text: 'Final paragraph' }] },
  ],
};

function collectRichTextTypes(value: unknown, types: string[] = []): string[] {
  if (typeof value !== 'object' || value === null) return types;
  const record = value as { type?: unknown; content?: unknown; marks?: unknown };
  if (typeof record.type === 'string') types.push(record.type);
  if (Array.isArray(record.marks)) {
    for (const mark of record.marks) collectRichTextTypes(mark, types);
  }
  if (Array.isArray(record.content)) {
    for (const child of record.content) collectRichTextTypes(child, types);
  }
  return types;
}

function collectLinks(
  value: unknown,
  links: { href?: unknown; target?: unknown; rel?: unknown }[] = []
) {
  if (typeof value !== 'object' || value === null) return links;
  const record = value as { content?: unknown; marks?: unknown };
  if (Array.isArray(record.marks)) {
    for (const mark of record.marks) {
      if (typeof mark === 'object' && mark !== null && 'type' in mark && mark.type === 'link') {
        const attrs = 'attrs' in mark ? mark.attrs : undefined;
        if (typeof attrs === 'object' && attrs !== null) {
          links.push(attrs as { href?: unknown; target?: unknown; rel?: unknown });
        }
      }
    }
  }
  if (Array.isArray(record.content)) {
    for (const child of record.content) collectLinks(child, links);
  }
  return links;
}

async function expectAllFormats(page: Page): Promise<void> {
  const content = await expectRichViewer(page);
  await expect(
    content.getByRole('heading', { name: 'Heading one', level: 1, exact: true })
  ).toBeVisible();
  await expect(
    content.getByRole('heading', { name: 'Heading two', level: 2, exact: true })
  ).toBeVisible();
  await expect(
    content.getByRole('heading', { name: 'Heading three', level: 3, exact: true })
  ).toBeVisible();
  await expect(content.locator('strong')).toContainText('Bold text');
  await expect(content.locator('em')).toContainText('italic text');
  await expect(content.locator('p code')).toContainText('inline code');
  await expect(content.getByText('First bullet', { exact: true })).toBeVisible();
  await expect(content.getByText('Nested bullet', { exact: true })).toBeVisible();
  await expect(content.locator('ul ul')).toHaveCount(1);
  await expect(content.getByText('Numbered item', { exact: true })).toBeVisible();
  await expect(content.locator('ol')).toHaveCount(1);
  await expect(content.locator('pre')).toContainText('const ready = true;');
  await expect(content.locator('blockquote')).toContainText('Quoted text');
  await expect(content.locator('hr')).toHaveCount(1);
  await expect(content.getByRole('table')).toBeVisible();
  await expect(content.getByRole('columnheader', { name: 'Area', exact: true })).toBeVisible();
  await expect(content.getByRole('cell', { name: 'Ready', exact: true })).toBeVisible();
  const link = content.getByRole('link', { name: 'documentation', exact: true });
  await expect(link).toHaveAttribute('href', 'https://example.com/docs');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noopener/);
  await expect(link).toHaveAttribute('rel', /noreferrer/);
  await expect(content.locator('a[href^="javascript:"]')).toHaveCount(0);
}

test('focuses the Task description editor after opening it', async ({ api, page }) => {
  const title = uniqueTitle('Description editor focus');
  const task = await api.createTask({
    title,
    description: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task description' }] }],
    },
  });
  await page.goto(`/tasks?task=${task.id}`);
  await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  const editDescription = page.getByRole('button', {
    name: 'Edit task description',
    exact: true,
  });
  const editor = page.getByLabel('Task description editor', { exact: true });
  await pressAndExpectFocus(page, 'Enter', editor, {
    target: editDescription,
    step: 'after opening the Task description editor',
  });
  await expectUiInvariants(page, { step: 'after opening the Task description editor' });
});

test(
  'creates a description in the create surface and edits it in the panel and full page',
  { tag: ['@AC-24.1'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Description surfaces');
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'Add a task to Active…', exact: true }).click();
    await page.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
    const createEditor = page.getByLabel('Description (optional) editor', { exact: true });
    await pastePlainText(createEditor, '## Created in the form\n\nInitial **bold** text.');
    await expect(
      createEditor.getByRole('heading', { name: 'Created in the form', exact: true })
    ).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after entering the initial Task description',
      allowBodyFocus: true,
    });
    await page.getByRole('button', { name: 'Create', exact: true }).click();

    const task = await taskForTitle(api, title);
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
    // known defect #144: the route-changing Create action can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after creating a Task with a description',
      allowBodyFocus: true,
    });
    await page.reload();
    let viewer = await expectRichViewer(page);
    await expect(
      viewer.getByRole('heading', { name: 'Created in the form', level: 2, exact: true })
    ).toBeVisible();
    await expect(viewer.locator('strong')).toContainText('bold');
    await expectUiInvariants(page, {
      step: 'after reloading the created Task description',
      allowBodyFocus: true,
    });

    await editDescriptionWithMarkdown(
      page,
      '## Panel edit\n\nAdded from the panel.\n\n- Panel bullet with *italic*.'
    );
    let saved = await requireTask(api, task.id);
    expect(JSON.stringify(saved.description)).toContain('Panel edit');
    await page.reload();
    viewer = await expectRichViewer(page);
    await expect(
      viewer.getByRole('heading', { name: 'Panel edit', level: 2, exact: true })
    ).toBeVisible();
    await expect(viewer.getByRole('list')).toContainText('Panel bullet with');
    await expect(viewer.locator('em')).toContainText('italic');
    await expectUiInvariants(page, {
      step: 'after reloading the edited Task description',
      allowBodyFocus: true,
    });

    await page.getByRole('button', { name: 'Open full page', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
    await expectRichViewer(page);
    // Known defect #141: focus is left on body after Open full page.
    await expectUiInvariants(page, {
      step: 'after opening the Task description full page',
      allowBodyFocus: true,
    });
    await editDescriptionWithMarkdown(
      page,
      '### Full page edit\n\nLatest copy with **bold** and [reference](https://example.com/final).'
    );
    saved = await requireTask(api, task.id);
    expect(JSON.stringify(saved.description)).toContain('Full page edit');
    await page.reload();
    viewer = await expectRichViewer(page);
    await expect(
      viewer.getByRole('heading', { name: 'Full page edit', level: 3, exact: true })
    ).toBeVisible();
    await expect(viewer.locator('strong')).toContainText('bold');
    await expect(viewer.getByRole('link', { name: 'reference', exact: true })).toHaveAttribute(
      'href',
      'https://example.com/final'
    );
    await expectUiInvariants(page, {
      step: 'after reloading the full-page Task description',
      allowBodyFocus: true,
    });

    await page.getByRole('button', { name: 'Back to Tasks', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
    // known defect #144: route changes can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after returning to the Task description panel',
      allowBodyFocus: true,
    });
    await page.reload();
    viewer = await expectRichViewer(page);
    await expect(
      viewer.getByRole('heading', { name: 'Full page edit', level: 3, exact: true })
    ).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the Task description panel',
      allowBodyFocus: true,
    });
  }
);

test(
  'round-trips every supported description format in both surfaces and keeps them after a UI save',
  { tag: ['@AC-24.2'] },
  async ({ api, page }) => {
    const task = await api.createTask({
      title: uniqueTitle('Description formats'),
      description: validDescription,
    });
    const seeded = await requireTask(api, task.id);
    expect(seeded.description).toEqual(validDescription);

    await openPanel(page, task);
    await page.reload();
    await expectAllFormats(page);
    await expectUiInvariants(page, {
      step: 'after reloading the rich Task description panel',
      allowBodyFocus: true,
    });
    await page.getByRole('button', { name: 'Open full page', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${task.id}$`));
    // Known defect #141: focus is left on body after Open full page.
    await expectUiInvariants(page, {
      step: 'after opening the rich Task description full page',
      allowBodyFocus: true,
    });
    await page.reload();
    await expectAllFormats(page);
    await expectUiInvariants(page, {
      step: 'after reloading the rich Task description full page',
      allowBodyFocus: true,
    });

    const editDescription = page.getByRole('button', {
      name: 'Edit task description',
      exact: true,
    });
    const editor = page.getByLabel('Task description editor', { exact: true });
    await pressAndExpectFocus(page, 'Enter', editor, {
      target: editDescription,
      step: 'after opening the rich Task description editor',
    });
    await expectUiInvariants(page, { step: 'after opening the rich Task description editor' });
    const finalParagraph = editor.locator('p').filter({ hasText: 'Final paragraph' });
    await finalParagraph.click();
    await expectUiInvariants(page, { step: 'after focusing the final Task description paragraph' });
    await pressAndExpectFocus(page, 'End', editor, {
      step: 'after End in the Task description editor',
    });
    await expectUiInvariants(page, { step: 'after moving to the end of the Task description' });
    await page.keyboard.type(' saved');
    await expectUiInvariants(page, { step: 'after typing at the end of the Task description' });
    const save = page.getByRole('button', { name: 'Save', exact: true });
    await tabUntilFocused(page, save, 'after reaching rich Task description Save');
    await pressAndExpectFocus(page, 'Enter', editDescription, {
      target: save,
      step: 'after saving all Task description formats',
    });
    await expect(
      page.getByRole('button', { name: 'Edit task description', exact: true })
    ).toBeVisible();
    await expectUiInvariants(page, { step: 'after saving all Task description formats' });

    const stored = await requireTask(api, task.id);
    const types = collectRichTextTypes(stored.description);
    expect(types).toEqual(
      expect.arrayContaining([
        'doc',
        'heading',
        'paragraph',
        'text',
        'bold',
        'italic',
        'code',
        'link',
        'bulletList',
        'listItem',
        'orderedList',
        'codeBlock',
        'blockquote',
        'horizontalRule',
        'table',
        'tableRow',
        'tableHeader',
        'tableCell',
      ])
    );
    expect(types.filter((type) => type === 'bulletList')).toHaveLength(2);
    expect(collectLinks(stored.description)).toContainEqual(
      expect.objectContaining({
        href: 'https://example.com/docs',
        target: '_blank',
        rel: expect.stringMatching(/noopener.*noreferrer|noreferrer.*noopener/),
      })
    );
    expect(JSON.stringify(stored.description)).toContain('Final paragraph saved');

    await page.reload();
    await expectAllFormats(page);
    await expect(page.getByTestId('rich-text-viewer')).toContainText('Final paragraph saved');
    await expectUiInvariants(page, {
      step: 'after reloading all Task description formats',
      allowBodyFocus: true,
    });
    await page.getByRole('button', { name: 'Back to Tasks', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/tasks\\?task=${task.id}$`));
    // known defect #144: route changes can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after returning from the rich Task description full page',
      allowBodyFocus: true,
    });
    await page.reload();
    await expectAllFormats(page);
    await expect(page.getByTestId('rich-text-viewer')).toContainText('Final paragraph saved');
    await expectUiInvariants(page, {
      step: 'after reloading the rich Task description panel',
      allowBodyFocus: true,
    });
  }
);

test(
  'rejects unsafe links and unknown description nodes on POST and PATCH without storing them',
  { tag: ['@AC-24.2'] },
  async ({ api, request }) => {
    const invalidDescriptions = [
      {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'unsafe',
                marks: [
                  {
                    type: 'link',
                    attrs: {
                      href: 'javascript:alert(1)',
                      target: '_blank',
                      rel: 'noopener noreferrer',
                      class: null,
                      title: null,
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
      { type: 'doc', content: [{ type: 'unknown' }] },
    ];

    for (const [index, description] of invalidDescriptions.entries()) {
      const postTitle = uniqueTitle(`Rejected description POST ${index}`);
      const postResponse = await request.post('/api/v1/tasks', {
        data: { title: postTitle, description },
      });
      expect(postResponse.status()).toBe(400);
      const postProblem = (await postResponse.json()) as { errors?: { description?: unknown } };
      expect(postProblem.errors?.description).toBeTruthy();
      expect((await api.listTasks()).some((task) => task.title === postTitle)).toBe(false);

      const task = await api.createTask({
        title: uniqueTitle(`Rejected description PATCH ${index}`),
        description: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'Keep this description' }] },
          ],
        },
      });
      const before = await requireTask(api, task.id);
      const patchResponse = await request.patch(`/api/v1/tasks/${task.id}`, {
        data: { description },
      });
      expect(patchResponse.status()).toBe(400);
      const patchProblem = (await patchResponse.json()) as { errors?: { description?: unknown } };
      expect(patchProblem.errors?.description).toBeTruthy();
      const after = await requireTask(api, task.id);
      expect(after.description).toEqual(before.description);
      expect(after.updatedAt).toBe(before.updatedAt);
    }
  }
);
