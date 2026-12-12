import { Editor, Extension, Node } from '@tiptap/core';
import { StarterKit } from '@tiptap/starter-kit';
import type { JSONContent } from '@tiptap/core';
import { describe, expect, it, vi } from 'vitest';
import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import type { NoteImageSaveLane, NoteImageTransport } from './NoteImageCoordinator';
import { NoteImageCoordinator } from './NoteImageCoordinator';
import { NoteFileUploadQueue } from '../NoteFileUploadQueue';
import type { NoteSaveSnapshot } from '../NoteSaveCoordinator';
import { NoteSaveCoordinator } from '../NoteSaveCoordinator';
import type {
  NoteDetail,
  NoteImageMutationResponse,
  NoteUploadPolicy,
  NoteTransferResponse,
  UploadSnapshot,
} from '../types';
import type { NoteImageEditorAdapter, NoteImageRemovalCandidate } from './noteImageMechanics';
import { createNoteImageEditorAdapter, createNoteImageMechanics } from './noteImageMechanics';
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
    readonly saveLane?: NoteImageSaveLane;
    readonly conflictImageMutation?: NoteImageSaveLane['conflictImageMutation'];
    readonly recovery?: NoteImageRecoveryState;
    readonly getNote?: NoteImageTransport['getNote'];
    readonly createRequestId?: () => string;
    readonly adapter?: NoteImageEditorAdapter;
  } = {}
) {
  let currentDocument: RichTextDocument | null = overrides.getDocument?.() ?? original;
  const persistedSnapshot = () =>
    ({
      draft: { title: 'Draft', content: currentDocument, tags: [] },
      persisted: { id: 42, version: 3 },
      attachmentOutcomeUnknown: false,
      imageMutationBusy: false,
    }) as unknown as NoteSaveSnapshot;
  const saveLane: NoteImageSaveLane = overrides.saveLane ?? {
    snapshot: overrides.snapshot ?? persistedSnapshot,
    ensurePersistedForFile: vi.fn().mockResolvedValue({ id: 42, version: 3 }),
    prepareImageMutation:
      overrides.prepareImageMutation ?? vi.fn().mockResolvedValue({ id: 42, version: 3 }),
    completeImageMutation: vi.fn(
      (note: NoteDetail, committedVersion: number): boolean => note.version === committedVersion
    ),
    isImageMutationOwnerHeld: vi.fn().mockReturnValue(true),
    cancelImageMutation: vi.fn().mockReturnValue(true),
    markImageMutationUnknown: vi.fn(),
    conflictImageMutation: overrides.conflictImageMutation ?? vi.fn().mockReturnValue(true),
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
  const adapter: NoteImageEditorAdapter = overrides.adapter ?? {
    getDocument: () => currentDocument ?? { type: 'doc', content: [{ type: 'paragraph' }] },
    captureAnchor: vi.fn(() => ({ from: 1, to: 1, revision: 0 })),
    resolveAnchor: vi.fn(() => 1),
    insertPlaceholder: vi.fn(),
    removePlaceholder: vi.fn(),
    updatePlaceholder: vi.fn(),
    buildInsertionCandidate: overrides.buildInsertionCandidate ?? vi.fn(() => inserted),
    isCurrentRemovalCandidate: overrides.isCurrentRemovalCandidate ?? vi.fn(() => true),
    applyCommittedInsertion: vi.fn(
      (
        _placeholderId: string,
        _fileId: string,
        _expectedRevision: number,
        _originalDocument: RichTextDocument | null,
        _proposedDocument: RichTextDocument | null,
        committedDocument: RichTextDocument | null
      ): 'applied' => {
        currentDocument = committedDocument;
        return 'applied';
      }
    ),
    applyConfirmedDocument: vi.fn(
      (
        _candidate: NoteImageRemovalCandidate,
        committedDocument: RichTextDocument | null
      ): 'applied' => {
        currentDocument = committedDocument;
        return 'applied';
      }
    ),
    applyAuthoritativeDocument: vi.fn((document: RichTextDocument | null): 'applied' => {
      currentDocument = document;
      return 'applied';
    }),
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

function createOrderedImageHarness(
  filenames: readonly string[],
  overrides: {
    readonly prepare?: NoteImageTransport['prepare'];
    readonly transfer?: NoteImageTransport['transfer'];
    readonly inspect?: NoteImageTransport['inspect'];
    readonly finalize?: NoteImageTransport['finalize'];
  } = {}
) {
  const fileIds = filenames.map(
    (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`
  );
  const fileIdsByName = new Map(filenames.map((filename, index) => [filename, fileIds[index]!]));
  const requestIds = [
    ...filenames.map((filename) => `upload-${filename}`),
    ...filenames.map((filename) => `operation-${filename}`),
  ];
  let generatedRequest = 0;
  const harness = createHarness({
    prepare:
      overrides.prepare ??
      vi.fn<NoteImageTransport['prepare']>(async (_noteId, _key, descriptor) => {
        const targetFileId = fileIdsByName.get(descriptor.originalFilename);
        if (!targetFileId) throw new Error(`Unexpected image ${descriptor.originalFilename}`);
        return upload('PREPARED', targetFileId);
      }),
    transfer:
      overrides.transfer ??
      vi.fn<NoteImageTransport['transfer']>(async (_noteId, targetFileId) => ({
        disposition: 'VERIFIED',
        upload: upload('VERIFIED', targetFileId),
      })),
    inspect:
      overrides.inspect ??
      vi.fn<NoteImageTransport['inspect']>(async (_noteId, targetFileId) =>
        upload('VERIFIED', targetFileId)
      ),
    finalize:
      overrides.finalize ??
      vi.fn<NoteImageTransport['finalize']>(
        async (_noteId, _targetFileId, _key, _version, content) => ({
          committedVersion: 4,
          note: note(content),
        })
      ),
    createRequestId: vi.fn(() => requestIds.shift() ?? `generated-operation-${++generatedRequest}`),
    buildInsertionCandidate: vi.fn((_id, targetFileId) => ({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Draft text' }] },
        { type: 'image', attrs: { fileId: targetFileId } },
      ],
    })),
  });
  const entryIds = harness.coordinator.addFiles(
    filenames.map((filename) => new File([filename], filename, { type: 'image/png' })),
    1,
    harness.adapter
  );
  return { ...harness, entryIds, fileIds, fileIdsByName };
}

describe('NoteImageCoordinator', () => {
  it('keeps a real save lane fenced after a pre-receipt failure, then reuses a verified stage after conflict resolution', async () => {
    const latest = note(original, 5);
    const update = vi.fn();
    const saveLane = new NoteSaveCoordinator({
      initialDraft: { title: 'Draft', content: original, tags: [] },
      initialNote: note(original, 3),
      transport: {
        create: vi.fn(),
        update,
        get: vi.fn().mockResolvedValue(latest),
      },
      onChange: vi.fn(),
    });
    const finalize = vi
      .fn<NoteImageTransport['finalize']>()
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockRejectedValueOnce({ response: { status: 400 } })
      .mockRejectedValueOnce({ response: { status: 409 } })
      .mockImplementationOnce(async (_noteId, _targetFileId, _key, _version, content) => ({
        committedVersion: 6,
        note: { ...note(content, 6), imageCount: 1 },
      }));
    const requestIds = ['upload-key', 'frozen-operation', 'fresh-operation'];
    const harness = createHarness({
      saveLane,
      finalize,
      createRequestId: vi.fn(() => requestIds.shift() ?? 'unexpected-key'),
    });

    try {
      const [entryId] = harness.coordinator.addFiles(
        [new File(['image'], 'photo.png', { type: 'image/png' })],
        1,
        harness.adapter
      );
      await harness.coordinator.waitForIdle();
      const frozenCall = finalize.mock.calls[0];
      expect(frozenCall).toBeDefined();
      expect(harness.entries[0]).toMatchObject({
        phase: 'outcome-unknown',
        retryable: true,
        fileId,
      });
      expect(saveLane.snapshot()).toMatchObject({
        attachmentMutationBusy: true,
        attachmentOutcomeUnknown: true,
      });

      harness.coordinator.retry(entryId!);
      await harness.coordinator.waitForIdle();
      expect(finalize.mock.calls[1]).toEqual(frozenCall);
      expect(saveLane.snapshot()).toMatchObject({
        attachmentMutationBusy: true,
        attachmentOutcomeUnknown: true,
      });

      harness.coordinator.retry(entryId!);
      await harness.coordinator.waitForIdle();
      expect(finalize.mock.calls[2]).toEqual(frozenCall);
      expect(saveLane.snapshot()).toMatchObject({
        phase: 'conflict',
        attachmentMutationBusy: false,
        attachmentOutcomeUnknown: false,
      });
      expect(harness.entries[0]).toMatchObject({ phase: 'failed', retryable: false, fileId });
      expect(harness.adapter.getDocument()).toEqual(original);

      await saveLane.resolveConflict('load-server');
      expect(saveLane.snapshot()).toMatchObject({
        phase: 'saved',
        persisted: { id: 42, version: 5 },
      });
      harness.coordinator.onSaveLaneChanged();
      expect(harness.coordinator.snapshot()[0]).toMatchObject({ retryable: true });
      harness.coordinator.retry(entryId!);
      await harness.coordinator.waitForIdle();

      expect(finalize).toHaveBeenCalledTimes(4);
      expect(finalize.mock.calls[3]?.slice(1, 5)).toEqual([
        fileId,
        'fresh-operation',
        5,
        expect.any(Object),
      ]);
      expect(harness.transport.prepare).toHaveBeenCalledOnce();
      expect(harness.transport.transfer).toHaveBeenCalledOnce();
      expect(harness.transport.inspect).toHaveBeenCalledOnce();
      expect(update).not.toHaveBeenCalled();
      expect(saveLane.snapshot()).toMatchObject({
        phase: 'saved',
        persisted: { id: 42, version: 6 },
      });
    } finally {
      harness.coordinator.dispose();
      saveLane.dispose();
    }
  });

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

  it('does not let image C bypass unresolved image A when intermediate image B is cancelled', async () => {
    const firstTransfer = deferred<NoteTransferResponse>();
    const transfer = vi.fn<NoteImageTransport['transfer']>((_noteId, targetFileId) =>
      targetFileId === '00000000-0000-4000-8000-000000000001'
        ? firstTransfer.promise
        : Promise.resolve({
            disposition: 'VERIFIED',
            upload: upload('VERIFIED', targetFileId),
          })
    );
    const harness = createOrderedImageHarness(['a.png', 'b.png', 'c.png'], { transfer });
    const finalize = harness.transport.finalize as ReturnType<typeof vi.fn>;

    try {
      await vi.waitFor(() => expect(transfer).toHaveBeenCalledTimes(3));
      await vi.waitFor(() =>
        expect(harness.entries[2]).toMatchObject({ phase: 'finalizing', progress: 100 })
      );

      harness.coordinator.cancel(harness.entryIds[1]!);
      await Promise.resolve();

      expect(finalize).not.toHaveBeenCalled();
      expect(harness.saveLane.prepareImageMutation).not.toHaveBeenCalled();

      firstTransfer.resolve({
        disposition: 'VERIFIED',
        upload: upload('VERIFIED', harness.fileIds[0]!),
      });
      await harness.coordinator.waitForIdle();

      expect(finalize.mock.calls.map((call) => call[1])).toEqual([
        harness.fileIds[0],
        harness.fileIds[2],
      ]);
    } finally {
      harness.coordinator.dispose();
    }
  });

  it('keeps image C blocked when intermediate image B terminally fails before retryable image A', async () => {
    let firstTransferAttempt = true;
    const prepare = vi.fn<NoteImageTransport['prepare']>(async (_noteId, _key, descriptor) => {
      if (descriptor.originalFilename === 'b.png') {
        throw Object.assign(new Error('Rejected image reservation'), { response: { status: 400 } });
      }
      return upload(
        'PREPARED',
        descriptor.originalFilename === 'a.png'
          ? '00000000-0000-4000-8000-000000000001'
          : '00000000-0000-4000-8000-000000000003'
      );
    });
    const transfer = vi.fn<NoteImageTransport['transfer']>(async (_noteId, targetFileId) => {
      if (targetFileId === '00000000-0000-4000-8000-000000000001' && firstTransferAttempt) {
        firstTransferAttempt = false;
        return { disposition: 'RETRYABLE_FAILURE', upload: upload('PREPARED', targetFileId) };
      }
      return { disposition: 'VERIFIED', upload: upload('VERIFIED', targetFileId) };
    });
    const harness = createOrderedImageHarness(['a.png', 'b.png', 'c.png'], { prepare, transfer });
    const finalize = harness.transport.finalize as ReturnType<typeof vi.fn>;

    try {
      await vi.waitFor(() =>
        expect(harness.entries.map((entry) => entry.phase)).toEqual([
          'failed',
          'failed',
          'finalizing',
        ])
      );
      expect(harness.entries[0]).toMatchObject({ retryable: true });
      expect(harness.entries[1]).toMatchObject({ retryable: false });
      expect(harness.entries[2]).toMatchObject({ progress: 100 });
      expect(finalize).not.toHaveBeenCalled();
      expect(harness.saveLane.prepareImageMutation).not.toHaveBeenCalled();

      harness.coordinator.retry(harness.entryIds[0]!);
      await harness.coordinator.waitForIdle();

      expect(finalize.mock.calls.map((call) => call[1])).toEqual([
        harness.fileIds[0],
        harness.fileIds[2],
      ]);
    } finally {
      harness.coordinator.dispose();
    }
  });

  it('keeps image D behind A when multiple intermediate finalization slots are cancelled', async () => {
    const firstTransfer = deferred<NoteTransferResponse>();
    const transfer = vi.fn<NoteImageTransport['transfer']>((_noteId, targetFileId) =>
      targetFileId === '00000000-0000-4000-8000-000000000001'
        ? firstTransfer.promise
        : Promise.resolve({
            disposition: 'VERIFIED',
            upload: upload('VERIFIED', targetFileId),
          })
    );
    const harness = createOrderedImageHarness(['a.png', 'b.png', 'c.png', 'd.png'], { transfer });
    const finalize = harness.transport.finalize as ReturnType<typeof vi.fn>;

    try {
      await vi.waitFor(() => expect(transfer).toHaveBeenCalledTimes(4));
      await vi.waitFor(() =>
        expect(harness.entries[3]).toMatchObject({ phase: 'finalizing', progress: 100 })
      );

      harness.coordinator.cancel(harness.entryIds[1]!);
      harness.coordinator.cancel(harness.entryIds[2]!);
      await Promise.resolve();

      expect(finalize).not.toHaveBeenCalled();
      expect(harness.saveLane.prepareImageMutation).not.toHaveBeenCalled();

      firstTransfer.resolve({
        disposition: 'VERIFIED',
        upload: upload('VERIFIED', harness.fileIds[0]!),
      });
      await harness.coordinator.waitForIdle();

      expect(finalize.mock.calls.map((call) => call[1])).toEqual([
        harness.fileIds[0],
        harness.fileIds[3],
      ]);
    } finally {
      harness.coordinator.dispose();
    }
  });

  it('unblocks later images only after explicitly abandoning the eligible failed predecessor', async () => {
    const transfer = vi.fn<NoteImageTransport['transfer']>(async (_noteId, targetFileId) =>
      targetFileId === '00000000-0000-4000-8000-000000000001'
        ? { disposition: 'RETRYABLE_FAILURE', upload: upload('PREPARED', targetFileId) }
        : { disposition: 'VERIFIED', upload: upload('VERIFIED', targetFileId) }
    );
    const harness = createOrderedImageHarness(['a.png', 'b.png', 'c.png'], { transfer });
    const finalize = harness.transport.finalize as ReturnType<typeof vi.fn>;

    try {
      await vi.waitFor(() =>
        expect(harness.entries[0]).toMatchObject({ phase: 'failed', retryable: true })
      );
      await vi.waitFor(() =>
        expect(harness.entries[2]).toMatchObject({ phase: 'finalizing', progress: 100 })
      );
      harness.coordinator.cancel(harness.entryIds[1]!);
      await Promise.resolve();
      expect(finalize).not.toHaveBeenCalled();

      harness.coordinator.abandonFailed();
      await harness.coordinator.waitForIdle();

      expect(finalize.mock.calls.map((call) => call[1])).toEqual([harness.fileIds[2]]);
      expect(harness.coordinator.snapshot().map((entry) => entry.phase)).toEqual(['attached']);
    } finally {
      harness.coordinator.dispose();
    }
  });

  it('keeps later images blocked behind an uncertain predecessor until exact receipt replay', async () => {
    const names = ['a.png', 'b.png', 'c.png'];
    const ids = names.map(
      (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`
    );
    const finalizedIds: string[] = [];
    let firstFinalize = true;
    const finalize = vi.fn<NoteImageTransport['finalize']>(
      async (_noteId, targetFileId, _key, _version, content) => {
        finalizedIds.push(targetFileId);
        if (targetFileId === ids[0] && firstFinalize) {
          firstFinalize = false;
          throw Object.assign(new Error('Response lost'), { response: { status: 503 } });
        }
        return { committedVersion: 4, note: note(content) };
      }
    );
    const harness = createOrderedImageHarness(names, { finalize });

    try {
      await vi.waitFor(() =>
        expect(harness.entries[0]).toMatchObject({ phase: 'outcome-unknown', retryable: true })
      );
      await vi.waitFor(() =>
        expect(harness.entries[2]).toMatchObject({ phase: 'finalizing', progress: 100 })
      );
      const frozenRequest = finalize.mock.calls[0];

      harness.coordinator.cancel(harness.entryIds[1]!);
      await Promise.resolve();

      expect(finalize).toHaveBeenCalledOnce();
      expect(harness.saveLane.prepareImageMutation).toHaveBeenCalledOnce();

      harness.coordinator.retry(harness.entryIds[0]!);
      await harness.coordinator.waitForIdle();

      expect(finalize.mock.calls[1]).toEqual(frozenRequest);
      expect(finalizedIds).toEqual([ids[0], ids[0], ids[2]]);
    } finally {
      harness.coordinator.dispose();
    }
  });

  it('keeps replacement slots ordered and ignores callbacks for their released predecessor slot', async () => {
    const firstTransfer = deferred<NoteTransferResponse>();
    const transfer = vi.fn<NoteImageTransport['transfer']>((_noteId, targetFileId) =>
      targetFileId === '00000000-0000-4000-8000-000000000001'
        ? firstTransfer.promise
        : Promise.resolve({
            disposition: 'VERIFIED',
            upload: upload('VERIFIED', targetFileId),
          })
    );
    const harness = createOrderedImageHarness(['a.png', 'b.png', 'c.png'], { transfer });
    const finalize = harness.transport.finalize as ReturnType<typeof vi.fn>;
    type InternalEntryForTest = { phase: string; retryable: boolean };
    type CoordinatorInternalsForTest = {
      readonly entries: Map<string, InternalEntryForTest>;
      releaseFinalizationSlot: (entry: InternalEntryForTest) => void;
    };
    const internals = harness.coordinator as unknown as CoordinatorInternalsForTest;

    try {
      await vi.waitFor(() => expect(transfer).toHaveBeenCalledTimes(3));
      await vi.waitFor(() =>
        expect(harness.entries[1]).toMatchObject({ phase: 'finalizing', progress: 100 })
      );
      const b = internals.entries.get(harness.entryIds[1]!);
      if (!b) throw new Error('Expected image B to remain registered.');

      b.phase = 'failed';
      b.retryable = true;
      internals.releaseFinalizationSlot(b);
      harness.coordinator.retry(harness.entryIds[1]!);
      await Promise.resolve();

      expect(finalize).not.toHaveBeenCalled();
      expect(harness.saveLane.prepareImageMutation).not.toHaveBeenCalled();

      firstTransfer.resolve({
        disposition: 'VERIFIED',
        upload: upload('VERIFIED', harness.fileIds[0]!),
      });
      await harness.coordinator.waitForIdle();

      expect(finalize.mock.calls.map((call) => call[1])).toEqual([
        harness.fileIds[0],
        harness.fileIds[2],
        harness.fileIds[1],
      ]);
    } finally {
      harness.coordinator.dispose();
    }
  });

  it('does not let callbacks from a reset generation release fresh image slots', async () => {
    const oldTransfer = deferred<NoteTransferResponse>();
    const freshFirstTransfer = deferred<NoteTransferResponse>();
    let firstFileTransferCount = 0;
    const transfer = vi.fn<NoteImageTransport['transfer']>((_noteId, targetFileId) => {
      if (targetFileId === '00000000-0000-4000-8000-000000000001') {
        firstFileTransferCount += 1;
        return firstFileTransferCount === 1 ? oldTransfer.promise : freshFirstTransfer.promise;
      }
      return Promise.resolve({ disposition: 'VERIFIED', upload: upload('VERIFIED', targetFileId) });
    });
    const harness = createOrderedImageHarness(['a.png', 'b.png'], { transfer });
    const finalize = harness.transport.finalize as ReturnType<typeof vi.fn>;

    try {
      await vi.waitFor(() => expect(transfer).toHaveBeenCalledTimes(2));
      await vi.waitFor(() =>
        expect(harness.entries[1]).toMatchObject({ phase: 'finalizing', progress: 100 })
      );

      harness.coordinator.reset();
      harness.coordinator.addFiles(
        ['a.png', 'b.png'].map((filename) => new File([filename], filename, { type: 'image/png' })),
        1,
        harness.adapter
      );
      await vi.waitFor(() => expect(transfer).toHaveBeenCalledTimes(4));
      await vi.waitFor(() =>
        expect(harness.entries[1]).toMatchObject({ phase: 'finalizing', progress: 100 })
      );

      oldTransfer.resolve({
        disposition: 'VERIFIED',
        upload: upload('VERIFIED', harness.fileIds[0]!),
      });
      await Promise.resolve();

      expect(finalize).not.toHaveBeenCalled();

      freshFirstTransfer.resolve({
        disposition: 'VERIFIED',
        upload: upload('VERIFIED', harness.fileIds[0]!),
      });
      await harness.coordinator.waitForIdle();

      expect(finalize.mock.calls.map((call) => call[1])).toEqual([
        harness.fileIds[0],
        harness.fileIds[1],
      ]);
    } finally {
      harness.coordinator.dispose();
    }
  });

  // @covers AC-79.2
  it('retries an earlier failed upload while later verified images await ordered commits', async () => {
    const ids = [
      '188aee42-c020-43b5-8d04-a7514dd1027c',
      '288aee42-c020-43b5-8d04-a7514dd1027c',
      '388aee42-c020-43b5-8d04-a7514dd1027c',
      '488aee42-c020-43b5-8d04-a7514dd1027c',
    ];
    const idsByName = new Map(
      ['a.png', 'b.png', 'c.png', 'd.png'].map((name, index) => [name, ids[index]!])
    );
    const attempts = new Map<string, number>();
    const initialTransfers = deferred<void>();
    let initialTransferCount = 0;
    let firstRetryStarted = false;
    const finalizeOrder: string[] = [];
    const prepare = vi.fn(async (_noteId, _key, descriptor) =>
      upload('PREPARED', idsByName.get(descriptor.originalFilename)!)
    );
    const transfer = vi.fn(async (_noteId, targetFileId, file) => {
      const attempt = (attempts.get(file.name) ?? 0) + 1;
      attempts.set(file.name, attempt);
      if (attempt === 1) {
        initialTransferCount += 1;
        if (initialTransferCount === 4) initialTransfers.resolve();
        if (file.name === 'a.png') {
          return {
            disposition: 'RETRYABLE_FAILURE' as const,
            upload: upload('PREPARED', targetFileId),
          };
        }
      } else if (file.name === 'a.png') {
        firstRetryStarted = true;
      }
      return { disposition: 'VERIFIED' as const, upload: upload('VERIFIED', targetFileId) };
    });
    const inspect = vi.fn(async (_noteId: number, targetFileId: string) => {
      if (targetFileId === ids[0]) firstRetryStarted = true;
      return upload('VERIFIED', targetFileId);
    });
    const finalize = vi.fn(async (_noteId, targetFileId, _key, _version, content) => {
      finalizeOrder.push(targetFileId);
      return { committedVersion: 4, note: note(content) };
    });
    const requestIds = [
      'upload-a',
      'upload-b',
      'upload-c',
      'upload-d',
      'mutation-a',
      'mutation-b',
      'mutation-c',
      'mutation-d',
    ];
    const harness = createHarness({
      prepare,
      transfer,
      inspect,
      finalize,
      createRequestId: vi.fn(() => requestIds.shift() ?? 'unexpected-key'),
      buildInsertionCandidate: vi.fn((_entryId, targetFileId) => ({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Draft text' }] },
          { type: 'image', attrs: { fileId: targetFileId } },
        ],
      })),
    });

    const entryIds = harness.coordinator.addFiles(
      ['a.png', 'b.png', 'c.png', 'd.png'].map(
        (name) => new File([name], name, { type: 'image/png' })
      ),
      1,
      harness.adapter
    );

    await initialTransfers.promise;
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(harness.entries.map((entry) => entry.phase)).toEqual([
      'failed',
      'finalizing',
      'finalizing',
      'finalizing',
    ]);

    try {
      harness.coordinator.retry(entryIds[0]!);
      for (let turn = 0; turn < 20 && !firstRetryStarted; turn += 1) await Promise.resolve();
      expect(firstRetryStarted).toBe(true);
      await harness.coordinator.waitForIdle();
      expect(finalizeOrder).toEqual(ids);
      expect(inspect).toHaveBeenCalledWith(42, ids[0], expect.any(AbortSignal));
    } finally {
      harness.coordinator.dispose();
    }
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

  it('replays the exact frozen finalize after recovery instead of inferring a receipt from GET', async () => {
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

    expect(harness.transport.getNote).not.toHaveBeenCalled();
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

  it('requires an exact receipt replay when the latest Note merely resembles a frozen finalize', async () => {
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
    const harness = createHarness({
      recovery,
      getNote: vi.fn().mockResolvedValue(note(inserted, 4)),
    });

    harness.coordinator.restore(harness.adapter, recovery);
    await harness.coordinator.waitForIdle();

    expect(harness.transport.getNote).not.toHaveBeenCalled();
    expect(harness.transport.finalize).toHaveBeenCalledWith(
      42,
      fileId,
      'operation-key',
      3,
      inserted,
      expect.any(AbortSignal)
    );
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

  it('snapshots the current ProseMirror mapped placeholder position for same-user recovery', async () => {
    const mechanics = createNoteImageMechanics();
    const mechanicsExtension = Extension.create({
      name: 'noteImageRecoveryTest',
      addProseMirrorPlugins() {
        return [mechanics.placeholders, mechanics.revision, mechanics.transactionGuard];
      },
    });
    const imageNode = Node.create({
      name: 'image',
      group: 'block',
      atom: true,
      addAttributes() {
        return { fileId: { default: null }, alt: { default: null } };
      },
    });
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [StarterKit, imageNode, mechanicsExtension],
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'abcdef' }] }],
      } satisfies JSONContent,
    });
    const adapter = createNoteImageEditorAdapter(editor, mechanics);
    const pendingPolicy = deferred<NoteUploadPolicy>();
    const harness = createHarness({ adapter, policy: vi.fn(() => pendingPolicy.promise) });
    try {
      const [entryId] = harness.coordinator.addFiles(
        [new File(['image'], 'photo.png', { type: 'image/png' })],
        4,
        adapter
      );
      editor.view.dispatch(editor.state.tr.insertText('XY', 2));

      expect(adapter.resolveAnchor(entryId!)).toBe(6);
      expect(harness.coordinator.recoverySnapshot()?.stages[0]?.anchor).toMatchObject({
        from: 6,
        to: 6,
      });
      editor.view.dispatch(editor.state.tr.delete(5, 7));
      expect(adapter.resolveAnchor(entryId!)).toBeNull();
      expect(harness.coordinator.recoverySnapshot()?.stages[0]).toMatchObject({
        placementMissing: true,
      });
    } finally {
      harness.coordinator.dispose();
      pendingPolicy.resolve({ maxFileSizeBytes: 1000, supportedFormats: ['PNG'] });
      editor.destroy();
    }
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

    expect(result).toEqual({ kind: 'stale' });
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

  it('replays the exact recovered image mutation without relying on a Note status request', async () => {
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
    const finalize = vi
      .fn()
      .mockImplementation(
        async (
          _noteId: number,
          _targetFileId: string,
          _key: string,
          _version: number,
          content: RichTextDocument | null
        ) => ({ committedVersion: 4, note: note(content) })
      );
    const harness = createHarness({ recovery, getNote, finalize });
    harness.coordinator.restore(harness.adapter, recovery);
    await harness.coordinator.waitForIdle();

    expect(getNote).not.toHaveBeenCalled();
    expect(finalize).toHaveBeenCalledWith(
      42,
      fileId,
      'operation-key',
      3,
      inserted,
      expect.any(AbortSignal)
    );
    expect(harness.entries[0]).toMatchObject({ phase: 'attached', fileId });
    expect(harness.adapter.getDocument()).toEqual(inserted);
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

  it('retains a non-conflict finalize error as uncertain and replays the exact operation', async () => {
    const finalize = vi
      .fn<NoteImageTransport['finalize']>()
      .mockRejectedValueOnce(Object.assign(new Error('forbidden'), { response: { status: 403 } }))
      .mockImplementation(async (_noteId, _targetFileId, _key, _version, content) => ({
        committedVersion: 4,
        note: note(content),
      }));
    const harness = createHarness({ finalize });

    harness.coordinator.addFiles([new File(['image'], 'photo.png')], 1, harness.adapter);
    await harness.coordinator.waitForIdle();

    const frozenRequest = finalize.mock.calls[0];
    expect(harness.entries[0]).toMatchObject({ phase: 'outcome-unknown', retryable: true });
    expect(harness.saveLane.cancelImageMutation).not.toHaveBeenCalled();
    expect(harness.saveLane.markImageMutationUnknown).toHaveBeenCalledOnce();

    const [entry] = harness.entries;
    if (!entry) throw new Error('Expected the image entry to remain available for retry.');
    harness.coordinator.retry(entry.id);
    await harness.coordinator.waitForIdle();

    expect(finalize).toHaveBeenCalledTimes(2);
    expect(finalize.mock.calls[1]).toEqual(frozenRequest);
    expect(harness.entries[0]).toMatchObject({ phase: 'attached', retryable: false });
    expect(harness.saveLane.cancelImageMutation).not.toHaveBeenCalled();
    harness.coordinator.dispose();
  });

  // @covers AC-79.2
  it('leaves the editor draft intact on a 409 until explicit conflict resolution', async () => {
    const finalize = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('conflict'), { response: { status: 409 } }));
    const harness = createHarness({
      finalize,
      snapshot: () =>
        ({
          draft: { title: 'Draft', content: original, tags: [] },
          persisted: { id: 42, version: 3 },
          phase: 'conflict',
          attachmentMutationBusy: false,
          attachmentOutcomeUnknown: false,
        }) as unknown as NoteSaveSnapshot,
    });

    harness.coordinator.addFiles([new File(['image'], 'photo.png')], 1, harness.adapter);
    await harness.coordinator.waitForIdle();

    expect(harness.transport.getNote).not.toHaveBeenCalled();
    expect(harness.saveLane.markImageMutationUnknown).not.toHaveBeenCalled();
    expect(harness.saveLane.conflictImageMutation).toHaveBeenCalledOnce();
    expect(harness.saveLane.conflictImageMutation).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'image-finalize' })
    );
    expect(harness.adapter.applyAuthoritativeDocument).not.toHaveBeenCalled();
    expect(harness.entries[0]).toMatchObject({ phase: 'failed', retryable: false });
    harness.coordinator.dispose();
  });

  it('does not apply or acknowledge a finalize response for a different Note document', async () => {
    const onNoteChanged = vi.fn();
    const finalize = vi.fn(async () => ({
      committedVersion: 4,
      note: { ...note(original, 4), id: 43 },
    }));
    const harness = createHarness({ finalize });
    const coordinator = new NoteImageCoordinator({
      saveLane: harness.saveLane,
      uploadQueue: new NoteFileUploadQueue(3),
      transport: harness.transport,
      onChange: (next) => harness.entries.splice(0, harness.entries.length, ...next),
      onNoteChanged,
      canDispatch: () => true,
      hashFile: vi.fn().mockResolvedValue('a'.repeat(64)),
      createRequestId: vi.fn().mockReturnValueOnce('upload-key').mockReturnValue('operation-key'),
    });

    coordinator.addFiles([new File(['image'], 'photo.png')], 1, harness.adapter);
    await coordinator.waitForIdle();

    expect(harness.saveLane.completeImageMutation).not.toHaveBeenCalled();
    expect(harness.adapter.applyCommittedInsertion).not.toHaveBeenCalled();
    expect(onNoteChanged).not.toHaveBeenCalled();
    expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'outcome-unknown', retryable: true });
    coordinator.dispose();
    harness.coordinator.dispose();
  });

  it('retains a non-conflict removal error as uncertain and replays the exact operation', async () => {
    const candidate: NoteImageRemovalCandidate = {
      id: 'remove-unknown',
      revision: 1,
      originalDocument: inserted,
      proposedDocument: original,
      selection: { anchor: 1, head: 1 },
      affectedImages: [{ fileId, removedOccurrences: 1 }],
    };
    const remove = vi
      .fn<NoteImageTransport['remove']>()
      .mockRejectedValueOnce(Object.assign(new Error('forbidden'), { response: { status: 403 } }))
      .mockImplementation(async (_noteId, _key, _version, content) => ({
        committedVersion: 4,
        note: note(content),
      }));
    const harness = createHarness({ getDocument: () => inserted, remove });

    const outcome = await harness.coordinator.confirmRemoval(candidate, harness.adapter);
    const idle = harness.coordinator.waitForIdle();
    const settledWithoutMutationResolution = await Promise.race([
      idle.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);

    expect(outcome).toMatchObject({ kind: 'outcome-unknown' });
    expect(settledWithoutMutationResolution).toBe(true);
    expect(harness.transport.getNote).not.toHaveBeenCalled();
    expect(harness.coordinator.hasPendingRemoval()).toBe(true);
    expect(harness.saveLane.markImageMutationUnknown).toHaveBeenCalledOnce();

    const frozenRequest = remove.mock.calls[0];
    await harness.coordinator.retryAll();

    expect(remove).toHaveBeenCalledTimes(2);
    expect(remove.mock.calls[1]).toEqual(frozenRequest);
    expect(harness.coordinator.hasPendingRemoval()).toBe(false);
    expect(harness.saveLane.cancelImageMutation).not.toHaveBeenCalled();
    harness.coordinator.dispose();
  });

  it('returns the validated receipt and authoritative Note for a committed removal', async () => {
    const candidate: NoteImageRemovalCandidate = {
      id: 'remove-committed',
      revision: 1,
      originalDocument: inserted,
      proposedDocument: original,
      selection: { anchor: 1, head: 1 },
      affectedImages: [{ fileId, removedOccurrences: 1 }],
    };
    const harness = createHarness({ getDocument: () => inserted });

    const outcome = await harness.coordinator.confirmRemoval(candidate, harness.adapter);

    expect(outcome).toMatchObject({
      kind: 'committed',
      committedVersion: 4,
      note: { id: 42, version: 4, content: original },
    });
    expect(harness.transport.remove).toHaveBeenCalledWith(
      42,
      'upload-key',
      3,
      original,
      expect.any(AbortSignal)
    );
    expect(harness.coordinator.hasPendingRemoval()).toBe(false);
    harness.coordinator.dispose();
  });

  it('does not apply a frozen image body when the exact receipt reports a newer Note version', async () => {
    const newer = {
      ...note(inserted, 5),
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'newer remote note' }] },
          { type: 'image', attrs: { fileId } },
        ],
      },
    } as NoteDetail;
    const harness = createHarness({
      finalize: vi.fn(async () => ({ committedVersion: 4, note: newer })),
    });

    harness.coordinator.addFiles([new File(['image'], 'photo.png')], 1, harness.adapter);
    await harness.coordinator.waitForIdle();

    expect(harness.saveLane.completeImageMutation).toHaveBeenCalledWith(
      newer,
      4,
      3,
      inserted,
      expect.objectContaining({ kind: 'image-finalize' })
    );
    expect(harness.adapter.applyCommittedInsertion).not.toHaveBeenCalled();
    expect(harness.adapter.applyAuthoritativeDocument).toHaveBeenCalledWith(
      newer.content,
      expect.any(Array)
    );
    expect(harness.entries[0]).toMatchObject({ phase: 'failed', retryable: false });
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
    const harness = createHarness({
      getDocument: () => inserted,
      recovery,
      remove: vi.fn().mockResolvedValue({ committedVersion: 4, note: note(original) }),
    });

    harness.coordinator.restore(harness.adapter, recovery);
    await harness.coordinator.waitForIdle();

    expect(harness.transport.getNote).not.toHaveBeenCalled();
    expect(harness.transport.remove).toHaveBeenCalledWith(
      42,
      'remove-operation',
      3,
      original,
      expect.any(AbortSignal)
    );
    expect(harness.adapter.applyAuthoritativeDocument).toHaveBeenCalledWith(
      original,
      expect.arrayContaining([inserted, original])
    );
    expect(harness.adapter.getDocument()).toEqual(original);
    expect(harness.coordinator.hasPendingRemoval()).toBe(false);
    expect(harness.transport.remove).toHaveBeenCalledOnce();
    harness.coordinator.dispose();
  });

  it('resumes a same-user verified stage once without reuploading its bytes', async () => {
    const recovery: NoteImageRecoveryState = {
      generation: 0,
      noteId: 42,
      stages: [
        {
          id: 'verified-recovery',
          filename: 'photo.png',
          sizeBytes: 5,
          fileId,
          uploadKey: 'staged-upload-key',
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
    const harness = createHarness({
      recovery,
      createRequestId: vi.fn().mockReturnValue('fresh-recovered-operation'),
    });
    try {
      harness.coordinator.restore(harness.adapter, recovery);
      harness.coordinator.restore(harness.adapter, recovery);

      await vi.waitFor(() => expect(harness.transport.inspect).toHaveBeenCalledOnce());
      await harness.coordinator.waitForIdle();

      expect(harness.transport.prepare).not.toHaveBeenCalled();
      expect(harness.transport.transfer).not.toHaveBeenCalled();
      expect(harness.transport.finalize).toHaveBeenCalledOnce();
      expect(harness.transport.finalize).toHaveBeenCalledWith(
        42,
        fileId,
        'fresh-recovered-operation',
        3,
        inserted,
        expect.any(AbortSignal)
      );
      expect(harness.entries[0]).toMatchObject({ phase: 'attached', fileId });
    } finally {
      harness.coordinator.dispose();
    }
  });

  it('automatically inspects a recovered PREPARED reservation and resumes it only after matching reselection', async () => {
    const recovery: NoteImageRecoveryState = {
      generation: 0,
      noteId: 42,
      stages: [
        {
          id: 'prepared-recovery',
          filename: 'photo.png',
          sizeBytes: 5,
          fileId,
          uploadKey: 'staged-upload-key',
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
    const harness = createHarness({
      recovery,
      inspect: vi.fn(async () => upload('PREPARED')),
    });
    try {
      harness.coordinator.restore(harness.adapter, recovery);
      await harness.coordinator.waitForIdle();

      expect(harness.transport.inspect).toHaveBeenCalledOnce();
      expect(harness.entries[0]).toMatchObject({
        phase: 'needs-file',
        fileId,
        requiresFile: true,
        retryable: false,
      });
      expect(harness.transport.prepare).not.toHaveBeenCalled();
      expect(harness.transport.transfer).not.toHaveBeenCalled();

      await harness.coordinator.reselectFile(
        'prepared-recovery',
        new File(['image'], 'photo.png', { type: 'image/png' })
      );
      await harness.coordinator.waitForIdle();

      expect(harness.transport.inspect).toHaveBeenCalledTimes(2);
      expect(harness.transport.prepare).not.toHaveBeenCalled();
      expect(harness.transport.transfer).toHaveBeenCalledOnce();
      expect(harness.transport.finalize).toHaveBeenCalledOnce();
      expect(harness.entries[0]).toMatchObject({ phase: 'attached', fileId });
    } finally {
      harness.coordinator.dispose();
    }
  });

  it('replays a recovered frozen owner before inspecting ordinary verified stages', async () => {
    const laterFileId = '550e8400-e29b-41d4-a716-446655440099';
    const firstCandidate: RichTextDocument = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Draft text' }] },
        { type: 'image', attrs: { fileId } },
      ],
    };
    const secondCandidate: RichTextDocument = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Draft text' }] },
        { type: 'image', attrs: { fileId } },
        { type: 'image', attrs: { fileId: laterFileId } },
      ],
    };
    const recovery: NoteImageRecoveryState = {
      generation: 0,
      noteId: 42,
      stages: [
        {
          id: 'ordinary-verified',
          filename: 'later.png',
          sizeBytes: 5,
          fileId: laterFileId,
          uploadKey: 'later-upload-key',
          descriptor: {
            originalFilename: 'later.png',
            declaredContentType: 'image/png',
            expectedSize: 5,
            expectedSha256: 'b'.repeat(64),
          },
          anchor: { from: 1, to: 1, revision: 0 },
          editorDocument: original,
        },
        {
          id: 'frozen-verified',
          filename: 'first.png',
          sizeBytes: 5,
          fileId,
          uploadKey: 'first-upload-key',
          descriptor: null,
          anchor: { from: 1, to: 1, revision: 0 },
          editorDocument: original,
          mutation: {
            owner: {
              id: 'frozen-operation',
              kind: 'image-finalize',
              noteId: 42,
              fileId,
              generation: 0,
            },
            key: 'frozen-operation',
            expectedVersion: 3,
            content: firstCandidate,
            originalDocument: original,
            editorRevision: 0,
          },
        },
      ],
    };
    const saveLane = new NoteSaveCoordinator({
      initialDraft: { title: 'Draft', content: original, tags: [] },
      initialNote: note(original, 3),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const finalize = vi
      .fn<NoteImageTransport['finalize']>()
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockImplementationOnce(async () => ({
        committedVersion: 4,
        note: { ...note(firstCandidate, 4), imageCount: 1 },
      }))
      .mockImplementationOnce(async () => ({
        committedVersion: 5,
        note: { ...note(secondCandidate, 5), imageCount: 2 },
      }));
    const harness = createHarness({
      saveLane,
      recovery,
      inspect: vi.fn(async (_noteId, targetFileId) => upload('VERIFIED', targetFileId)),
      buildInsertionCandidate: vi.fn((_id, targetFileId) =>
        targetFileId === laterFileId ? secondCandidate : firstCandidate
      ),
      finalize,
      createRequestId: vi.fn().mockReturnValue('later-operation'),
    });

    try {
      harness.coordinator.restore(harness.adapter, recovery);
      await vi.waitFor(() => expect(finalize).toHaveBeenCalledOnce());
      await harness.coordinator.waitForIdle();

      expect(finalize.mock.calls[0]?.slice(0, 5)).toEqual([
        42,
        fileId,
        'frozen-operation',
        3,
        firstCandidate,
      ]);
      expect(harness.transport.inspect).not.toHaveBeenCalled();
      expect(harness.entries.find((entry) => entry.id === 'frozen-verified')).toMatchObject({
        phase: 'outcome-unknown',
        retryable: true,
      });
      expect(harness.entries.find((entry) => entry.id === 'ordinary-verified')).toMatchObject({
        phase: 'queued',
        fileId: laterFileId,
      });
      expect(saveLane.snapshot()).toMatchObject({
        attachmentMutationBusy: true,
        attachmentOutcomeUnknown: true,
      });

      await harness.coordinator.retryAll();

      expect(finalize).toHaveBeenCalledTimes(3);
      expect(finalize.mock.calls[1]).toEqual(finalize.mock.calls[0]);
      expect(finalize.mock.calls[2]?.slice(0, 5)).toEqual([
        42,
        laterFileId,
        'later-operation',
        4,
        secondCandidate,
      ]);
      expect(harness.transport.inspect).toHaveBeenCalledOnce();
      expect(harness.transport.inspect).toHaveBeenCalledWith(
        42,
        laterFileId,
        expect.any(AbortSignal)
      );
      expect(harness.transport.prepare).not.toHaveBeenCalled();
      expect(harness.transport.transfer).not.toHaveBeenCalled();
      expect(saveLane.snapshot()).toMatchObject({
        phase: 'saved',
        persisted: { id: 42, version: 5 },
      });
      expect(harness.entries.map((entry) => entry.phase)).toEqual(['attached', 'attached']);
    } finally {
      harness.coordinator.dispose();
      saveLane.dispose();
    }
  });

  it('retains the exact frozen finalize after a replay fails before receipt lookup', async () => {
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
    const saveLane = new NoteSaveCoordinator({
      initialDraft: { title: 'Draft', content: original, tags: [] },
      initialNote: note(original, 3),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const finalize = vi
      .fn()
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockRejectedValueOnce({ response: { status: 400 } })
      .mockRejectedValueOnce({ response: { status: 409 } });
    const harness = createHarness({ recovery, saveLane, finalize });
    try {
      harness.coordinator.restore(harness.adapter, recovery);
      await harness.coordinator.waitForIdle();
      expect(saveLane.snapshot()).toMatchObject({
        imageMutationBusy: true,
        attachmentOutcomeUnknown: true,
      });

      harness.coordinator.retry('recovered-image');
      await harness.coordinator.waitForIdle();

      expect(finalize).toHaveBeenCalledTimes(2);
      expect(finalize.mock.calls[1]).toEqual(finalize.mock.calls[0]);
      expect(harness.entries[0]).toMatchObject({
        phase: 'outcome-unknown',
        fileId,
        retryable: true,
      });
      expect(harness.coordinator.recoverySnapshot()?.stages[0]?.mutation).toMatchObject({
        key: 'operation-key',
        expectedVersion: 3,
        content: inserted,
      });
      expect(saveLane.snapshot()).toMatchObject({
        imageMutationBusy: true,
        attachmentMutationBusy: true,
        attachmentOutcomeUnknown: true,
      });
      saveLane.edit({ title: 'Continued after rejection', content: original, tags: [] });
      expect(saveLane.snapshot().draft.title).toBe('Draft');

      harness.coordinator.retry('recovered-image');
      await harness.coordinator.waitForIdle();
      expect(finalize).toHaveBeenCalledTimes(3);
      expect(finalize.mock.calls[2]).toEqual(finalize.mock.calls[0]);
      expect(saveLane.snapshot()).toMatchObject({
        phase: 'conflict',
        attachmentMutationBusy: false,
        attachmentOutcomeUnknown: false,
      });
    } finally {
      harness.coordinator.dispose();
      saveLane.dispose();
    }
  });

  it('retains the exact frozen removal after a replay fails before receipt lookup', async () => {
    const candidate: NoteImageRemovalCandidate = {
      id: 'recovered-removal',
      revision: 0,
      originalDocument: inserted,
      proposedDocument: original,
      selection: { anchor: 1, head: 1 },
      affectedImages: [{ fileId, removedOccurrences: 1 }],
    };
    const owner = {
      id: 'remove-operation',
      kind: 'image-remove' as const,
      noteId: 42,
      generation: 0,
    };
    const recovery: NoteImageRecoveryState = {
      generation: 0,
      noteId: 42,
      stages: [],
      pendingRemoval: {
        candidate,
        owner,
        key: 'remove-operation',
        target: { id: 42, version: 3 },
      },
    };
    const saveLane = new NoteSaveCoordinator({
      initialDraft: { title: 'Draft', content: inserted, tags: [] },
      initialNote: { ...note(inserted, 3), imageCount: 1 },
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const remove = vi
      .fn()
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockRejectedValueOnce({ response: { status: 400 } })
      .mockRejectedValueOnce({ response: { status: 409 } });
    const harness = createHarness({ recovery, saveLane, remove, getDocument: () => inserted });
    try {
      harness.coordinator.restore(harness.adapter, recovery);
      await harness.coordinator.waitForIdle();
      expect(saveLane.snapshot()).toMatchObject({
        imageMutationBusy: true,
        attachmentOutcomeUnknown: true,
      });

      await harness.coordinator.retryAll();

      expect(remove).toHaveBeenCalledTimes(2);
      expect(remove.mock.calls[1]).toEqual(remove.mock.calls[0]);
      expect(harness.coordinator.hasPendingRemoval()).toBe(true);
      expect(harness.coordinator.recoverySnapshot()?.pendingRemoval).toMatchObject({
        key: 'remove-operation',
        target: { id: 42, version: 3 },
        candidate,
      });
      expect(saveLane.snapshot()).toMatchObject({
        imageMutationBusy: true,
        attachmentMutationBusy: true,
        attachmentOutcomeUnknown: true,
      });

      await harness.coordinator.retryAll();
      expect(remove).toHaveBeenCalledTimes(3);
      expect(remove.mock.calls[2]).toEqual(remove.mock.calls[0]);
      expect(harness.coordinator.hasPendingRemoval()).toBe(false);
      expect(saveLane.snapshot()).toMatchObject({
        phase: 'conflict',
        imageMutationBusy: false,
        attachmentMutationBusy: false,
        attachmentOutcomeUnknown: false,
      });
    } finally {
      harness.coordinator.dispose();
      saveLane.dispose();
    }
  });

  it('keeps verified staging available for a fresh commit after conflict resolution', async () => {
    let currentVersion = 3;
    let currentDocument = original;
    let phase: NoteSaveSnapshot['phase'] = 'saved';
    const latestParagraph = {
      type: 'paragraph',
      content: [{ type: 'text', text: 'Latest server text' }],
    };
    const latestOriginal: RichTextDocument = {
      type: 'doc',
      content: [latestParagraph],
    };
    const latestCandidate: RichTextDocument = {
      type: 'doc',
      content: [latestParagraph, { type: 'image', attrs: { fileId } }],
    };
    const snapshot = () =>
      ({
        draft: { title: 'Draft', content: currentDocument, tags: [] },
        persisted: { id: 42, version: currentVersion },
        phase,
        attachmentOutcomeUnknown: false,
        imageMutationBusy: false,
      }) as unknown as NoteSaveSnapshot;
    const buildInsertionCandidate = vi
      .fn<(_id: string, _targetFileId: string) => RichTextDocument | null>()
      .mockReturnValueOnce(inserted)
      .mockReturnValue(latestCandidate);
    const createRequestId = vi
      .fn()
      .mockReturnValueOnce('upload-key')
      .mockReturnValueOnce('first-operation')
      .mockReturnValue('fresh-operation');
    const finalize = vi
      .fn<NoteImageTransport['finalize']>()
      .mockRejectedValueOnce({ response: { status: 409 } })
      .mockImplementation(async (_noteId, _targetFileId, _key, _version, content) => ({
        committedVersion: 5,
        note: { ...note(content, 5), imageCount: 1 },
      }));
    const conflictImageMutation = vi.fn(() => {
      phase = 'conflict';
      return true;
    });
    const harness = createHarness({
      snapshot,
      buildInsertionCandidate,
      createRequestId,
      finalize,
      prepareImageMutation: vi.fn(async () => ({ id: 42, version: currentVersion })),
      conflictImageMutation,
    });
    try {
      harness.coordinator.addFiles([new File(['image'], 'photo.png')], 1, harness.adapter);
      await vi.waitFor(() => expect(finalize).toHaveBeenCalledOnce());
      await harness.coordinator.waitForIdle();

      expect(harness.entries[0]).toMatchObject({ phase: 'failed', fileId, retryable: false });
      expect(harness.transport.transfer).toHaveBeenCalledOnce();

      currentVersion = 4;
      currentDocument = latestOriginal;
      phase = 'saved';
      harness.changeDocument(latestOriginal);
      harness.coordinator.onSaveLaneChanged();
      expect(harness.coordinator.snapshot()[0]).toMatchObject({ retryable: true });
      harness.coordinator.retry(harness.entries[0]!.id);
      await harness.coordinator.waitForIdle();

      expect(finalize).toHaveBeenCalledTimes(2);
      expect(finalize.mock.calls[1]?.slice(0, 5)).toEqual([
        42,
        fileId,
        'fresh-operation',
        4,
        latestCandidate,
      ]);
      expect(harness.transport.prepare).toHaveBeenCalledOnce();
      expect(harness.transport.transfer).toHaveBeenCalledOnce();
      expect(harness.entries[0]).toMatchObject({ phase: 'attached', fileId });
    } finally {
      harness.coordinator.dispose();
    }
  });

  it('settles retry-and-leave when ordered followers are blocked behind an unknown first commit', async () => {
    const fileIds = [
      'e1e8a84b-4282-426f-90ac-185a12595001',
      'e1e8a84b-4282-426f-90ac-185a12595002',
      'e1e8a84b-4282-426f-90ac-185a12595003',
      'e1e8a84b-4282-426f-90ac-185a12595004',
    ];
    let nextFile = 0;
    const finalize = vi
      .fn<NoteImageTransport['finalize']>()
      .mockRejectedValue({ response: { status: 503 } });
    const harness = createHarness({
      prepare: vi.fn(async () => upload('VERIFIED', fileIds[nextFile++]!)),
      finalize,
    });
    try {
      harness.coordinator.addFiles(
        [
          new File(['one'], 'one.png'),
          new File(['two'], 'two.png'),
          new File(['three'], 'three.png'),
          new File(['four'], 'four.png'),
        ],
        1,
        harness.adapter
      );
      await vi.waitFor(() => expect(harness.transport.prepare).toHaveBeenCalledTimes(4));
      await vi.waitFor(() => expect(finalize).toHaveBeenCalledOnce());
      await vi.waitFor(() =>
        expect(harness.entries.filter((entry) => entry.phase === 'finalizing')).toHaveLength(3)
      );

      let settled = false;
      void harness.coordinator.retryAll().then(() => {
        settled = true;
      });
      await vi.waitFor(() => expect(settled).toBe(true), { timeout: 1_000 });

      expect(harness.entries).toHaveLength(4);
      expect(harness.entries[0]).toMatchObject({ phase: 'outcome-unknown', retryable: true });
      expect(harness.entries.filter((entry) => entry.phase === 'finalizing')).toHaveLength(3);

      finalize.mockImplementation(async (_noteId, _targetFileId, _key, _version, content) => ({
        committedVersion: 4,
        note: note(content, 4),
      }));
      await harness.coordinator.retryAll();

      expect(finalize.mock.calls.map((call) => call[1])).toEqual([
        fileIds[0],
        fileIds[0],
        fileIds[0],
        fileIds[1],
        fileIds[2],
        fileIds[3],
      ]);
      expect(harness.entries.map((entry) => entry.phase)).toEqual([
        'attached',
        'attached',
        'attached',
        'attached',
      ]);
    } finally {
      harness.coordinator.dispose();
    }
  });

  it('resumes a verified stage at its ProseMirror-mapped anchor after same-user recovery', async () => {
    const mechanics = createNoteImageMechanics();
    const mechanicsExtension = Extension.create({
      name: 'noteImageMappedRestoreTest',
      addProseMirrorPlugins() {
        return [mechanics.placeholders, mechanics.revision, mechanics.transactionGuard];
      },
    });
    const imageNode = Node.create({
      name: 'image',
      group: 'block',
      atom: true,
      addAttributes() {
        return { fileId: { default: null }, alt: { default: null } };
      },
      renderHTML() {
        return ['figure'];
      },
    });
    const firstEditor = new Editor({
      element: document.createElement('div'),
      extensions: [StarterKit, imageNode, mechanicsExtension],
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'abcdef' }] }],
      } satisfies JSONContent,
    });
    const firstAdapter = createNoteImageEditorAdapter(firstEditor, mechanics);
    const pendingPolicy = deferred<NoteUploadPolicy>();
    const firstHarness = createHarness({
      adapter: firstAdapter,
      policy: vi.fn(() => pendingPolicy.promise),
    });
    let recoveredEditor: Editor | null = null;
    let recoveredHarness: ReturnType<typeof createHarness> | null = null;
    try {
      const [entryId] = firstHarness.coordinator.addFiles(
        [new File(['image'], 'photo.png', { type: 'image/png' })],
        4,
        firstAdapter
      );
      firstEditor.view.dispatch(firstEditor.state.tr.insertText('XY', 2));
      const staged = firstHarness.coordinator.recoverySnapshot()?.stages[0];
      expect(staged?.anchor).toMatchObject({ from: 6, to: 6 });
      expect(entryId).toBe(staged?.id);

      const recovery: NoteImageRecoveryState = {
        generation: 0,
        noteId: 42,
        stages: [
          {
            ...staged!,
            fileId,
            uploadKey: 'verified-upload-key',
            descriptor: {
              originalFilename: 'photo.png',
              declaredContentType: 'image/png',
              expectedSize: 5,
              expectedSha256: 'a'.repeat(64),
            },
          },
        ],
      };
      const stageDocument = staged!.editorDocument as JSONContent;
      recoveredEditor = new Editor({
        element: document.createElement('div'),
        extensions: [StarterKit, imageNode, mechanicsExtension],
        content: stageDocument,
      });
      let mappedBeforeInsertion: number | null = null;
      const editorAdapter = createNoteImageEditorAdapter(recoveredEditor, mechanics);
      const recoveredAdapter: NoteImageEditorAdapter = {
        ...editorAdapter,
        buildInsertionCandidate: (id, recoveredFileId) => {
          mappedBeforeInsertion = editorAdapter.resolveAnchor(id);
          return editorAdapter.buildInsertionCandidate(id, recoveredFileId);
        },
      };
      recoveredHarness = createHarness({
        adapter: recoveredAdapter,
        getDocument: () => staged!.editorDocument,
        recovery,
        createRequestId: () => 'fresh-recovered-finalize-key',
      });

      recoveredHarness.coordinator.restore(recoveredAdapter, recovery);
      recoveredHarness.coordinator.restore(recoveredAdapter, recovery);
      expect(recoveredAdapter.resolveAnchor(staged!.id)).toBe(6);
      await vi.waitFor(() => expect(recoveredHarness!.transport.finalize).toHaveBeenCalledOnce());
      await recoveredHarness.coordinator.waitForIdle();

      expect(mappedBeforeInsertion).toBe(6);
      expect(recoveredHarness.transport.inspect).toHaveBeenCalledOnce();
      expect(recoveredHarness.transport.prepare).not.toHaveBeenCalled();
      expect(recoveredHarness.transport.transfer).not.toHaveBeenCalled();
      expect(recoveredHarness.transport.finalize).toHaveBeenCalledWith(
        42,
        fileId,
        'fresh-recovered-finalize-key',
        3,
        {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'aXYbc' }] },
            { type: 'image', attrs: { fileId } },
            { type: 'paragraph', content: [{ type: 'text', text: 'def' }] },
          ],
        },
        expect.any(AbortSignal)
      );
      expect(recoveredHarness.entries[0]).toMatchObject({ phase: 'attached', fileId, error: null });
      let committedImagePosition: number | null = null;
      recoveredEditor.state.doc.descendants((node, position) => {
        if (node.type.name === 'image' && node.attrs.fileId === fileId) {
          committedImagePosition = position;
        }
      });
      expect(committedImagePosition).toBe(7);
      expect(recoveredAdapter.getDocument()).toEqual({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'aXYbc' }] },
          { type: 'image', attrs: { fileId } },
          { type: 'paragraph', content: [{ type: 'text', text: 'def' }] },
        ],
      });
    } finally {
      firstHarness.coordinator.dispose();
      recoveredHarness?.coordinator.dispose();
      pendingPolicy.resolve({ maxFileSizeBytes: 1000, supportedFormats: ['PNG'] });
      firstEditor.destroy();
      recoveredEditor?.destroy();
    }
  });
});
