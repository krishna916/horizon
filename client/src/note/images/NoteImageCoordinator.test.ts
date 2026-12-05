import { describe, expect, it, vi } from 'vitest';
import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import type { NoteImageSaveLane, NoteImageTransport } from './NoteImageCoordinator';
import { NoteImageCoordinator } from './NoteImageCoordinator';
import { NoteFileUploadQueue } from '../NoteFileUploadQueue';
import type { NoteSaveSnapshot } from '../NoteSaveCoordinator';
import type {
  NoteDetail,
  NoteImageMutationResponse,
  NoteTransferResponse,
  UploadSnapshot,
} from '../types';
import type { NoteImageEditorAdapter, NoteImageRemovalCandidate } from './noteImageMechanics';
import type { NoteImageRecoveryState } from './noteImageRecovery';

const fileId = '488aee42-c020-43b5-8d04-a7514dd1027c';
const original: RichTextDocument = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Draft text' }] }],
};
const inserted: RichTextDocument = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Draft text' }] },
    { type: 'image', attrs: { fileId } },
  ],
};

function note(content: RichTextDocument | null, version = 4): NoteDetail {
  return {
    id: 42,
    title: 'Draft',
    content,
    tags: [],
    attachmentCount: 0,
    imageCount: content === inserted ? 1 : 0,
    version,
    inbox: false,
    archivedAt: null,
    createdAt: '2026-12-05T00:00:00Z',
    updatedAt: '2026-12-05T00:00:00Z',
  };
}

