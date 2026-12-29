import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import type { CreateNoteRequest, NoteDetail } from './types';
import { NoteSaveCoordinator } from './NoteSaveCoordinator';
import { noteDraftMatchesNote } from './noteDraft';
import type { NoteDraft } from './noteDraft';
import type { ImageMutationOwner } from './attachments/attachmentMutation';

const emptyDraft: NoteDraft = { title: '', content: null };
const textDocument = (text: string): RichTextDocument => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const detail = (id: number, version: number, draft: NoteDraft): NoteDetail => ({
  id,
  title: draft.title.trim() || null,
  content: draft.content,
  tags: [],
  attachmentCount: 0,
  imageCount: 0,
  version,
  inbox: false,
  archivedAt: null,
  createdAt: '2026-11-09T10:00:00Z',
  updatedAt: '2026-11-09T10:00:00Z',
});
const mutationOwner = (noteId: number, fileId: string) => ({
  id: `finalize:${noteId}:${fileId}:1`,
  kind: 'finalize' as const,
  noteId,
  fileId,
  generation: 1,
});
const imageMutationOwner = (noteId: number, fileId: string): ImageMutationOwner => ({
  id: `image-finalize:${noteId}:${fileId}:1`,
  kind: 'image-finalize',
  noteId,
  fileId,
  generation: 1,
});
const imageDocument = (fileId: string): RichTextDocument => ({
  type: 'doc',
  content: [{ type: 'image', attrs: { fileId, alt: 'diagram' } }],
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const conflictError = () =>
  Object.assign(new Error('version conflict'), { response: { status: 409 } });

afterEach(() => vi.useRealTimers());

describe('NoteSaveCoordinator', () => {
  it('keeps title whitespace visible without making a normalized saved Note dirty', async () => {
    const initial: NoteDraft = { title: 'First  words', content: null };
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 2, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit({ ...initial, title: '  First  words  ' });
    await coordinator.flush();

    expect(coordinator.snapshot()).toMatchObject({
      draft: { title: '  First  words  ' },
      phase: 'saved',
      hasUnsavedChanges: false,
    });
    expect(update).not.toHaveBeenCalled();
    coordinator.dispose();
  });

  it('sends a normalized meaningful title while keeping repeated spaces in the draft', async () => {
    const initial: NoteDraft = { title: 'Original', content: null };
    const update = vi
      .fn()
      .mockResolvedValue(detail(7, 3, { title: 'First  words', content: null }));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 2, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit({ ...initial, title: ' First  words ' });
    await coordinator.flush();

    expect(update).toHaveBeenCalledWith(7, {
      expectedVersion: 2,
      title: 'First  words',
      content: null,
      tags: [],
    });
    expect(coordinator.snapshot()).toMatchObject({
      draft: { title: ' First  words ' },
      phase: 'saved',
      hasUnsavedChanges: false,
    });
    coordinator.dispose();
  });

  it('keeps whitespace-only text visible in a new Note without creating it', async () => {
    const create = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: emptyDraft,
      initialNote: null,
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit({ ...emptyDraft, title: '  \t ' });
    await coordinator.flush();

    expect(coordinator.snapshot()).toMatchObject({
      draft: { title: '  \t ' },
      phase: 'clean',
      hasUnsavedChanges: false,
    });
    expect(create).not.toHaveBeenCalled();
    coordinator.dispose();
  });

  it('keeps a trailing space through the first create response and promotion callback', async () => {
    const issued = deferred<NoteDetail>();
    const create = vi.fn().mockReturnValue(issued.promise);
    const onCreated = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: emptyDraft,
      initialNote: null,
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
      onCreated,
    });

    coordinator.edit({ ...emptyDraft, title: 'First' });
    const saving = coordinator.flush();
    await Promise.resolve();
    expect(create).toHaveBeenCalledWith(
      { title: 'First', content: null, tags: [] },
      expect.any(String)
    );
    coordinator.edit({ ...emptyDraft, title: 'First ' });
    expect(coordinator.snapshot().draft.title).toBe('First ');

    issued.resolve(detail(4, 0, { title: 'First', content: null }));
    await saving;

    expect(onCreated).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()).toMatchObject({
      draft: { title: 'First ' },
      phase: 'saved',
      hasUnsavedChanges: false,
    });
    coordinator.dispose();
  });

  it('keeps a trailing space through an update response without sending a second request', async () => {
    const initial: NoteDraft = { title: 'Original', content: null };
    const issued = deferred<NoteDetail>();
    const update = vi.fn().mockReturnValue(issued.promise);
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 2, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit({ ...initial, title: 'First' });
    const saving = coordinator.flush();
    await Promise.resolve();
    expect(update).toHaveBeenCalledOnce();
    coordinator.edit({ ...initial, title: 'First ' });
    expect(coordinator.snapshot().draft.title).toBe('First ');

    issued.resolve(detail(7, 3, { title: 'First', content: null }));
    await saving;

    expect(update).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()).toMatchObject({
      draft: { title: 'First ' },
      phase: 'saved',
      hasUnsavedChanges: false,
    });
    coordinator.dispose();
  });

  it('keeps a trailing space when reconciling a committed update with a lost response', async () => {
    const initial: NoteDraft = { title: 'Original', content: null };
    const issued = deferred<NoteDetail>();
    const update = vi.fn().mockReturnValue(issued.promise);
    const get = vi.fn().mockResolvedValue(detail(7, 3, { title: 'First', content: null }));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 2, initial),
      transport: { create: vi.fn(), update, get },
      onChange: vi.fn(),
    });

    coordinator.edit({ ...initial, title: 'First' });
    const saving = coordinator.flush();
    await Promise.resolve();
    coordinator.edit({ ...initial, title: 'First ' });
    issued.reject(new Error('response lost'));
    await saving;

    expect(get).toHaveBeenCalledWith(7);
    expect(coordinator.snapshot()).toMatchObject({
      draft: { title: 'First ' },
      phase: 'saved',
      hasUnsavedChanges: false,
    });
    coordinator.dispose();
  });

  it('keeps a trailing space when Keep my version finds the normalized title already saved', async () => {
    const initial: NoteDraft = { title: 'Original', content: null };
    const update = vi.fn().mockRejectedValue(conflictError());
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 2, initial),
      transport: {
        create: vi.fn(),
        update,
        get: vi.fn().mockResolvedValue(detail(7, 3, { title: 'First', content: null })),
      },
      onChange: vi.fn(),
    });

    coordinator.edit({ ...initial, title: 'First' });
    await coordinator.flush();
    expect(coordinator.snapshot().phase).toBe('conflict');
    coordinator.edit({ ...initial, title: 'First ' });

    await coordinator.resolveConflict('keep-local');

    expect(update).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()).toMatchObject({
      draft: { title: 'First ' },
      phase: 'saved',
      hasUnsavedChanges: false,
    });
    coordinator.dispose();
  });

  it('restores a trailing-space title from an in-flight save recovery', async () => {
    const initial: NoteDraft = { title: 'Original', content: null };
    const issued = deferred<NoteDetail>();
    const first = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 2, initial),
      transport: { create: vi.fn(), update: vi.fn().mockReturnValue(issued.promise), get: vi.fn() },
      onChange: vi.fn(),
    });

    first.edit({ ...initial, title: 'First' });
    const saving = first.flush();
    await Promise.resolve();
    first.edit({ ...initial, title: 'First ' });
    issued.reject(Object.assign(new Error('expired'), { response: { status: 401 } }));
    await saving;
    const recoveredDraft = first.snapshot().draft;
    const recovery = first.recoverySnapshot();
    first.dispose();

    const resumed = new NoteSaveCoordinator({
      initialDraft: recoveredDraft,
      initialNote: detail(7, 2, initial),
      recovery,
      transport: {
        create: vi.fn(),
        update: vi.fn(),
        get: vi.fn().mockResolvedValue(detail(7, 3, { title: 'First', content: null })),
      },
      onChange: vi.fn(),
    });
    await resumed.resume();

    expect(resumed.snapshot()).toMatchObject({
      draft: { title: 'First ' },
      phase: 'saved',
      hasUnsavedChanges: false,
    });
    resumed.dispose();
  });

  it('serializes image mutations with attachments and locks edits only while the image lane is held', async () => {
    const initial = { title: 'Existing', content: textDocument('Saved') };
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 2, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });
    const fileId = '550e8400-e29b-41d4-a716-446655440000';
    const imageOwner = imageMutationOwner(7, fileId);
    const attachmentOwner = mutationOwner(7, 'f2d4d6bf-c09c-4f54-9f07-54fbe0419412');

    expect(await coordinator.prepareImageMutation(imageOwner)).toEqual({ id: 7, version: 2 });
    expect(coordinator.snapshot()).toMatchObject({
      imageMutationBusy: true,
      attachmentMutationBusy: true,
    });
    expect(await coordinator.prepareAttachmentMutation(attachmentOwner)).toBeNull();

    coordinator.edit({ title: 'Typing during commit', content: textDocument('Changed') });
    expect(coordinator.snapshot().draft).toMatchObject(initial);
    expect(update).not.toHaveBeenCalled();

    coordinator.cancelImageMutation(imageOwner);
    coordinator.edit({ title: 'Typing after commit lane', content: textDocument('Changed') });
    expect(coordinator.snapshot()).toMatchObject({
      imageMutationBusy: false,
      draft: { title: 'Typing after commit lane', content: textDocument('Changed') },
    });
    coordinator.dispose();
  });

  it('accepts only the exact committed image candidate and retains it when a newer server version conflicts', async () => {
    const initial = { title: 'Existing', content: textDocument('Saved') };
    const fileId = '550e8400-e29b-41d4-a716-446655440000';
    const candidate = imageDocument(fileId);
    const owner = imageMutationOwner(7, fileId);
    const get = vi.fn();
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 2, initial),
      transport: { create: vi.fn(), update, get },
      onChange: vi.fn(),
    });

    expect(await coordinator.prepareImageMutation(owner)).toEqual({ id: 7, version: 2 });
    const exact = { ...detail(7, 3, { ...initial, content: candidate }), imageCount: 1 };
    expect(coordinator.completeImageMutation(exact, 3, 2, candidate, owner)).toBe(true);
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      persisted: { id: 7, version: 3 },
      draft: { title: 'Existing', content: candidate },
      imageMutationBusy: false,
    });

    const nextOwner = imageMutationOwner(7, fileId);
    expect(await coordinator.prepareImageMutation(nextOwner)).toEqual({ id: 7, version: 3 });
    const newer = {
      ...detail(7, 5, { title: 'Remote edit', content: textDocument('Remote') }),
      imageCount: 0,
    };
    expect(coordinator.completeImageMutation(newer, 4, 3, candidate, nextOwner)).toBe(false);
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'conflict',
      persisted: { id: 7, version: 5 },
      draft: { title: 'Existing', content: candidate },
      imageMutationConflictNeedsServer: true,
      imageMutationBusy: false,
    });
    await coordinator.resolveConflict('keep-local');
    expect(get).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    coordinator.dispose();
  });

  it('reconciles a readable Note after uncertain delete without acknowledging a changed draft', async () => {
    vi.useFakeTimers();
    const initial = { title: 'Existing', content: null };
    const current = detail(9, 3, initial);
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(9, 2, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    expect(await coordinator.prepareLifecycleMutation()).toEqual({ id: 9, version: 2 });
    coordinator.recoverLifecycleMutation(current);

    expect(coordinator.snapshot()).toMatchObject({
      persisted: { id: 9, version: 3 },
      draft: initial,
      phase: 'saved',
      lifecycleBusy: false,
      hasUnsavedChanges: false,
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(update).not.toHaveBeenCalled();
    coordinator.dispose();
  });

  it('reconciles a readable Note after the editor remounts during recovery', async () => {
    const initial = { title: 'Existing', content: null };
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(9, 2, initial),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });

    expect(coordinator.recoverLifecycleMutation(detail(9, 3, initial))).toBe(true);
    expect(coordinator.snapshot()).toMatchObject({
      persisted: { id: 9, version: 3 },
      phase: 'saved',
      lifecycleBusy: false,
    });
    coordinator.dispose();
  });

  // @covers AC-71.7
  it('keeps a local draft in conflict when the readable Note has changed remotely', async () => {
    const initial = { title: 'Existing', content: null };
    const local = { title: 'Local draft', content: null };
    const remote = detail(9, 3, { title: 'Remote edit', content: null });
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(9, 2, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });

    expect(await coordinator.prepareLifecycleMutation()).toEqual({ id: 9, version: 2 });
    coordinator.edit(local);
    coordinator.recoverLifecycleMutation(remote);

    expect(coordinator.snapshot()).toMatchObject({
      persisted: { id: 9, version: 3 },
      draft: initial,
      phase: 'conflict',
      lifecycleBusy: false,
    });
    expect(update).not.toHaveBeenCalled();
    coordinator.dispose();
  });
  it('exposes Tag validation errors from create responses for a manual retry', async () => {
    const create = vi.fn().mockRejectedValue(
      Object.assign(new Error('invalid'), {
        response: { status: 400, data: { errors: { tags: ['Tag name is too long'] } } },
      })
    );
    const draft = { title: 'Keep this', content: null, tags: [{ name: 'Planning' }] };
    const coordinator = new NoteSaveCoordinator({
      initialDraft: draft,
      initialNote: null,
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit(draft);
    await coordinator.flush();

    expect(coordinator.snapshot()).toMatchObject({
      phase: 'failed',
      draft,
      tagValidationError: 'Tag name is too long',
    });
    expect(create).toHaveBeenCalledOnce();
    coordinator.dispose();
  });

  it('exposes Tag validation errors from update responses and leaves other 400 fields generic', async () => {
    const initial = { title: 'Keep this', content: null, tags: [] as { id: number }[] };
    const draft = { ...initial, tags: [{ id: 42 }] };
    const update = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('invalid tags'), {
          response: { status: 400, data: { errors: { tags: ['Tag no longer exists'] } } },
        })
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('invalid content'), {
          response: { status: 400, data: { errors: { content: ['Invalid content'] } } },
        })
      )
      .mockResolvedValueOnce({
        ...detail(7, 2, { ...draft, title: 'Still here' }),
        tags: [{ id: 42, name: 'Planning' }],
      });
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 1, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit(draft);
    await coordinator.flush();
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'failed',
      draft,
      tagValidationError: 'Tag no longer exists',
    });

    coordinator.edit({ ...draft, title: 'Still here' });
    expect(update).toHaveBeenCalledOnce();
    await coordinator.retry();
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'failed',
      tagValidationError: null,
    });
    expect(update).toHaveBeenCalledTimes(2);

    await coordinator.retry();
    expect(coordinator.snapshot()).toMatchObject({ phase: 'saved', tagValidationError: null });
    expect(update).toHaveBeenCalledTimes(3);
    coordinator.dispose();
  });

  it('uses safe copy when a Tag validation response has no usable field message', async () => {
    const create = vi.fn().mockRejectedValue(
      Object.assign(new Error('invalid'), {
        response: { status: 400, data: { errors: { tags: [42] } } },
      })
    );
    const draft = { title: 'Keep this', content: null, tags: [{ name: 'Planning' }] };
    const coordinator = new NoteSaveCoordinator({
      initialDraft: draft,
      initialNote: null,
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit(draft);
    await coordinator.flush();

    expect(coordinator.snapshot().tagValidationError).toBe(
      'Some selected tags could not be saved. Review your tags and try again.'
    );
    coordinator.dispose();
  });

  it('matches a name selection only to one canonical server Tag', () => {
    const selected: NoteDraft = {
      title: 'Existing',
      content: null,
      tags: [{ name: ' Planning ' }],
    };
    const canonical = {
      ...detail(7, 2, selected),
      tags: [{ id: 42, name: 'Planning' }],
    };
    const missing = { ...canonical, tags: [] };
    const ambiguous = {
      ...canonical,
      tags: [
        { id: 42, name: 'Planning' },
        { id: 43, name: 'planning' },
      ],
    };

    expect(noteDraftMatchesNote(selected, canonical)).toBe(true);
    expect(noteDraftMatchesNote(selected, missing)).toBe(false);
    expect(noteDraftMatchesNote(selected, ambiguous)).toBe(false);
  });

  it('does not create a Note for an untouched new draft', async () => {
    const create = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: emptyDraft,
      initialNote: null,
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 900,
    });

    await coordinator.flush();

    expect(create).not.toHaveBeenCalled();
    expect(coordinator.snapshot().hasUnsavedChanges).toBe(false);
    coordinator.dispose();
  });

  it('waits through a restarted check after the first waiter resolves', async () => {
    const firstWait = deferred<boolean>();
    const restartedWait = deferred<boolean>();
    let confirmed = false;
    let waitCount = 0;
    const phases: string[] = [];
    const create = vi.fn().mockResolvedValue(detail(31, 1, { title: 'Held draft', content: null }));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: emptyDraft,
      initialNote: null,
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: (snapshot) => phases.push(snapshot.phase),
      waitForSessionConfirmation: () => {
        waitCount += 1;
        return waitCount === 1 ? firstWait.promise : restartedWait.promise;
      },
      isCurrentSessionConfirmed: () => confirmed,
    });

    coordinator.edit({ title: 'Held draft', content: null });
    const flush = coordinator.flush();
    await Promise.resolve();
    expect(waitCount).toBe(1);
    expect(create).not.toHaveBeenCalled();

    confirmed = true;
    firstWait.resolve(true);
    confirmed = false;
    await Promise.resolve();

    expect(waitCount).toBe(2);
    expect(phases).not.toContain('paused');
    expect(create).not.toHaveBeenCalled();

    confirmed = true;
    restartedWait.resolve(true);
    await flush;

    expect(create).toHaveBeenCalledOnce();
    expect(coordinator.snapshot().phase).toBe('saved');
    expect(phases).not.toContain('paused');
    coordinator.dispose();
  });

  it('keeps a tag-only new draft staged without treating it as a save or creating a Note', async () => {
    const create = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: emptyDraft,
      initialNote: null,
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit({ ...emptyDraft, tags: [{ name: 'Planning' }] });
    expect(coordinator.snapshot()).toMatchObject({
      hasTagOnlyDraft: true,
      hasUnsavedChanges: false,
    });
    await coordinator.flush();

    expect(create).not.toHaveBeenCalled();
    expect(coordinator.snapshot()).toMatchObject({ phase: 'clean', hasTagOnlyDraft: true });
    coordinator.dispose();
  });

  it('reports an issued write separately from unsent debounce work', async () => {
    const initial = { title: 'Existing', content: null };
    const edited = { title: 'Changed', content: null };
    const pending = deferred<NoteDetail>();
    const update = vi.fn().mockReturnValue(pending.promise);
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 2, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit(edited);
    expect(coordinator.snapshot()).toMatchObject({ writeInFlight: false, outcomeUncertain: false });
    const saving = coordinator.flush();
    await Promise.resolve();
    expect(coordinator.snapshot()).toMatchObject({ writeInFlight: true, outcomeUncertain: false });

    pending.resolve(detail(7, 3, edited));
    await saving;
    expect(coordinator.snapshot()).toMatchObject({ writeInFlight: false, outcomeUncertain: false });
    coordinator.dispose();
  });

  it('holds queued changes while a navigation decision is open and resumes them on release', async () => {
    vi.useFakeTimers();
    const update = vi.fn().mockResolvedValue(detail(7, 3, { title: 'Changed', content: null }));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Existing', content: null },
      initialNote: detail(7, 2, { title: 'Existing', content: null }),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 900,
    });

    coordinator.edit({ title: 'Changed', content: null });
    coordinator.holdQueuedWritesForNavigation();
    await vi.advanceTimersByTimeAsync(1800);
    expect(update).not.toHaveBeenCalled();

    coordinator.releaseQueuedWritesForNavigation();
    await vi.advanceTimersByTimeAsync(899);
    expect(update).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(update).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      persisted: { id: 7, version: 3 },
    });
    coordinator.dispose();
  });

  it('processes an issued acknowledgement while holding and does not dispatch edits queued during the hold', async () => {
    vi.useFakeTimers();
    const firstDraft = { title: 'First change', content: null };
    const secondDraft = { title: 'Second change', content: null };
    const issued = deferred<NoteDetail>();
    const update = vi
      .fn()
      .mockReturnValueOnce(issued.promise)
      .mockResolvedValueOnce(detail(7, 4, secondDraft));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Existing', content: null },
      initialNote: detail(7, 2, { title: 'Existing', content: null }),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 900,
    });

    coordinator.edit(firstDraft);
    const saving = coordinator.flush();
    await Promise.resolve();
    expect(update).toHaveBeenCalledOnce();

    coordinator.holdQueuedWritesForNavigation();
    coordinator.edit(secondDraft);
    await vi.advanceTimersByTimeAsync(1800);
    issued.resolve(detail(7, 3, firstDraft));
    await saving;

    expect(update).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()).toMatchObject({
      draft: secondDraft,
      persisted: { id: 7, version: 3 },
      phase: 'dirty',
      writeInFlight: false,
    });

    coordinator.releaseQueuedWritesForNavigation();
    await vi.advanceTimersByTimeAsync(900);
    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenLastCalledWith(7, {
      expectedVersion: 3,
      title: 'Second change',
      content: null,
      tags: [],
    });
    coordinator.dispose();
  });

  // @covers AC-71.9
  it('marks a restored frozen create uncertain and replays its exact key and body before newer edits', async () => {
    vi.useFakeTimers();
    const originalDraft = { title: 'Original title', content: null };
    const newerDraft = { title: 'Edited after recovery', content: textDocument('Newer body') };
    const originalBody = { title: 'Original title', content: null, tags: [] };
    const originalKey = 'original-create-key';
    const create = vi.fn().mockResolvedValue(detail(501, 0, originalDraft));
    const update = vi.fn().mockResolvedValue(detail(501, 1, newerDraft));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: originalDraft,
      initialNote: null,
      recovery: { frozenCreateRequest: { body: originalBody, key: originalKey } },
      transport: { create, update, get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 900,
    });

    expect(coordinator.snapshot()).toMatchObject({ outcomeUncertain: true, persisted: null });
    coordinator.edit(newerDraft);
    await vi.advanceTimersByTimeAsync(900);

    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith(originalBody, originalKey);
    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(501, {
      expectedVersion: 0,
      title: newerDraft.title,
      content: newerDraft.content,
      tags: [],
    });
    expect(coordinator.snapshot()).toMatchObject({
      draft: newerDraft,
      phase: 'saved',
      outcomeUncertain: false,
      persisted: { id: 501, version: 1 },
    });
    coordinator.dispose();
  });

  // @covers AC-71.9
  it('does not replay an uncertain frozen create when the live owner gate rejects dispatch', async () => {
    const create = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original title', content: null },
      initialNote: null,
      recovery: {
        frozenCreateRequest: {
          body: { title: 'Original title', content: null, tags: [] },
          key: 'original-create-key',
        },
      },
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
      canDispatch: () => false,
    });

    await coordinator.flush();

    expect(create).not.toHaveBeenCalled();
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'paused',
      outcomeUncertain: true,
      persisted: null,
    });
    coordinator.dispose();
  });

  // @covers AC-71.9
  it('reconciles a previously issued PATCH after same-owner recovery', async () => {
    const original = { title: 'Existing', content: null };
    const local = { title: 'Existing', content: textDocument('In flight') };
    const dispatched = deferred<NoteDetail>();
    const first = new NoteSaveCoordinator({
      initialDraft: original,
      initialNote: detail(7, 2, original),
      transport: {
        create: vi.fn(),
        update: vi.fn().mockReturnValue(dispatched.promise),
        get: vi.fn(),
      },
      onChange: vi.fn(),
    });
    first.edit(local);
    const saving = first.flush();
    await Promise.resolve();
    dispatched.reject(Object.assign(new Error('expired'), { response: { status: 401 } }));
    await saving;
    const recovery = first.recoverySnapshot();
    expect(recovery.frozenUpdateRequest).toMatchObject({
      id: 7,
      body: { expectedVersion: 2 },
      draft: local,
    });
    first.dispose();

    const committed = detail(7, 3, local);
    const get = vi.fn().mockResolvedValue(committed);
    const update = vi.fn();
    const resumed = new NoteSaveCoordinator({
      initialDraft: local,
      initialNote: committed,
      recovery,
      transport: { create: vi.fn(), update, get },
      onChange: vi.fn(),
    });
    await resumed.resume();

    expect(get).toHaveBeenCalledWith(7);
    expect(update).not.toHaveBeenCalled();
    expect(resumed.snapshot()).toMatchObject({ phase: 'saved', persisted: { id: 7, version: 3 } });
    resumed.dispose();
  });

  it('does not dispatch a save when the live session is no longer authorized', async () => {
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Old', content: null },
      initialNote: detail(7, 2, { title: 'Old', content: null }),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
      canDispatch: () => false,
    });
    coordinator.edit({ title: 'Changed', content: null });
    await coordinator.flush();

    expect(update).not.toHaveBeenCalled();
    expect(coordinator.snapshot()).toMatchObject({ phase: 'paused', hasUnsavedChanges: true });
    coordinator.dispose();
  });

  it('requires an explicit conflict choice when recovery finds a different server write', async () => {
    const local = { title: 'Local pending', content: textDocument('Mine') };
    const remote = { title: 'Remote', content: textDocument('Theirs') };
    const frozenUpdateRequest = {
      id: 7,
      body: { expectedVersion: 2, title: 'Local pending', content: local.content, tags: [] },
      draft: local,
      revision: 1,
    };
    const coordinator = new NoteSaveCoordinator({
      initialDraft: local,
      initialNote: detail(7, 3, remote),
      recovery: {
        persistedVersion: { id: 7, version: 2 },
        frozenUpdateRequest,
      },
      transport: {
        create: vi.fn(),
        update: vi.fn(),
        get: vi.fn().mockResolvedValue(detail(7, 3, remote)),
      },
      onChange: vi.fn(),
    });
    await coordinator.resume();

    expect(coordinator.snapshot()).toMatchObject({ draft: local, phase: 'conflict' });
    coordinator.dispose();
  });

  it('creates meaningful content after the idle debounce', async () => {
    vi.useFakeTimers();
    const create = vi.fn().mockResolvedValue(detail(4, 0, { title: 'First note', content: null }));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: emptyDraft,
      initialNote: null,
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 900,
    });

    coordinator.edit({ title: 'First note', content: null });
    await vi.advanceTimersByTimeAsync(899);
    expect(create).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0]).toEqual({ title: 'First note', content: null, tags: [] });
    expect(create.mock.calls[0]?.[1]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
    expect(coordinator.snapshot().phase).toBe('saved');
    coordinator.dispose();
  });

  it('uses canonical Tags from a successful create without issuing a redundant PATCH', async () => {
    const draft: NoteDraft = {
      title: 'First note',
      content: null,
      tags: [{ name: 'Planning' }],
    };
    const created = {
      ...detail(4, 0, draft),
      tags: [{ id: 42, name: 'Planning' }],
    };
    const create = vi.fn().mockResolvedValue(created);
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: emptyDraft,
      initialNote: null,
      transport: { create, update, get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit(draft);
    await coordinator.flush();

    expect(create).toHaveBeenCalledWith(
      { title: 'First note', content: null, tags: [{ name: 'Planning' }] },
      expect.any(String)
    );
    expect(update).not.toHaveBeenCalled();
    expect(coordinator.snapshot()).toMatchObject({ phase: 'saved', hasUnsavedChanges: false });
    expect(coordinator.snapshot().draft.tags).toEqual([{ id: 42 }]);
    expect(coordinator.snapshot().knownTags).toEqual([{ id: 42, name: 'Planning' }]);
    coordinator.dispose();
  });

  it('loads canonical Tag labels from the latest Note during conflict resolution', async () => {
    const initial = { title: 'Local', content: null, tags: [{ id: 42 }] };
    const original = { ...detail(7, 1, initial), tags: [] };
    const latest = {
      ...detail(7, 2, { ...initial, title: 'Remote' }),
      tags: [{ id: 42, name: 'Planning' }],
    };
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: original,
      recovery: { persistedVersion: { id: 7, version: 0 } },
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn().mockResolvedValue(latest) },
      onChange: vi.fn(),
    });

    expect(coordinator.snapshot().phase).toBe('conflict');
    await coordinator.resolveConflict('load-server');

    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      draft: { tags: [{ id: 42 }] },
      knownTags: [{ id: 42, name: 'Planning' }],
    });
    coordinator.dispose();
  });

  it('publishes the acknowledged archived Note after Load latest conflict resolution', async () => {
    const initial = { title: 'Stale local', content: null, tags: [] };
    const original = { ...detail(7, 1, initial), archivedAt: null };
    const latest = {
      ...detail(7, 2, { title: 'Remote', content: null, tags: [] }),
      archivedAt: '2026-11-21T11:00:00Z',
    };
    const onServerReconciled = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Old draft', content: null },
      initialNote: original,
      recovery: { persistedVersion: { id: 7, version: 0 } },
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn().mockResolvedValue(latest) },
      onChange: vi.fn(),
      onServerReconciled,
    });

    await coordinator.resolveConflict('load-server');

    expect(onServerReconciled).toHaveBeenCalledWith(latest);
    expect(coordinator.snapshot()).toMatchObject({ phase: 'saved', draft: { title: 'Remote' } });
    coordinator.dispose();
  });

  it('publishes the confirmed server archive fact after Keep my version without replacing the draft', async () => {
    const initial = { title: 'Keep my title', content: null, tags: [] };
    const original = {
      ...detail(7, 1, { title: 'Original', content: null, tags: [] }),
      archivedAt: null,
    };
    const latest = {
      ...detail(7, 2, { title: 'Remote', content: null, tags: [] }),
      archivedAt: '2026-11-21T11:00:00Z',
    };
    const local = initial;
    const updated = { ...detail(7, 3, local), archivedAt: latest.archivedAt };
    const onServerReconciled = vi.fn();
    const update = vi.fn().mockResolvedValue(updated);
    const coordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Old draft', content: null },
      initialNote: original,
      recovery: { persistedVersion: { id: 7, version: 0 } },
      transport: { create: vi.fn(), update, get: vi.fn().mockResolvedValue(latest) },
      onChange: vi.fn(),
      onServerReconciled,
    });
    coordinator.edit(local);
    await coordinator.resolveConflict('keep-local');

    expect(onServerReconciled).toHaveBeenCalledWith(latest);
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      draft: { title: 'Keep my title' },
    });
    expect(update).toHaveBeenCalledWith(7, expect.objectContaining({ expectedVersion: 2 }));
    coordinator.dispose();
  });

  it('serializes edits made during creation into one versioned update without replacing the draft', async () => {
    vi.useFakeTimers();
    const createRequest = deferred<NoteDetail>();
    const create = vi.fn(() => createRequest.promise);
    const update = vi
      .fn()
      .mockResolvedValue(
        detail(4, 1, { title: 'First note', content: textDocument('Latest body') })
      );
    const coordinator = new NoteSaveCoordinator({
      initialDraft: emptyDraft,
      initialNote: null,
      transport: { create, update, get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    coordinator.edit({ title: 'First note', content: null });
    await vi.advanceTimersByTimeAsync(10);
    expect(create).toHaveBeenCalledOnce();

    const latest = { title: 'First note', content: textDocument('Latest body') };
    coordinator.edit(latest);
    await vi.advanceTimersByTimeAsync(10);
    expect(update).not.toHaveBeenCalled();

    createRequest.resolve(detail(4, 0, { title: 'First note', content: null }));
    await vi.advanceTimersByTimeAsync(0);

    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(4, {
      expectedVersion: 0,
      title: 'First note',
      content: latest.content,
      tags: [],
    });
    expect(coordinator.snapshot().draft).toEqual({ ...latest, tags: [] });
    expect(coordinator.snapshot().phase).toBe('saved');
    coordinator.dispose();
  });

  it('reconciles a committed update whose response was lost', async () => {
    vi.useFakeTimers();
    const saved = { title: 'Existing', content: textDocument('Committed') };
    const current = detail(7, 3, { title: 'Existing', content: null });
    const update = vi.fn().mockRejectedValue(new Error('response lost'));
    const get = vi.fn().mockResolvedValue(detail(7, 4, saved));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Existing', content: null },
      initialNote: current,
      transport: { create: vi.fn(), update, get },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    coordinator.edit(saved);
    await vi.advanceTimersByTimeAsync(10);

    expect(update).toHaveBeenCalledWith(7, {
      expectedVersion: 3,
      title: 'Existing',
      content: saved.content,
      tags: [],
    });
    expect(get).toHaveBeenCalledWith(7);
    expect(coordinator.snapshot()).toMatchObject({
      persisted: { id: 7, version: 4 },
      phase: 'saved',
      hasUnsavedChanges: false,
    });
    coordinator.dispose();
  });

  it('reconciles a lost name-tag PATCH response against its canonical server Tag', async () => {
    vi.useFakeTimers();
    const initial: NoteDraft = { title: 'Existing', content: null, tags: [] };
    const selected: NoteDraft = {
      ...initial,
      tags: [{ name: 'Planning' }],
    };
    const saved = {
      ...detail(7, 2, selected),
      tags: [{ id: 42, name: 'Planning' }],
    };
    const update = vi.fn().mockRejectedValue(new Error('response lost'));
    const get = vi.fn().mockResolvedValue(saved);
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 1, initial),
      transport: { create: vi.fn(), update, get },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    coordinator.edit(selected);
    await vi.advanceTimersByTimeAsync(10);

    expect(update).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledWith(7);
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      persisted: { id: 7, version: 2 },
      hasUnsavedChanges: false,
    });
    expect(coordinator.snapshot().draft.tags).toEqual([{ id: 42 }]);
    await vi.advanceTimersByTimeAsync(100);
    expect(update).toHaveBeenCalledOnce();
    coordinator.dispose();
  });

  it('reconciles a frozen name-tag PATCH after same-owner recovery', async () => {
    const local: NoteDraft = {
      title: 'Existing',
      content: null,
      tags: [{ name: 'Planning' }],
    };
    const committed = {
      ...detail(7, 3, local),
      tags: [{ id: 42, name: 'Planning' }],
    };
    const recovery = {
      persistedVersion: { id: 7, version: 2 },
      frozenUpdateRequest: {
        id: 7,
        body: {
          expectedVersion: 2,
          title: 'Existing',
          content: null,
          tags: [{ name: 'Planning' }],
        },
        draft: local,
        revision: 1,
      },
    };
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: local,
      initialNote: committed,
      recovery,
      transport: { create: vi.fn(), update, get: vi.fn().mockResolvedValue(committed) },
      onChange: vi.fn(),
    });

    await coordinator.resume();

    expect(update).not.toHaveBeenCalled();
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      persisted: { id: 7, version: 3 },
    });
    expect(coordinator.snapshot().draft.tags).toEqual([{ id: 42 }]);
    coordinator.dispose();
  });

  it('keeps canonically equivalent recovered Tags saved without a PATCH', async () => {
    vi.useFakeTimers();
    const recovered: NoteDraft = {
      title: 'Existing',
      content: textDocument('Saved body'),
      tags: [{ name: 'Planning' }],
    };
    const saved = {
      ...detail(7, 3, recovered),
      tags: [{ id: 42, name: 'Planning' }],
    };
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: recovered,
      initialNote: saved,
      recovery: { persistedVersion: { id: 7, version: 2 } },
      transport: { create: vi.fn(), update, get: vi.fn().mockResolvedValue(saved) },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      hasUnsavedChanges: false,
      draft: { tags: [{ id: 42 }] },
    });
    await coordinator.resume();
    await vi.advanceTimersByTimeAsync(20);

    expect(update).not.toHaveBeenCalled();
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      hasUnsavedChanges: false,
      draft: { tags: [{ id: 42 }] },
    });
    coordinator.dispose();
  });

  it('preserves additional recovered Tag edits after canonicalizing persisted Tags', async () => {
    vi.useFakeTimers();
    const original = { title: 'Existing', content: textDocument('Saved body') };
    const recovered: NoteDraft = {
      title: 'Existing',
      content: textDocument('Edited body'),
      tags: [{ name: 'Planning' }, { name: 'Later' }],
    };
    const saved = {
      ...detail(7, 3, original),
      tags: [{ id: 42, name: 'Planning' }],
    };
    const updated = {
      ...detail(7, 4, recovered),
      tags: [
        { id: 42, name: 'Planning' },
        { id: 43, name: 'Later' },
      ],
    };
    const update = vi.fn().mockResolvedValue(updated);
    const coordinator = new NoteSaveCoordinator({
      initialDraft: recovered,
      initialNote: saved,
      recovery: { persistedVersion: { id: 7, version: 3 } },
      transport: { create: vi.fn(), update, get: vi.fn().mockResolvedValue(saved) },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    expect(coordinator.snapshot()).toMatchObject({
      phase: 'dirty',
      draft: { content: recovered.content, tags: [{ id: 42 }, { name: 'Later' }] },
    });
    await coordinator.resume();
    await vi.advanceTimersByTimeAsync(10);

    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(7, {
      expectedVersion: 3,
      title: 'Existing',
      content: recovered.content,
      tags: [{ id: 42 }, { name: 'Later' }],
    });
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      persisted: { id: 7, version: 4 },
      hasUnsavedChanges: false,
      draft: { content: recovered.content, tags: [{ id: 42 }, { id: 43 }] },
    });
    coordinator.dispose();
  });

  it('keeps canonical-equivalent Tag selections while resolving a real content conflict', async () => {
    const local: NoteDraft = {
      title: 'Local title',
      content: null,
      tags: [{ name: 'Planning' }],
    };
    const latest = {
      ...detail(7, 3, { ...local, title: 'Remote title' }),
      tags: [{ id: 42, name: 'Planning' }],
    };
    const update = vi.fn().mockResolvedValue({
      ...detail(7, 4, local),
      tags: [{ id: 42, name: 'Planning' }],
    });
    const coordinator = new NoteSaveCoordinator({
      initialDraft: local,
      initialNote: latest,
      recovery: { persistedVersion: { id: 7, version: 2 } },
      transport: { create: vi.fn(), update, get: vi.fn().mockResolvedValue(latest) },
      onChange: vi.fn(),
    });

    expect(coordinator.snapshot().phase).toBe('conflict');
    await coordinator.resolveConflict('keep-local');

    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(7, {
      expectedVersion: 3,
      title: 'Local title',
      content: null,
      tags: [{ id: 42 }],
    });
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      persisted: { id: 7, version: 4 },
      hasUnsavedChanges: false,
    });
    expect(coordinator.snapshot().draft.tags).toEqual([{ id: 42 }]);
    coordinator.dispose();
  });

  it('collapses rapid edits and sends the newest nullable title with the confirmed version', async () => {
    vi.useFakeTimers();
    const initial: NoteDraft = { title: 'Existing', content: null };
    const update = vi.fn().mockResolvedValue(detail(7, 6, { title: '', content: null }));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 5, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 20,
    });

    coordinator.edit({ title: 'Intermediate', content: null });
    await vi.advanceTimersByTimeAsync(10);
    coordinator.edit({ title: '', content: null });
    await vi.advanceTimersByTimeAsync(20);

    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(7, {
      expectedVersion: 5,
      title: null,
      content: null,
      tags: [],
    });
    expect(coordinator.snapshot()).toMatchObject({
      persisted: { id: 7, version: 6 },
      phase: 'saved',
    });
    coordinator.dispose();
  });

  // @covers AC-71.3, AC-79.2
  it('keeps an unchanged-version update retryable without retrying automatically', async () => {
    vi.useFakeTimers();
    const initial: NoteDraft = { title: 'Existing', content: null };
    const changed: NoteDraft = { title: 'Existing', content: textDocument('Draft') };
    const update = vi
      .fn()
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValueOnce(detail(7, 2, changed));
    const get = vi.fn().mockResolvedValue(detail(7, 1, initial));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 1, initial),
      transport: { create: vi.fn(), update, get },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    coordinator.edit(changed);
    await vi.advanceTimersByTimeAsync(10);
    expect(coordinator.snapshot().phase).toBe('failed');
    expect(update).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(100);
    expect(update).toHaveBeenCalledOnce();
    await coordinator.retry();

    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1]).toEqual(update.mock.calls[0]);
    expect(coordinator.snapshot()).toMatchObject({
      persisted: { id: 7, version: 2 },
      phase: 'saved',
    });
    coordinator.dispose();
  });

  it('does not send a no-op update for an existing note', async () => {
    const initial: NoteDraft = { title: 'Existing', content: null };
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 1, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit({ title: ' Existing ', content: null });
    await coordinator.flush();

    expect(update).not.toHaveBeenCalled();
    expect(coordinator.snapshot().phase).toBe('saved');
    coordinator.dispose();
  });

  // @covers AC-71.3
  it('reuses the frozen idempotency key and body when retrying a failed create', async () => {
    vi.useFakeTimers();
    const first = { title: 'First', content: null };
    const latest = { title: 'First', content: textDocument('Later edit') };
    const create = vi
      .fn()
      .mockRejectedValueOnce(new Error('unknown create outcome'))
      .mockResolvedValueOnce(detail(8, 0, first));
    const update = vi.fn().mockResolvedValue(detail(8, 1, latest));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: emptyDraft,
      initialNote: null,
      transport: { create, update, get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    coordinator.edit(first);
    await vi.advanceTimersByTimeAsync(10);
    expect(coordinator.snapshot().phase).toBe('failed');
    coordinator.edit(latest);
    await vi.advanceTimersByTimeAsync(100);
    expect(create).toHaveBeenCalledOnce();
    await coordinator.retry();

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    expect(update).toHaveBeenCalledWith(8, {
      expectedVersion: 0,
      title: 'First',
      content: latest.content,
      tags: [],
    });
    expect(coordinator.snapshot().phase).toBe('saved');
    coordinator.dispose();
  });

  // @covers AC-71.5
  it('serializes a newer edit after an in-flight update using its returned version', async () => {
    vi.useFakeTimers();
    const initial = { title: 'Existing', content: null };
    const first = { title: 'Existing', content: textDocument('First change') };
    const latest = { title: 'Existing', content: textDocument('Latest change') };
    const firstRequest = deferred<NoteDetail>();
    const update = vi
      .fn()
      .mockReturnValueOnce(firstRequest.promise)
      .mockResolvedValueOnce(detail(7, 3, latest));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 1, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    coordinator.edit(first);
    await vi.advanceTimersByTimeAsync(10);
    expect(update).toHaveBeenCalledOnce();
    coordinator.edit(latest);
    await vi.advanceTimersByTimeAsync(10);
    expect(update).toHaveBeenCalledOnce();

    firstRequest.resolve(detail(7, 2, first));
    await vi.advanceTimersByTimeAsync(10);

    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1]).toEqual([
      7,
      { expectedVersion: 2, title: 'Existing', content: latest.content, tags: [] },
    ]);
    expect(coordinator.snapshot()).toMatchObject({
      draft: latest,
      persisted: { id: 7, version: 3 },
      phase: 'saved',
    });
    coordinator.dispose();
  });

  it('preserves newer Tag edits and sends one canonical versioned PATCH after acknowledgement', async () => {
    vi.useFakeTimers();
    const initial: NoteDraft = { title: 'Existing', content: null, tags: [] };
    const first: NoteDraft = { ...initial, tags: [{ name: 'Planning' }] };
    const latest: NoteDraft = {
      title: 'Edited while saving',
      content: null,
      tags: [{ name: 'Planning' }, { name: 'Later' }],
    };
    const issued = deferred<NoteDetail>();
    const update = vi
      .fn()
      .mockReturnValueOnce(issued.promise)
      .mockResolvedValueOnce({
        ...detail(7, 3, latest),
        tags: [
          { id: 42, name: 'Planning' },
          { id: 43, name: 'Later' },
        ],
      });
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(7, 1, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    coordinator.edit(first);
    await vi.advanceTimersByTimeAsync(10);
    expect(update).toHaveBeenCalledOnce();
    coordinator.edit(latest);
    issued.resolve({ ...detail(7, 2, first), tags: [{ id: 42, name: 'Planning' }] });
    await vi.advanceTimersByTimeAsync(10);

    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1]).toEqual([
      7,
      {
        expectedVersion: 2,
        title: 'Edited while saving',
        content: null,
        tags: [{ id: 42 }, { name: 'Later' }],
      },
    ]);
    expect(coordinator.snapshot()).toMatchObject({
      draft: { title: 'Edited while saving', tags: [{ id: 42 }, { id: 43 }] },
      phase: 'saved',
      persisted: { id: 7, version: 3 },
    });
    coordinator.dispose();
  });

  // @covers AC-71.7
  it('pauses autosave after 409 and keeps edits made while conflicted local', async () => {
    vi.useFakeTimers();
    const initial = { title: 'Existing', content: null };
    const first = { title: 'Existing', content: textDocument('First draft') };
    const latest = { title: 'Existing', content: textDocument('Latest draft') };
    const update = vi.fn().mockRejectedValue(conflictError());
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(9, 2, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    coordinator.edit(first);
    await vi.advanceTimersByTimeAsync(10);
    expect(coordinator.snapshot().phase).toBe('conflict');
    coordinator.edit(latest);
    await vi.advanceTimersByTimeAsync(100);

    expect(update).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()).toMatchObject({ draft: latest, phase: 'conflict' });
    coordinator.dispose();
  });

  it('keeps the newest local version against a fresh server version after confirmation', async () => {
    vi.useFakeTimers();
    const initial = { title: 'Existing', content: null };
    const first = { title: 'Existing', content: textDocument('First draft') };
    const latest = { title: 'Existing', content: textDocument('Latest draft') };
    const update = vi
      .fn()
      .mockRejectedValueOnce(conflictError())
      .mockResolvedValueOnce(detail(9, 4, latest));
    const get = vi.fn().mockResolvedValue(detail(9, 3, { title: 'Server edit', content: null }));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(9, 2, initial),
      transport: { create: vi.fn(), update, get },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    coordinator.edit(first);
    await vi.advanceTimersByTimeAsync(10);
    coordinator.edit(latest);
    await coordinator.resolveConflict('keep-local');

    expect(get).toHaveBeenCalledWith(9);
    expect(update).toHaveBeenLastCalledWith(9, {
      expectedVersion: 3,
      title: 'Existing',
      content: latest.content,
      tags: [],
    });
    expect(coordinator.snapshot()).toMatchObject({
      draft: latest,
      persisted: { id: 9, version: 4 },
      phase: 'saved',
    });
    coordinator.dispose();
  });

  it('loads the server version only after a successful explicit resolution', async () => {
    const local = { title: 'Local', content: textDocument('Unsaved') };
    const server = { title: 'Server', content: textDocument('Current') };
    const get = vi.fn().mockResolvedValue(detail(9, 6, server));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: local,
      initialNote: detail(9, 5, { title: 'Old', content: null }),
      transport: { create: vi.fn(), update: vi.fn().mockRejectedValue(conflictError()), get },
      onChange: vi.fn(),
    });
    coordinator.edit(local);
    await coordinator.flush();
    expect(coordinator.snapshot().phase).toBe('conflict');

    await coordinator.resolveConflict('load-server');

    expect(get).toHaveBeenCalledWith(9);
    expect(coordinator.snapshot()).toMatchObject({
      draft: server,
      persisted: { id: 9, version: 6 },
      phase: 'saved',
      hasUnsavedChanges: false,
      replacementRevision: 1,
    });
    coordinator.dispose();
  });

  it('preserves the local draft when the confirmed server reload fails', async () => {
    const local = { title: 'Local', content: textDocument('Unsaved') };
    const get = vi.fn().mockRejectedValue(new Error('unavailable'));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: local,
      initialNote: detail(9, 5, { title: 'Old', content: null }),
      transport: { create: vi.fn(), update: vi.fn().mockRejectedValue(conflictError()), get },
      onChange: vi.fn(),
    });
    coordinator.edit(local);
    await coordinator.flush();

    await coordinator.resolveConflict('load-server');

    expect(coordinator.snapshot()).toMatchObject({ draft: local, phase: 'conflict' });
    coordinator.dispose();
  });

  // @covers AC-71.7
  it('keeps edits made during confirmed Load latest and remains in conflict', async () => {
    const old = { title: 'Old', content: null };
    const firstLocal = { title: 'First local', content: textDocument('Local') };
    const laterLocal = { title: 'Later local', content: textDocument('Typed while loading') };
    const getPending = deferred<NoteDetail>();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: old,
      initialNote: detail(9, 5, old),
      transport: {
        create: vi.fn(),
        update: vi.fn().mockRejectedValue(conflictError()),
        get: vi.fn().mockReturnValue(getPending.promise),
      },
      onChange: vi.fn(),
    });
    coordinator.edit(firstLocal);
    await coordinator.flush();
    const resolution = coordinator.resolveConflict('load-server');
    coordinator.edit(laterLocal);
    getPending.resolve(detail(9, 6, { title: 'Server', content: null }));
    await resolution;

    expect(coordinator.snapshot()).toMatchObject({
      draft: laterLocal,
      phase: 'conflict',
      replacementRevision: 0,
    });
    coordinator.dispose();
  });

  // @covers AC-71.7
  it('keeps the draft and returns to conflict after a repeated Keep my version conflict', async () => {
    vi.useFakeTimers();
    const initial = { title: 'Existing', content: null };
    const local = { title: 'Existing', content: textDocument('Keep this draft') };
    const update = vi.fn().mockRejectedValue(conflictError());
    const get = vi.fn().mockResolvedValue(detail(9, 6, { title: 'Other version', content: null }));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(9, 5, initial),
      transport: { create: vi.fn(), update, get },
      onChange: vi.fn(),
      debounceMs: 10,
    });

    coordinator.edit(local);
    await vi.advanceTimersByTimeAsync(10);
    await coordinator.resolveConflict('keep-local');

    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenLastCalledWith(9, {
      expectedVersion: 6,
      title: 'Existing',
      content: local.content,
      tags: [],
    });
    expect(coordinator.snapshot()).toMatchObject({ draft: local, phase: 'conflict' });
    coordinator.dispose();
  });

  it('serializes tag edits during create into one PATCH and preserves a revert to the created baseline', async () => {
    const first = { title: 'Tagged note', content: null, tags: [{ name: 'Planning' }] };
    const changed = { ...first, tags: [{ id: 8 }, { name: 'Urgent' }] };
    const createResponse = deferred<NoteDetail>();
    const create = vi.fn().mockReturnValue(createResponse.promise);
    const update = vi
      .fn()
      .mockImplementation(async (_id, body) => detail(88, 1, { ...first, tags: body.tags }));
    const coordinator = new NoteSaveCoordinator({
      initialDraft: first,
      initialNote: null,
      transport: { create, update, get: vi.fn() },
      onChange: vi.fn(),
    });

    const saving = coordinator.flush();
    await Promise.resolve();
    expect(create).toHaveBeenCalledWith(
      { title: 'Tagged note', content: null, tags: [{ name: 'Planning' }] },
      expect.any(String)
    );
    coordinator.edit(changed);
    coordinator.edit(first);
    createResponse.resolve({ ...detail(88, 0, first), tags: [{ id: 3, name: 'Planning' }] });
    await saving;

    expect(update).not.toHaveBeenCalled();
    expect(coordinator.snapshot()).toMatchObject({
      draft: { ...first, tags: [{ id: 3 }] },
      phase: 'saved',
    });
    coordinator.dispose();
  });

  it('creates a single follow-up PATCH when tags change while POST is in flight', async () => {
    vi.useFakeTimers();
    const original = { title: 'Tagged note', content: null, tags: [{ name: 'Planning' }] };
    const edited = { ...original, tags: [{ id: 8 }, { name: 'Urgent' }] };
    const createResponse = deferred<NoteDetail>();
    const create = vi.fn().mockReturnValue(createResponse.promise);
    const update = vi.fn().mockResolvedValue({
      ...detail(89, 1, edited),
      tags: [
        { id: 8, name: 'Planning' },
        { id: 9, name: 'Urgent' },
      ],
    });
    const coordinator = new NoteSaveCoordinator({
      initialDraft: original,
      initialNote: null,
      transport: { create, update, get: vi.fn() },
      onChange: vi.fn(),
    });

    const saving = coordinator.flush();
    await Promise.resolve();
    coordinator.edit(edited);
    createResponse.resolve({ ...detail(89, 0, original), tags: [{ id: 3, name: 'Planning' }] });
    await saving;
    await vi.advanceTimersByTimeAsync(900);

    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(89, {
      expectedVersion: 0,
      title: 'Tagged note',
      content: null,
      tags: [{ id: 8 }, { name: 'Urgent' }],
    });
    expect(coordinator.snapshot()).toMatchObject({
      draft: { ...edited, tags: [{ id: 8 }, { id: 9 }] },
      phase: 'saved',
    });
    coordinator.dispose();
  });

  it('rebuilds a definitive invalid create with a fresh key and the corrected Tags', async () => {
    const invalid = { title: 'Retry me', content: null, tags: [{ name: 'Bad\nTag' }] };
    const corrected = { ...invalid, tags: [{ name: 'Planning' }] };
    const create = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('invalid Tag'), { response: { status: 400 } }))
      .mockResolvedValueOnce({ ...detail(90, 0, corrected), tags: [{ id: 10, name: 'Planning' }] });
    const coordinator = new NoteSaveCoordinator({
      initialDraft: invalid,
      initialNote: null,
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });

    await coordinator.flush();
    expect(coordinator.snapshot()).toMatchObject({ phase: 'failed', outcomeUncertain: false });
    expect(coordinator.snapshot().frozenCreateRequest).toBeUndefined();
    coordinator.edit(corrected);
    await coordinator.retry();

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]?.[0]).toEqual({
      title: 'Retry me',
      content: null,
      tags: [{ name: 'Planning' }],
    });
    expect(create.mock.calls[1]?.[1]).not.toBe(create.mock.calls[0]?.[1]);
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      persisted: { id: 90, version: 0 },
    });
    coordinator.dispose();
  });

  it('rebuilds a definitive invalid PATCH from the corrected Tag draft and current version', async () => {
    const initial = { title: 'Existing', content: null, tags: [] as { id: number }[] };
    const corrected = { ...initial, tags: [{ id: 12 }] };
    const update = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('invalid Tag'), { response: { status: 400 } }))
      .mockResolvedValueOnce({
        ...detail(91, 3, corrected),
        tags: [{ id: 13, name: 'Planning' }],
      });
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: { ...detail(91, 2, initial), tags: [] },
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });

    coordinator.edit(corrected);
    await coordinator.flush();
    expect(coordinator.snapshot()).toMatchObject({ phase: 'failed', outcomeUncertain: false });
    coordinator.edit({ ...initial, tags: [{ id: 13 }] });
    await coordinator.retry();

    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenLastCalledWith(91, {
      expectedVersion: 2,
      title: 'Existing',
      content: null,
      tags: [{ id: 13 }],
    });
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'saved',
      persisted: { id: 91, version: 3 },
    });
    coordinator.dispose();
  });

  it('keeps and loads whole Tag selections when resolving a version conflict', async () => {
    const local = { title: 'Mine', content: null, tags: [{ id: 1 }] };
    const server = { title: 'Theirs', content: null, tags: [{ id: 2 }] };
    const update = vi
      .fn()
      .mockResolvedValue({ ...detail(92, 4, local), tags: [{ id: 1, name: 'Local' }] });
    const coordinator = new NoteSaveCoordinator({
      initialDraft: local,
      initialNote: { ...detail(92, 3, server), tags: [{ id: 2, name: 'Remote' }] },
      transport: {
        create: vi.fn(),
        update,
        get: vi
          .fn()
          .mockResolvedValueOnce({ ...detail(92, 3, server), tags: [{ id: 2, name: 'Remote' }] })
          .mockResolvedValueOnce({ ...detail(92, 4, server), tags: [{ id: 2, name: 'Remote' }] }),
      },
      onChange: vi.fn(),
    });

    expect(coordinator.snapshot().phase).toBe('dirty');
    // A 409 leaves the entire local draft, including Tag IDs, available for Keep.
    update.mockRejectedValueOnce(conflictError());
    await coordinator.flush();
    expect(coordinator.snapshot()).toMatchObject({ draft: local, phase: 'conflict' });
    await coordinator.resolveConflict('keep-local');
    expect(update).toHaveBeenLastCalledWith(92, {
      expectedVersion: 3,
      title: 'Mine',
      content: null,
      tags: [{ id: 1 }],
    });

    update.mockClear();
    // A later conflict can replace the full draft from the server, including Tags.
    coordinator.edit({ title: 'Another local edit', content: null, tags: [{ id: 5 }] });
    update.mockRejectedValueOnce(conflictError());
    await coordinator.flush();
    await coordinator.resolveConflict('load-server');
    expect(coordinator.snapshot()).toMatchObject({
      draft: { title: 'Theirs', tags: [{ id: 2 }] },
      phase: 'saved',
    });
    coordinator.dispose();
  });

  it('flushes a debounced edit before preparing a lifecycle mutation', async () => {
    const initial = { title: 'Existing', content: null, tags: [{ id: 42 }] };
    const changed = {
      ...initial,
      content: textDocument('New text'),
      tags: [{ id: 42 }, { name: 'Later' }],
    };
    const update = vi.fn().mockResolvedValue({
      ...detail(9, 4, changed),
      tags: [
        { id: 42, name: 'Existing tag' },
        { id: 43, name: 'Later' },
      ],
    });
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(9, 3, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
      debounceMs: 10000,
    });
    coordinator.edit(changed);

    const prepared = await coordinator.prepareLifecycleMutation();

    expect(update).toHaveBeenCalledWith(9, {
      expectedVersion: 3,
      title: 'Existing',
      content: changed.content,
      tags: changed.tags,
    });
    expect(prepared).toEqual({ id: 9, version: 4 });
    expect(coordinator.snapshot().lifecycleBusy).toBe(true);
    coordinator.dispose();
  });

  it('waits for an in-flight PATCH and uses its acknowledged version', async () => {
    const initial = { title: 'Existing', content: null };
    const changed = { title: 'Existing', content: textDocument('Sent text') };
    const pending = deferred<NoteDetail>();
    const update = vi.fn().mockReturnValue(pending.promise);
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(9, 2, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });
    coordinator.edit(changed);
    const preparing = coordinator.prepareLifecycleMutation();
    await Promise.resolve();
    expect(update).toHaveBeenCalledWith(9, expect.objectContaining({ expectedVersion: 2 }));

    pending.resolve(detail(9, 3, changed));

    await expect(preparing).resolves.toEqual({ id: 9, version: 3 });
    coordinator.dispose();
  });

  it('blocks lifecycle mutation after a failed save or conflict', async () => {
    const initial = { title: 'Existing', content: null };
    const changed = { title: 'Existing', content: textDocument('Unsaved') };
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(9, 2, initial),
      transport: {
        create: vi.fn(),
        update: vi.fn().mockRejectedValue(conflictError()),
        get: vi.fn(),
      },
      onChange: vi.fn(),
    });
    coordinator.edit(changed);

    await expect(coordinator.prepareLifecycleMutation()).resolves.toBeNull();

    expect(coordinator.snapshot()).toMatchObject({ phase: 'conflict', lifecycleBusy: false });
    coordinator.dispose();
  });

  it('accepts lifecycle version without replacing the local draft and releases after cancellation', async () => {
    const initial = { title: 'Existing', content: textDocument('Body') };
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(9, 2, initial),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    await expect(coordinator.prepareLifecycleMutation()).resolves.toEqual({ id: 9, version: 2 });
    coordinator.completeLifecycleMutation({
      ...detail(9, 3, initial),
      archivedAt: '2026-11-21T10:00:00Z',
    });
    expect(coordinator.snapshot()).toMatchObject({
      draft: initial,
      persisted: { id: 9, version: 3 },
      phase: 'saved',
      lifecycleBusy: false,
    });

    await expect(coordinator.prepareLifecycleMutation()).resolves.toEqual({ id: 9, version: 3 });
    coordinator.cancelLifecycleMutation();
    expect(coordinator.snapshot().lifecycleBusy).toBe(false);
    coordinator.dispose();
  });

  it('prevents late writes after confirmed deletion and rejects untouched new drafts', async () => {
    const initial = { title: 'Existing', content: null };
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(9, 2, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });
    await coordinator.prepareLifecycleMutation();
    coordinator.completeLifecycleMutation(null);
    coordinator.edit({ title: 'Late edit', content: null });
    await coordinator.flush();
    expect(update).not.toHaveBeenCalled();

    const untouched = new NoteSaveCoordinator({
      initialDraft: emptyDraft,
      initialNote: null,
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    await expect(untouched.prepareLifecycleMutation()).resolves.toBeNull();
    untouched.dispose();
  });

  it('reports unavailable secure randomness before sending a new Note request', async () => {
    const originalCrypto = globalThis.crypto;
    vi.stubGlobal('crypto', {});
    const create = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'First note', content: null },
      initialNote: null,
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });

    try {
      await coordinator.flush();

      expect(coordinator.snapshot()).toMatchObject({
        phase: 'failed',
        outcomeUncertain: false,
        requestIdError: expect.stringContaining('Secure random generation is unavailable'),
      });
      expect(create).not.toHaveBeenCalled();
    } finally {
      coordinator.dispose();
      vi.stubGlobal('crypto', originalCrypto);
    }
  });

  it('creates an empty attachment-only Note with staged tags and FILE_FIRST intent', async () => {
    const pending = deferred<NoteDetail>();
    let resolveStarted!: (request: { body: CreateNoteRequest; key: string }) => void;
    const started = new Promise<{ body: CreateNoteRequest; key: string }>((resolve) => {
      resolveStarted = resolve;
    });
    const coordinator = new NoteSaveCoordinator({
      initialDraft: { title: '', content: null, tags: [{ name: 'Planning' }] },
      initialNote: null,
      transport: {
        create: (body, key) => {
          resolveStarted({ body, key });
          return pending.promise;
        },
        update: vi.fn(),
        get: vi.fn(),
      },
      onChange: vi.fn(),
    });

    const ensuring = coordinator.ensurePersistedForFile();
    const request = await started;

    expect(request.body).toEqual({
      title: null,
      content: null,
      tags: [{ name: 'Planning' }],
      creationIntent: 'FILE_FIRST',
    });
    expect(request.key).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    expect(coordinator.snapshot().frozenCreateRequest).toMatchObject({
      body: request.body,
      key: request.key,
    });

    pending.resolve({
      ...detail(41, 1, { title: '', content: null }),
      tags: [{ id: 9, name: 'Planning' }],
    });
    await expect(ensuring).resolves.toEqual({ id: 41, version: 1 });
    coordinator.dispose();
  });

  it('retries a lost file-first create with the same frozen body and request key', async () => {
    const created = { ...detail(42, 1, { title: '', content: null }), tags: [] };
    const requests: Array<{ body: CreateNoteRequest; key: string }> = [];
    const create = vi.fn((body: CreateNoteRequest, key: string) => {
      requests.push({ body, key });
      return requests.length === 1
        ? Promise.reject(new Error('response lost'))
        : Promise.resolve(created);
    });
    const coordinator = new NoteSaveCoordinator({
      initialDraft: { title: '', content: null, tags: [] },
      initialNote: null,
      transport: { create, update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });

    await expect(coordinator.ensurePersistedForFile()).resolves.toBeNull();
    await expect(coordinator.ensurePersistedForFile()).resolves.toEqual({ id: 42, version: 1 });

    expect(create).toHaveBeenCalledTimes(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[0]?.body.creationIntent).toBe('FILE_FIRST');
    coordinator.dispose();
  });

  it('accepts local edits during attachment finalization and saves them against its returned version', async () => {
    const initial = { title: 'Before upload', content: null };
    const update = vi.fn(async (_id: number, request: { expectedVersion: number }) =>
      detail(43, request.expectedVersion + 1, { title: 'Typed during finalize', content: null })
    );
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(43, 4, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });

    const owner = mutationOwner(43, 'file-43');
    await expect(coordinator.prepareAttachmentMutation(owner)).resolves.toEqual({
      id: 43,
      version: 4,
    });
    coordinator.edit({ title: 'Typed during finalize', content: null });
    expect(update).not.toHaveBeenCalled();

    coordinator.completeAttachmentMutation(detail(43, 5, initial), owner);
    expect(coordinator.snapshot()).toMatchObject({
      persisted: { id: 43, version: 5 },
      draft: { title: 'Typed during finalize' },
      phase: 'dirty',
      attachmentMutationBusy: false,
    });

    await coordinator.flush();
    expect(update).toHaveBeenCalledWith(43, expect.objectContaining({ expectedVersion: 5 }));
    coordinator.dispose();
  });

  it('keeps an unresolved attachment mutation held when another file is reconciled', async () => {
    const initial = { title: 'Existing', content: null };
    const update = vi.fn();
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(46, 4, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });
    const ownerA = {
      id: 'finalize:entry-a:1',
      kind: 'finalize' as const,
      noteId: 46,
      fileId: 'file-a',
      generation: 1,
    };
    const ownerB = {
      id: 'finalize:entry-b:1',
      kind: 'finalize' as const,
      noteId: 46,
      fileId: 'file-b',
      generation: 1,
    };

    const isOwner = (owner: typeof ownerA) =>
      Reflect.get(coordinator, 'isAttachmentMutationOwner')?.call(coordinator, owner) as boolean;

    expect(isOwner(ownerA)).toBe(false);
    await coordinator.prepareAttachmentMutation(ownerA);
    expect(isOwner(ownerA)).toBe(true);
    expect(isOwner(ownerB)).toBe(false);
    coordinator.markAttachmentMutationUnknown(ownerA);
    expect(isOwner(ownerA)).toBe(true);

    expect(coordinator.reconcileAttachmentMutation(detail(46, 5, initial), ownerB)).toBe(false);
    expect(coordinator.snapshot()).toMatchObject({ attachmentOutcomeUnknown: true });
    await expect(coordinator.prepareAttachmentMutation(ownerB)).resolves.toBeNull();
    coordinator.edit({ title: 'Local changes stay frozen', content: null });
    await coordinator.flush();
    await expect(coordinator.prepareLifecycleMutation()).resolves.toBeNull();
    expect(update).not.toHaveBeenCalled();
    expect(coordinator.completeAttachmentMutation(detail(46, 5, initial), ownerB)).toBe(false);
    expect(coordinator.snapshot()).toMatchObject({
      persisted: { id: 46, version: 4 },
      attachmentOutcomeUnknown: true,
      attachmentMutationBusy: true,
    });

    expect(coordinator.reconcileAttachmentMutation(detail(46, 5, initial), ownerA)).toBe(true);
    expect(isOwner(ownerA)).toBe(false);
    expect(coordinator.snapshot()).toMatchObject({
      persisted: { id: 46, version: 5 },
      attachmentOutcomeUnknown: false,
      attachmentMutationBusy: false,
    });
    coordinator.dispose();
  });

  it('does not let a cancelled attachment preparation acquire the lane after its save finishes', async () => {
    const initial = { title: 'Before', content: null };
    const changed = { title: 'After', content: null };
    const updatePending = deferred<NoteDetail>();
    const update = vi.fn(async () => updatePending.promise);
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(47, 4, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });
    const ownerA = mutationOwner(47, 'file-a');
    const ownerB = mutationOwner(47, 'file-b');
    coordinator.edit(changed);
    const flush = coordinator.flush();
    await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
    const preparing = coordinator.prepareAttachmentMutation(ownerA);

    coordinator.cancelAttachmentMutation(ownerA);
    updatePending.resolve(detail(47, 5, changed));
    await flush;

    await expect(preparing).resolves.toBeNull();
    expect(coordinator.snapshot()).toMatchObject({ attachmentMutationBusy: false });
    await expect(coordinator.prepareAttachmentMutation(ownerB)).resolves.toEqual({
      id: 47,
      version: 5,
    });
    coordinator.cancelAttachmentMutation(ownerB);
    coordinator.dispose();
  });

  // @covers AC-71.5
  it('does not adopt remote text after a stale attachment mutation', async () => {
    const initial = { title: 'My draft', content: null };
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(44, 4, initial),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const owner = mutationOwner(44, 'file-44');
    await coordinator.prepareAttachmentMutation(owner);
    coordinator.edit({ title: 'Edited while waiting', content: null });

    expect(
      coordinator.reconcileAttachmentMutation(
        detail(44, 5, { title: 'Remote edit', content: null }),
        owner
      )
    ).toBe(false);
    expect(coordinator.snapshot()).toMatchObject({
      phase: 'conflict',
      persisted: { id: 44, version: 5 },
      draft: { title: 'Edited while waiting' },
      attachmentMutationBusy: false,
    });
    coordinator.dispose();
  });

  it('blocks lifecycle work during finalize, then flushes local edits at the new version', async () => {
    const initial = { title: 'Before upload', content: null };
    const update = vi.fn(async (_id: number, request: { expectedVersion: number }) =>
      detail(45, request.expectedVersion + 1, { title: 'Typed during finalize', content: null })
    );
    const coordinator = new NoteSaveCoordinator({
      initialDraft: initial,
      initialNote: detail(45, 4, initial),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });

    const owner = mutationOwner(45, 'file-45');
    await coordinator.prepareAttachmentMutation(owner);
    await expect(coordinator.prepareLifecycleMutation()).resolves.toBeNull();
    coordinator.edit({ title: 'Typed during finalize', content: null });
    coordinator.completeAttachmentMutation(detail(45, 5, initial), owner);
    await expect(coordinator.prepareLifecycleMutation()).resolves.toEqual({ id: 45, version: 6 });

    expect(update).toHaveBeenCalledWith(45, expect.objectContaining({ expectedVersion: 5 }));
    coordinator.cancelLifecycleMutation();
    coordinator.dispose();
  });
});
