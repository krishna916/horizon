import type { Page, Route } from '@playwright/test';

/**
 * A small stateful fake of the Notes API for faked Playwright specs. It answers lists with
 * pages, detail, save, archive, restore, Trash, restore-deleted, files and inline images, and
 * lets a test make any request fail, abort or wait.
 */

type Json = Record<string, unknown>;

export interface FakeFile {
  fileId: string;
  originalFilename: string;
  format: 'PDF';
  sizeBytes: number;
  attachedAt: string;
}

export interface FakeNote {
  id: number;
  title: string;
  content: Json | null;
  version: number;
  archivedAt: string | null;
  deletedAt: string | null;
  files: FakeFile[];
  updatedAt: string;
}

export interface FakeRule {
  /** Resolves once a request has matched this rule. */
  readonly seen: Promise<void>;
  /** Lets every held request continue (or fail, when the rule also fails them). */
  release(): void;
  /** Requests that matched so far. */
  count(): number;
  /** Stops the rule, so later requests reach the normal answer. */
  stop(): void;
}

interface RuleOptions {
  /** Answer with this status (a problem document). */
  readonly status?: number;
  /** Drop the connection, so the app cannot tell whether the request was processed. */
  readonly abort?: boolean;
  /** Apply to the first N matching requests (default: all). */
  readonly times?: number;
  /** Wait for `release()` before answering. */
  readonly hold?: boolean;
}

const TIME = '2026-12-27T10:00:00Z';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

function problem(route: Route, status: number): Promise<void> {
  return route.fulfill({ status, contentType: 'application/problem+json', body: '{"status":0}' });
}