function upload(
  lifecycle: UploadSnapshot['lifecycle'] = 'PREPARED',
  targetFileId = fileId
): UploadSnapshot {
  return { fileId: targetFileId, lifecycle, expiresAt: null, attachedAt: null, removedAt: null };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function createHarness(
  overrides: {
    readonly policy?: NoteImageTransport['policy'];
    readonly prepare?: NoteImageTransport['prepare'];
    readonly transfer?: NoteImageTransport['transfer'];
    readonly inspect?: NoteImageTransport['inspect'];
    readonly finalize?: NoteImageTransport['finalize'];
    readonly remove?: NoteImageTransport['remove'];
    readonly isCurrentRemovalCandidate?: (candidate: NoteImageRemovalCandidate) => boolean;
    readonly prepareImageMutation?: NoteImageSaveLane['prepareImageMutation'];
    readonly buildInsertionCandidate?: (id: string, fileId: string) => RichTextDocument | null;
    readonly getDocument?: () => RichTextDocument;
    readonly snapshot?: () => NoteSaveSnapshot;
    readonly recovery?: NoteImageRecoveryState;
    readonly getNote?: NoteImageTransport['getNote'];
    readonly reconcileRecoveredImageMutation?: NoteImageSaveLane['reconcileRecoveredImageMutation'];
    readonly createRequestId?: () => string;
  } = {}
) {
  let currentDocument = original;
  const persistedSnapshot = () =>
    ({
      draft: { title: 'Draft', content: currentDocument, tags: [] },
      persisted: { id: 42, version: 3 },
      attachmentOutcomeUnknown: false,
      imageMutationBusy: false,
    }) as unknown as NoteSaveSnapshot;
  const saveLane: NoteImageSaveLane = {
    snapshot: overrides.snapshot ?? persistedSnapshot,
    ensurePersistedForFile: vi.fn().mockResolvedValue({ id: 42, version: 3 }),
    prepareImageMutation:
      overrides.prepareImageMutation ?? vi.fn().mockResolvedValue({ id: 42, version: 3 }),
    completeImageMutation: vi.fn().mockReturnValue(true),
    isImageMutationOwnerHeld: vi.fn().mockReturnValue(true),
    cancelImageMutation: vi.fn(),
    markImageMutationUnknown: vi.fn(),
    reconcileRecoveredImageMutation:
      overrides.reconcileRecoveredImageMutation ?? vi.fn().mockReturnValue('unchanged'),
  };
  const responseMutation = async (
    _noteId: number,
    _targetFileId: string,
    _key: string,
    _version: number,
    content: RichTextDocument | null
  ): Promise<NoteImageMutationResponse> => ({
    committedVersion: 4,
    note: note(content),
  });
  const transport: NoteImageTransport = {
    policy:
      overrides.policy ??
      vi.fn().mockResolvedValue({ maxFileSizeBytes: 1000, supportedFormats: ['PNG'] }),
    prepare: overrides.prepare ?? vi.fn().mockResolvedValue(upload()),
    transfer:
      overrides.transfer ??
      vi.fn().mockResolvedValue({ disposition: 'VERIFIED', upload: upload('VERIFIED') }),
    inspect: overrides.inspect ?? vi.fn().mockResolvedValue(upload('VERIFIED')),
    finalize: overrides.finalize ?? vi.fn(responseMutation),
    remove:
      overrides.remove ??
      vi.fn(
        async (
          _noteId: number,
          _key: string,
          _version: number,
          content: RichTextDocument | null
        ) => ({
          committedVersion: 4,
          note: note(content),
        })
      ),
    getNote: overrides.getNote ?? vi.fn().mockResolvedValue(note(original, 3)),
  };
  const adapter: NoteImageEditorAdapter = {
    getDocument: overrides.getDocument ?? (() => currentDocument),
    captureAnchor: vi.fn(() => ({ from: 1, to: 1, revision: 0 })),
    resolveAnchor: vi.fn(() => 1),
    insertPlaceholder: vi.fn(),
    removePlaceholder: vi.fn(),
    buildInsertionCandidate: overrides.buildInsertionCandidate ?? vi.fn(() => inserted),
    isCurrentRemovalCandidate: overrides.isCurrentRemovalCandidate ?? vi.fn(() => true),
    applyCommittedInsertion: vi.fn((): 'applied' => 'applied'),
    applyConfirmedDocument: vi.fn((): 'applied' => 'applied'),
  };
  const createRequestId =
    overrides.createRequestId ??
    vi.fn().mockReturnValueOnce('upload-key').mockReturnValue('operation-key');
  const entries: ReturnType<NoteImageCoordinator['snapshot']> = [];
  const coordinator = new NoteImageCoordinator({
    saveLane,
    uploadQueue: new NoteFileUploadQueue(3),
    transport,
    onChange: (next) => entries.splice(0, entries.length, ...next),
    canDispatch: () => true,
    recovery: overrides.recovery,
    hashFile: vi.fn().mockResolvedValue('a'.repeat(64)),
    createRequestId,
  });
  return {
    coordinator,
    saveLane,
    transport,
    adapter,
    entries,
    changeDocument: (next: RichTextDocument) => {
      currentDocument = next;
    },
  };
}

describe('NoteImageCoordinator', () => {
  it('stages bytes and commits one frozen document mutation with a distinct key', async () => {
    const harness = createHarness();
    const file = new File(['image'], 'photo.png', { type: 'image/png' });

    harness.coordinator.addFiles([file], 1, harness.adapter);
    await harness.coordinator.waitForIdle();

    expect(harness.saveLane.ensurePersistedForFile).toHaveBeenCalledOnce();
    expect(harness.transport.prepare).toHaveBeenCalledWith(
      42,
      'upload-key',
      {
        originalFilename: 'photo.png',
        declaredContentType: 'image/png',
        expectedSize: file.size,
        expectedSha256: 'a'.repeat(64),
      },
      expect.any(AbortSignal)
    );
    expect(harness.transport.transfer).toHaveBeenCalledOnce();
    expect(harness.transport.finalize).toHaveBeenCalledWith(
      42,
      fileId,
      'operation-key',
      3,
      inserted,
      expect.any(AbortSignal)
    );
    expect(harness.saveLane.prepareImageMutation).toHaveBeenCalledOnce();
    expect(harness.saveLane.completeImageMutation).toHaveBeenCalledWith(
      expect.objectContaining({ content: inserted, version: 4 }),
      4,
      3,
      inserted,
      expect.objectContaining({ kind: 'image-finalize', fileId })
    );
    expect(harness.adapter.applyCommittedInsertion).toHaveBeenCalledOnce();
    expect(harness.entries[0]).toMatchObject({ phase: 'attached', fileId, progress: 100 });
    harness.coordinator.dispose();
  });

  it('finalizes verified images in selection order when transfers complete out of order', async () => {
    const firstFileId = '588aee42-c020-43b5-8d04-a7514dd1027c';
    const secondFileId = '688aee42-c020-43b5-8d04-a7514dd1027c';
    const firstTransfer = deferred<NoteTransferResponse>();
    const secondTransfer = deferred<NoteTransferResponse>();
    const transfer = vi.fn((_noteId, targetFileId) =>
      targetFileId === firstFileId ? firstTransfer.promise : secondTransfer.promise
    );
    const prepare = vi.fn(async (_noteId, _key, descriptor) =>
      upload('PREPARED', descriptor.originalFilename === 'first.png' ? firstFileId : secondFileId)
    );
    const finalize = vi.fn(
      async (
        _noteId: number,
        _targetFileId: string,
        _key: string,
        _version: number,
        content: RichTextDocument | null
      ) => ({
        committedVersion: 4,
        note: note(content),
      })
    );
    const requestIds = ['upload-1', 'upload-2', 'mutation-1', 'mutation-2'];
    const harness = createHarness({
      prepare,
      transfer,
      finalize,
      createRequestId: vi.fn(() => requestIds.shift() ?? 'unexpected-key'),
      buildInsertionCandidate: vi.fn((_id, targetFileId) => ({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Draft text' }] },
          { type: 'image', attrs: { fileId: targetFileId } },
        ],
      })),
    });

    harness.coordinator.addFiles(
      [
        new File(['first'], 'first.png', { type: 'image/png' }),
        new File(['second'], 'second.png', { type: 'image/png' }),
      ],
      1,
      harness.adapter
    );
    await vi.waitFor(() => expect(transfer).toHaveBeenCalledTimes(2));
    expect(transfer.mock.calls.map((call) => call[1])).toEqual([firstFileId, secondFileId]);

    secondTransfer.resolve({ disposition: 'VERIFIED', upload: upload('VERIFIED', secondFileId) });
    await vi.waitFor(() => expect(harness.entries[1]?.progress).toBe(100));
    expect(harness.saveLane.prepareImageMutation).not.toHaveBeenCalled();

    firstTransfer.resolve({ disposition: 'VERIFIED', upload: upload('VERIFIED', firstFileId) });
    await harness.coordinator.waitForIdle();

    expect(finalize.mock.calls.map((call) => call[1])).toEqual([firstFileId, secondFileId]);
    expect(harness.entries.map((entry) => entry.phase)).toEqual(['attached', 'attached']);
    harness.coordinator.dispose();
  });

  it('releases a terminal slot when request ID generation fails', async () => {
    const requestIds = ['upload-2', 'mutation-2'];
    let firstRequest = true;
    const createRequestId = vi.fn(() => {
      if (firstRequest) {
        firstRequest = false;
        throw new Error('secure UUID generation unavailable');
      }
      return requestIds.shift() ?? 'unexpected-key';
    });
    const harness = createHarness({ createRequestId });

    harness.coordinator.addFiles(
      [
        new File(['first'], 'first.png', { type: 'image/png' }),
        new File(['second'], 'second.png', { type: 'image/png' }),
      ],
      1,
      harness.adapter
    );
    await vi.waitFor(() => expect(harness.entries[1]?.phase).toBe('attached'));
    await harness.coordinator.waitForIdle();

    expect(harness.entries[0]).toMatchObject({ phase: 'failed', retryable: false });
    expect(harness.entries[1]).toMatchObject({ phase: 'attached' });
    expect(harness.transport.finalize).toHaveBeenCalledOnce();
    harness.coordinator.dispose();
  });

  it('fails closed on an invalid or unavailable policy before creating a Note', async () => {
    const harness = createHarness({
      policy: vi.fn().mockRejectedValue(new Error('offline')),
    });

    harness.coordinator.addFiles([new File(['image'], 'photo.png')], 1, harness.adapter);
    await harness.coordinator.waitForIdle();

    expect(harness.saveLane.ensurePersistedForFile).not.toHaveBeenCalled();
    expect(harness.transport.prepare).not.toHaveBeenCalled();
    expect(harness.entries[0]).toMatchObject({ phase: 'failed', retryable: true });
    harness.coordinator.dispose();
  });

  it('keeps an unknown finalize frozen and retries the identical request', async () => {
    const finalize = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('timeout'), { response: { status: 503 } }))
      .mockImplementation(async (_noteId, _targetFileId, _key, _version, content) => ({
        committedVersion: 4,
        note: note(content),
      }));
    const harness = createHarness({ finalize });

    harness.coordinator.addFiles([new File(['image'], 'photo.png')], 1, harness.adapter);
    await harness.coordinator.waitForIdle();
    const frozenRequest = finalize.mock.calls[0];
    expect(harness.entries[0]).toMatchObject({ phase: 'outcome-unknown', retryable: true });
    expect(harness.saveLane.markImageMutationUnknown).toHaveBeenCalledOnce();

    harness.coordinator.retry(harness.entries[0]!.id);
    await harness.coordinator.waitForIdle();

    expect(finalize).toHaveBeenCalledTimes(2);
    expect(finalize.mock.calls[1]).toEqual(frozenRequest);
    expect(harness.entries[0]).toMatchObject({ phase: 'attached' });
    harness.coordinator.dispose();
  });

  it('reconciles an uncertain recovered finalize before replaying its exact request', async () => {
    const frozen = {
      owner: {
        id: 'operation-key',
        kind: 'image-finalize' as const,
        noteId: 42,
        fileId,
        generation: 0,
      },
      key: 'operation-key',
      expectedVersion: 3,
      content: inserted,
      originalDocument: original,
      editorRevision: 0,
    };
    const recovery: NoteImageRecoveryState = {
      generation: 0,
      noteId: 42,
      stages: [
        {
          id: 'recovered-image',
          filename: 'photo.png',
          sizeBytes: 5,
          fileId,
          uploadKey: 'upload-key',
          descriptor: {
            originalFilename: 'photo.png',
            declaredContentType: 'image/png',
            expectedSize: 5,
            expectedSha256: 'a'.repeat(64),
          },
          anchor: { from: 1, to: 1, revision: 0 },
          editorDocument: original,
          mutation: frozen,
        },
      ],
    };
    const harness = createHarness({ recovery });

    harness.coordinator.restore(harness.adapter, recovery);
    await harness.coordinator.waitForIdle();

    expect(harness.transport.getNote).toHaveBeenCalledWith(42, expect.any(AbortSignal));
    expect(harness.saveLane.reconcileRecoveredImageMutation).toHaveBeenCalledWith(
      note(original, 3),
      3,
      original,
      inserted,
      expect.objectContaining({ id: 'operation-key', kind: 'image-finalize' })
    );
    expect(harness.transport.finalize).toHaveBeenCalledWith(
      42,
      fileId,
      'operation-key',
      3,
      inserted,
      expect.any(AbortSignal)
    );
    expect(harness.transport.transfer).not.toHaveBeenCalled();
    expect(harness.entries[0]).toMatchObject({ phase: 'attached', requiresFile: false });
    harness.coordinator.dispose();
  });

  it('adopts an already committed recovered finalize without replaying the write', async () => {
    const recovery: NoteImageRecoveryState = {
      generation: 0,
      noteId: 42,
      stages: [
        {
          id: 'recovered-image',
          filename: 'photo.png',
          sizeBytes: 5,
          fileId,
          uploadKey: 'upload-key',
          descriptor: null,
          anchor: { from: 1, to: 1, revision: 0 },
          editorDocument: original,
          mutation: {
            owner: {
              id: 'operation-key',
              kind: 'image-finalize',
              noteId: 42,
              fileId,
              generation: 0,
            },
            key: 'operation-key',
            expectedVersion: 3,
            content: inserted,
            originalDocument: original,
            editorRevision: 0,
          },
        },
      ],
    };
    const reconcileRecoveredImageMutation = vi.fn().mockReturnValue('committed');
    const harness = createHarness({
      recovery,
      getNote: vi.fn().mockResolvedValue(note(inserted, 4)),
      reconcileRecoveredImageMutation,
    });

    harness.coordinator.restore(harness.adapter, recovery);
    await harness.coordinator.waitForIdle();

    expect(reconcileRecoveredImageMutation).toHaveBeenCalledOnce();
    expect(harness.transport.finalize).not.toHaveBeenCalled();
    expect(harness.adapter.applyCommittedInsertion).toHaveBeenCalledOnce();
    expect(harness.entries[0]).toMatchObject({ phase: 'attached' });
    harness.coordinator.dispose();
  });

  it('requires a matching checksum and length before reusing recovered staged bytes', async () => {
    const recovery: NoteImageRecoveryState = {
      generation: 0,
      noteId: 42,
      stages: [
        {
          id: 'recovered-image',
          filename: 'photo.png',
          sizeBytes: 5,
          fileId: null,
          uploadKey: 'upload-key',
          descriptor: {
            originalFilename: 'photo.png',
            declaredContentType: 'image/png',
            expectedSize: 5,
            expectedSha256: 'a'.repeat(64),
          },
          anchor: { from: 1, to: 1, revision: 0 },
          editorDocument: original,
        },
      ],
    };
    const harness = createHarness({ recovery });
    harness.coordinator.restore(harness.adapter, recovery);

    await harness.coordinator.reselectFile('recovered-image', new File(['nope'], 'photo.png'));

    expect(harness.transport.prepare).not.toHaveBeenCalled();
    expect(harness.entries[0]).toMatchObject({
      phase: 'needs-file',
      requiresFile: true,
      error: expect.stringContaining('does not match'),
    });
    harness.coordinator.dispose();
  });

  it('requires a fresh placement when a placeholder anchor is lost', async () => {
    const buildInsertionCandidate = vi
      .fn<(_id: string, _targetFileId: string) => RichTextDocument | null>()
      .mockReturnValueOnce(null)
      .mockReturnValue(inserted);
    const harness = createHarness({ buildInsertionCandidate });

    harness.coordinator.addFiles([new File(['image'], 'photo.png')], 1, harness.adapter);
    await harness.coordinator.waitForIdle();
    expect(harness.transport.finalize).not.toHaveBeenCalled();
    expect(harness.entries[0]).toMatchObject({ phase: 'needs-placement' });

    harness.coordinator.reselect(harness.entries[0]!.id);
    await harness.coordinator.waitForIdle();
    expect(harness.adapter.captureAnchor).toHaveBeenCalledTimes(4);
    expect(harness.transport.finalize).toHaveBeenCalledOnce();
    expect(harness.entries[0]).toMatchObject({ phase: 'attached' });
    harness.coordinator.dispose();
  });

  it('revalidates a removal candidate after taking the shared mutation lane', async () => {
    const candidate: NoteImageRemovalCandidate = {
      id: 'remove-1',
      revision: 1,
      originalDocument: original,
      proposedDocument: null,
      selection: { anchor: 1, head: 1 },
      affectedImages: [{ fileId, removedOccurrences: 1 }],
    };
    const harness = createHarness({ isCurrentRemovalCandidate: vi.fn(() => false) });

    const result = await harness.coordinator.confirmRemoval(candidate, harness.adapter);

    expect(result).toBe(candidate.proposedDocument);
    expect(harness.saveLane.cancelImageMutation).toHaveBeenCalledOnce();
    expect(harness.transport.remove).not.toHaveBeenCalled();
    harness.coordinator.dispose();
  });

  it('keeps typing during transfer and freezes the latest document at mutation acquisition', async () => {
    const transferPending = deferred<{ disposition: 'VERIFIED'; upload: UploadSnapshot }>();
    const changed = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Typed while uploading' }] }],
    } as RichTextDocument;
    const latestInsertion = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Typed while uploading' }] },
        { type: 'image', attrs: { fileId } },
      ],
    } as RichTextDocument;
    const getDocument = vi.fn(() => changed);
    const finalize = vi.fn(
      async (
        _noteId: number,
        _targetFileId: string,
        _key: string,
        _version: number,
        content: RichTextDocument | null
      ) => ({
        committedVersion: 5,
        note: note(content, 5),
      })
    );
    const harness = createHarness({
      transfer: vi.fn().mockReturnValue(transferPending.promise),
      getDocument,
      buildInsertionCandidate: vi.fn(() => latestInsertion),
      prepareImageMutation: vi.fn().mockResolvedValue({ id: 42, version: 4 }),
      finalize,
      snapshot: () =>
        ({
          draft: { title: 'Draft', content: changed, tags: [{ name: 'Planning' }] },
          persisted: { id: 42, version: 4 },
          attachmentOutcomeUnknown: false,
          imageMutationBusy: false,
        }) as unknown as NoteSaveSnapshot,
    });
    harness.changeDocument(changed);

    harness.coordinator.addFiles([new File(['image'], 'photo.png')], 1, harness.adapter);
    await vi.waitFor(() => expect(harness.transport.transfer).toHaveBeenCalledOnce());
    expect(harness.saveLane.prepareImageMutation).not.toHaveBeenCalled();
    transferPending.resolve({ disposition: 'VERIFIED', upload: upload('VERIFIED') });
    await harness.coordinator.waitForIdle();

    expect(harness.saveLane.prepareImageMutation).toHaveBeenCalledOnce();
    expect(getDocument).toHaveBeenCalled();
    expect(finalize).toHaveBeenCalledWith(
      42,
      fileId,
      'operation-key',
      4,
      latestInsertion,
      expect.any(AbortSignal)
    );
    harness.coordinator.dispose();
  });

  it('restores only note-bound stages with valid placeholder anchors', () => {
    const recovery: NoteImageRecoveryState = {
      generation: 4,
      noteId: 99,
      stages: [
        {
          id: 'recovered-other-note',
          filename: 'photo.png',
          sizeBytes: 5,
          fileId,
          uploadKey: 'staged-key',
          descriptor: null,
          anchor: { from: 1, to: 1, revision: 0 },
          editorDocument: original,
        },
        {
          id: 'recovered-lost-anchor',
          filename: 'other.png',
          sizeBytes: 4,
          fileId: null,
          uploadKey: null,
          descriptor: null,
          anchor: { from: -1, to: -1, revision: 0 },
          editorDocument: original,
        },
      ],
    };
    const harness = createHarness({ recovery });
    vi.spyOn(harness.adapter, 'resolveAnchor').mockReturnValue(1);

    harness.coordinator.restore(harness.adapter, recovery);
    harness.coordinator.restore(harness.adapter, recovery);

    expect(harness.entries).toHaveLength(2);
    expect(harness.entries[0]).toMatchObject({
      id: 'recovered-other-note',
      phase: 'needs-file',
      fileId: null,
      error: 'Select this image again to stage it for this Note.',
    });
    expect(harness.entries[1]).toMatchObject({
      id: 'recovered-lost-anchor',
      phase: 'needs-placement',
      retryable: false,
    });
    expect(harness.adapter.insertPlaceholder).toHaveBeenCalledOnce();
    expect(harness.adapter.removePlaceholder).toHaveBeenCalledWith('recovered-lost-anchor');
    harness.coordinator.dispose();
  });

  it('keeps a recovered image outcome unknown when the status request fails', async () => {
    const recovery: NoteImageRecoveryState = {
      generation: 0,
      noteId: 42,
      stages: [
        {
          id: 'recovered-image',
          filename: 'photo.png',
          sizeBytes: 5,
          fileId,
          uploadKey: 'upload-key',
          descriptor: null,
          anchor: { from: 1, to: 1, revision: 0 },
          editorDocument: original,
          mutation: {
            owner: {
              id: 'operation-key',
              kind: 'image-finalize',
              noteId: 42,
              fileId,
              generation: 0,
            },
            key: 'operation-key',
            expectedVersion: 3,
            content: inserted,
            originalDocument: original,
            editorRevision: 0,
          },
        },
      ],
    };
    const getNote = vi.fn().mockRejectedValue(new Error('private server detail'));
    const harness = createHarness({ recovery, getNote });
    harness.coordinator.restore(harness.adapter, recovery);
    await harness.coordinator.waitForIdle();

    expect(getNote).toHaveBeenCalledOnce();
    expect(harness.transport.finalize).not.toHaveBeenCalled();
    expect(harness.entries[0]).toMatchObject({
      phase: 'outcome-unknown',
      retryable: true,
      error: 'The image commit remains unknown. Retry to check the same operation.',
    });
    expect(harness.entries[0]?.error).not.toContain('private server detail');
    harness.coordinator.dispose();
  });

  it('expires and removes an image reservation that can no longer accept bytes', async () => {
    const harness = createHarness({
      prepare: vi.fn().mockResolvedValue(upload('EXPIRED')),
    });
    const [id] = harness.coordinator.addFiles(
      [new File(['image'], 'photo.png')],
      1,
      harness.adapter
    );
    await harness.coordinator.waitForIdle();

    expect(harness.entries[0]).toMatchObject({ phase: 'expired', requiresFile: true });
    expect(harness.transport.transfer).not.toHaveBeenCalled();

    harness.coordinator.cancel(id!);

    expect(harness.entries).toHaveLength(0);
    expect(harness.adapter.removePlaceholder).toHaveBeenCalledWith(id);
    harness.coordinator.dispose();
  });

  it('does not accept an unsupported file for a recovered image stage', async () => {
    const recovery: NoteImageRecoveryState = {
      generation: 0,
      noteId: 42,
      stages: [
        {
          id: 'recovered-image',
          filename: 'photo.png',
          sizeBytes: 5,
          fileId: null,
          uploadKey: null,
          descriptor: null,
          anchor: { from: 1, to: 1, revision: 0 },
          editorDocument: original,
        },
      ],
    };
    const harness = createHarness({ recovery });
    harness.coordinator.restore(harness.adapter, recovery);

    await harness.coordinator.reselectFile('recovered-image', new File(['text'], 'notes.txt'));

    expect(harness.entries[0]).toMatchObject({
      phase: 'needs-file',
      error: 'Choose a JPEG, PNG, WebP, or GIF image.',
    });
    expect(harness.transport.prepare).not.toHaveBeenCalled();
    harness.coordinator.dispose();
  });

  it('keeps a failed transfer status check retryable without sending another file copy', async () => {
    const harness = createHarness({
      transfer: vi.fn().mockRejectedValue(new Error('connection lost')),
      inspect: vi.fn().mockRejectedValue(new Error('status unavailable')),
    });

    harness.coordinator.addFiles([new File(['image'], 'photo.png')], 1, harness.adapter);
    await harness.coordinator.waitForIdle();

    expect(harness.transport.inspect).toHaveBeenCalledOnce();
    expect(harness.entries[0]).toMatchObject({
      phase: 'outcome-unknown',
      retryable: true,
      error: 'The transfer result is unknown. Check upload status before retrying.',
    });
    harness.coordinator.dispose();
  });

  it('cancels a rejected image commit when the server returns a definitive client error', async () => {
    const finalize = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('forbidden'), { response: { status: 403 } }));
    const harness = createHarness({ finalize });

    harness.coordinator.addFiles([new File(['image'], 'photo.png')], 1, harness.adapter);
    await harness.coordinator.waitForIdle();

    expect(harness.entries[0]).toMatchObject({ phase: 'failed', retryable: false });
    expect(harness.saveLane.cancelImageMutation).toHaveBeenCalledOnce();
    expect(harness.saveLane.markImageMutationUnknown).not.toHaveBeenCalled();
    harness.coordinator.dispose();
  });

  it('applies a recovered removal after confirming that it committed', async () => {
    const candidate: NoteImageRemovalCandidate = {
      id: 'remove-1',
      revision: 1,
      originalDocument: inserted,
      proposedDocument: original,
      selection: { anchor: 1, head: 1 },
      affectedImages: [{ fileId, removedOccurrences: 1 }],
    };
    const recovery: NoteImageRecoveryState = {
      generation: 0,
      noteId: 42,
      stages: [],
      pendingRemoval: {
        candidate,
        owner: {
          id: 'remove-operation',
          kind: 'image-remove',
          noteId: 42,
          generation: 0,
        },
        key: 'remove-operation',
        target: { id: 42, version: 3 },
      },
    };
    const reconcileRecoveredImageMutation = vi.fn().mockReturnValue('committed');
    const harness = createHarness({
      getDocument: () => inserted,
      recovery,
      getNote: vi.fn().mockResolvedValue(note(original)),
      reconcileRecoveredImageMutation,
    });

    harness.coordinator.restore(harness.adapter, recovery);
    await harness.coordinator.waitForIdle();

    expect(reconcileRecoveredImageMutation).toHaveBeenCalledOnce();
    expect(harness.adapter.applyConfirmedDocument).toHaveBeenCalledWith(
      expect.objectContaining({ id: candidate.id, revision: 0 }),
      original
    );
    expect(harness.coordinator.hasPendingRemoval()).toBe(false);
    expect(harness.transport.remove).not.toHaveBeenCalled();
    harness.coordinator.dispose();
  });
});