function ok(route: Route, body: unknown, status = 200): Promise<void> {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

function textDoc(text: string): Json {
  return { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

function imageCount(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + imageCount(item), 0);
  if (!value || typeof value !== 'object') return 0;
  const node = value as { type?: string; content?: unknown };
  return (node.type === 'image' ? 1 : 0) + imageCount(node.content);
}

export function fakeFile(name: string, index = 0): FakeFile {
  return {
    fileId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    originalFilename: name,
    format: 'PDF',
    sizeBytes: 12,
    attachedAt: TIME,
  };
}

export async function installNotesFake(
  page: Page,
  seed: ReadonlyArray<{ title: string; archived?: boolean; files?: readonly string[] }>,
  options: { readonly pageSize?: number } = {}
) {
  const pageSize = options.pageSize ?? 20;
  const notes = new Map<number, FakeNote>();
  // Seeded oldest first, so the list (newest first) shows the last seeded Note at the top.
  seed.forEach((entry, index) => {
    notes.set(index + 1, {
      id: index + 1,
      title: entry.title,
      content: textDoc(`Body of ${entry.title}`),
      version: 1,
      archivedAt: entry.archived ? TIME : null,
      deletedAt: null,
      files: (entry.files ?? []).map((name, fileIndex) =>
        fakeFile(name, (index + 1) * 10 + fileIndex)
      ),
      updatedAt: `2026-12-27T10:${String(index).padStart(2, '0')}:00Z`,
    });
  });
  const requests: Array<{ method: string; path: string }> = [];
  const rules: Array<{
    method: string;
    pattern: RegExp;
    options: RuleOptions;
    matched: number;
    stopped: boolean;
    gate: Promise<void>;
    open: () => void;
    entered: () => void;
  }> = [];
  let nextFileNumber = 1000;
  let nextImageNumber = 1;
  const uploads = new Map<string, { name: string; size: number }>();

  const detail = (note: FakeNote): Json => ({
    id: note.id,
    title: note.title,
    content: note.content,
    tags: [],
    attachmentCount: note.files.length,
    imageCount: imageCount(note.content),
    version: note.version,
    inbox: false,
    archivedAt: note.archivedAt,
    createdAt: TIME,
    updatedAt: note.updatedAt,
  });
  const touch = (note: FakeNote) => {
    note.version += 1;
    note.updatedAt = TIME;
  };

  await page.route('**/api/v1/users/me', (route) =>
    ok(route, { id: 1, email: 'notes-focus@example.test' })
  );
  await page.route('**/api/v1/tags/suggestions**', (route) => ok(route, { items: [] }));

  await page.route(/\/api\/v1\/notes(\/.*)?(\?.*)?$/, async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const path = url.pathname;
    requests.push({ method, path });

    for (const rule of rules) {
      if (rule.stopped || rule.method !== method || !rule.pattern.test(path)) continue;
      if (rule.options.times !== undefined && rule.matched >= rule.options.times) continue;
      rule.matched += 1;
      rule.entered();
      if (rule.options.hold) await rule.gate;
      if (rule.options.abort) {
        await route.abort('failed');
        return;
      }
      if (rule.options.status !== undefined) {
        await problem(route, rule.options.status);
        return;
      }
      break;
    }

    if (path === '/api/v1/notes/files/policy' && method === 'GET') {
      return ok(route, { maxFileSizeBytes: 20_971_519, supportedFormats: ['PDF'] });
    }
    if (path === '/api/v1/notes/images/policy' && method === 'GET') {
      return ok(route, {
        maxFileSizeBytes: 20_971_519,
        supportedFormats: ['JPEG', 'PNG', 'WEBP', 'GIF'],
      });
    }
    if (path === '/api/v1/notes' && method === 'GET') {
      const collection = url.searchParams.get('collection') ?? 'active';
      const pageNumber = Number(url.searchParams.get('page') ?? '0');
      const visible = [...notes.values()]
        .filter(
          (note) =>
            note.deletedAt === null &&
            (collection === 'archived' ? note.archivedAt !== null : note.archivedAt === null)
        )
        .sort((a, b) => b.id - a.id);
      const slice = visible.slice(pageNumber * pageSize, (pageNumber + 1) * pageSize);
      const live = [...notes.values()].filter((note) => note.deletedAt === null);
      return ok(route, {
        items: slice.map((note) => {
          const { content, ...summary } = detail(note);
          return { ...summary, preview: content };
        }),
        page: pageNumber,
        size: pageSize,
        hasNext: (pageNumber + 1) * pageSize < visible.length,
        counts: {
          active: live.filter((note) => note.archivedAt === null).length,
          archived: live.filter((note) => note.archivedAt !== null).length,
        },
      });
    }

    const match = /^\/api\/v1\/notes\/(\d+)(\/.*)?$/.exec(path);
    if (!match) return problem(route, 404);
    const note = notes.get(Number(match[1]));
    const sub = match[2] ?? '';
    if (!note || (note.deletedAt && sub !== '/restore-deleted')) return problem(route, 404);
    const expected = Number(request.headers()['x-expected-version'] ?? NaN);
    const stale = (): boolean => !Number.isNaN(expected) && expected !== note.version;

    if (sub === '' && method === 'GET') return ok(route, detail(note));
    if (sub === '' && method === 'PATCH') {
      const body = request.postDataJSON() as {
        title?: string;
        content?: Json;
        expectedVersion?: number;
      };
      if (body.expectedVersion !== undefined && body.expectedVersion !== note.version) {
        return problem(route, 409);
      }
      if (body.title !== undefined) note.title = body.title;
      if (body.content !== undefined) note.content = body.content;
      touch(note);
      return ok(route, detail(note));
    }
    if (sub === '/archive' && method === 'POST') {
      if (stale()) return problem(route, 409);
      note.archivedAt = TIME;
      touch(note);
      return ok(route, detail(note));
    }
    if (sub === '/restore' && method === 'POST') {
      if (stale()) return problem(route, 409);
      note.archivedAt = null;
      touch(note);
      return ok(route, detail(note));
    }
    if (sub === '' && method === 'DELETE') {
      if (stale()) return problem(route, 409);
      note.deletedAt = TIME;
      touch(note);
      return ok(route, { id: note.id, version: note.version });
    }
    if (sub === '/restore-deleted' && method === 'POST') {
      if (stale()) return problem(route, 409);
      note.deletedAt = null;
      touch(note);
      return ok(route, detail(note));
    }

    if (sub === '/files' && method === 'GET') return ok(route, { items: note.files });
    if (sub === '/files/prepare' && method === 'POST') {
      const body = request.postDataJSON() as { originalFilename: string; expectedSize: number };
      nextFileNumber += 1;
      const fileId = `00000000-0000-4000-8000-${String(nextFileNumber).padStart(12, '0')}`;
      uploads.set(fileId, { name: body.originalFilename, size: body.expectedSize });
      return ok(route, {
        fileId,
        lifecycle: 'PREPARED',
        expiresAt: '2026-12-27T11:00:00Z',
        attachedAt: null,
        removedAt: null,
      });
    }
    const fileRoute = /^\/files\/([^/]+)(\/.*)?$/.exec(sub);
    if (fileRoute) {
      const fileId = fileRoute[1] ?? '';
      const action = fileRoute[2] ?? '';
      if (action === '/content' && method === 'PUT') {
        return ok(route, {
          disposition: 'VERIFIED',
          upload: {
            fileId,
            lifecycle: 'VERIFIED',
            expiresAt: '2026-12-27T11:00:00Z',
            attachedAt: null,
            removedAt: null,
          },
        });
      }
      if (action === '/upload' && method === 'GET') {
        return ok(route, {
          fileId,
          lifecycle: 'VERIFIED',
          expiresAt: '2026-12-27T11:00:00Z',
          attachedAt: null,
          removedAt: null,
        });
      }
      if (action === '/finalize' && method === 'POST') {
        const upload = uploads.get(fileId);
        if (upload) {
          note.files.push({
            fileId,
            originalFilename: upload.name,
            format: 'PDF',
            sizeBytes: upload.size,
            attachedAt: TIME,
          });
        }
        touch(note);
        return ok(route, detail(note));
      }
      if (action === '/download' && method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/pdf',
          headers: { 'content-disposition': 'attachment; filename="file.pdf"' },
          body: Buffer.from('%PDF-1.4\n'),
        });
      }
      if (action === '' && method === 'DELETE') {
        note.files = note.files.filter((file) => file.fileId !== fileId);
        touch(note);
        return ok(route, detail(note));
      }
    }

    if (sub === '/images/prepare' && method === 'POST') {
      nextImageNumber += 1;
      return ok(route, {
        fileId: `11111111-0000-4000-8000-${String(nextImageNumber).padStart(12, '0')}`,
        lifecycle: 'PREPARED',
        expiresAt: '2026-12-27T11:00:00Z',
        attachedAt: null,
        removedAt: null,
      });
    }
    const imageRoute = /^\/images\/([^/]+)\/(content|upload|finalize|thumbnail)$/.exec(sub);
    if (imageRoute) {
      const fileId = imageRoute[1] ?? '';
      const action = imageRoute[2];
      if (action === 'content' && method === 'PUT') {
        return ok(route, {
          disposition: 'VERIFIED',
          upload: {
            fileId,
            lifecycle: 'VERIFIED',
            expiresAt: '2026-12-27T11:00:00Z',
            attachedAt: null,
            removedAt: null,
          },
        });
      }
      if (action === 'upload' && method === 'GET') {
        return ok(route, {
          fileId,
          lifecycle: 'VERIFIED',
          expiresAt: '2026-12-27T11:00:00Z',
          attachedAt: null,
          removedAt: null,
        });
      }
      if (action === 'finalize' && method === 'POST') {
        if (stale()) return problem(route, 409);
        const body = request.postDataJSON() as { content: Json };
        note.content = body.content;
        touch(note);
        return ok(route, { committedVersion: note.version, note: detail(note) });
      }
      if ((action === 'content' || action === 'thumbnail') && method === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'image/png',
          headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
          body: PNG,
        });
      }
    }
    return problem(route, 404);
  });

  /**
   * Makes matching requests fail, abort or wait. The first matching rule that still applies wins,
   * and rules added later are checked after earlier ones.
   */
  function rule(method: string, pattern: RegExp, behaviour: RuleOptions): FakeRule {
    let open!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const seen = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const entry = {
      method,
      pattern,
      options: behaviour,
      matched: 0,
      stopped: false,
      gate,
      open,
      entered,
    };
    // Newer rules take precedence, so a test can override an earlier behaviour.
    rules.unshift(entry);
    return {
      seen,
      release: () => open(),
      count: () => entry.matched,
      stop: () => {
        entry.stopped = true;
        open();
      },
    };
  }

  return {
    notes,
    requests,
    rule,
    /** Counts requests so far for a method and path pattern. */
    countRequests: (method: string, pattern: RegExp) =>
      requests.filter((request) => request.method === method && pattern.test(request.path)).length,
  };
}

export type NotesFake = Awaited<ReturnType<typeof installNotesFake>>;
