import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoteAttachmentCoordinator } from './NoteAttachmentCoordinator';
import type { NoteAttachmentSaveLane, NoteAttachmentTransport } from './NoteAttachmentCoordinator';
import type { NoteDetail, NoteUploadPolicy, UploadSnapshot } from '../types';
import type { NoteSaveSnapshot } from '../NoteSaveCoordinator';
import { NoteSaveCoordinator } from '../NoteSaveCoordinator';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function note(version = 2, title = 'Attachment note'): NoteDetail {
  return {
    id: 9,
    title,
    content: null,
    tags: [],
    attachmentCount: version - 1,
    imageCount: 0,
    version,
    inbox: false,
    archivedAt: null,
    createdAt: '2026-11-29T00:00:00Z',
    updatedAt: '2026-11-29T00:00:00Z',
  };
}

function upload(
  lifecycle: UploadSnapshot['lifecycle'] = 'PREPARED',
  fileId = 'server-file-1',
  facts: Partial<UploadSnapshot> = {}
): UploadSnapshot {
  return {
    fileId,
    lifecycle,
    expiresAt: null,
    attachedAt: lifecycle === 'CLAIMED' ? '2026-11-29T00:00:00Z' : null,
    removedAt: null,
    ...facts,
  };
}

function responseFailure(status: number): Error & { response: { status: number } } {
  return Object.assign(new Error(`HTTP ${status}`), { response: { status } });
}

const policy: NoteUploadPolicy = { maxFileSizeBytes: 100_000, supportedFormats: ['PDF'] };

function saveLane(overrides: Partial<NoteAttachmentSaveLane> = {}): NoteAttachmentSaveLane {
  return {
    ensurePersistedForFile: vi.fn(async () => ({ id: 9, version: 1 })),
    prepareAttachmentMutation: vi.fn(async () => ({ id: 9, version: 1 })),
    isAttachmentMutationOwner: vi.fn(() => true),
    completeAttachmentMutation: vi.fn(() => true),
    reconcileAttachmentMutation: vi.fn(() => true),
    cancelAttachmentMutation: vi.fn(),
    markAttachmentMutationUnknown: vi.fn(),
    snapshot: vi.fn(
      () => ({ persisted: { id: 9, version: 1 }, phase: 'saved' }) as NoteSaveSnapshot
    ),
    ...overrides,
  };
}

function transport(overrides: Partial<NoteAttachmentTransport> = {}): NoteAttachmentTransport {
  return {
    policy: vi.fn(async () => policy),
    list: vi.fn(async () => ({ items: [] })),
    prepare: vi.fn(async () => upload()),
    transfer: vi.fn(async () => ({ disposition: 'VERIFIED' as const, upload: upload('VERIFIED') })),
    inspect: vi.fn(async () => upload('VERIFIED')),
    finalize: vi.fn(async () => note()),
    remove: vi.fn(async () => note()),
    getNote: vi.fn(async () => note()),
    ...overrides,
  };
}

function makeFile(name = 'report.pdf', bytes = [1, 2, 3]): File {
  return new File([new Uint8Array(bytes)], name, { type: 'application/pdf' });
}

function makeCoordinator(
  overrides: {
    lane?: Partial<NoteAttachmentSaveLane>;
    api?: Partial<NoteAttachmentTransport>;
    hashFile?: (file: File, signal?: AbortSignal) => Promise<string>;
    createRequestId?: () => string;
    maxActive?: number;
  } = {}
) {
  const changes: Array<ReturnType<NoteAttachmentCoordinator['snapshot']>> = [];
  const lane = saveLane(overrides.lane);
  const api = transport(overrides.api);
  let id = 0;
  const coordinator = new NoteAttachmentCoordinator({
    saveLane: lane,
    transport: api,
    onChange: (entries) => changes.push(entries),
    hashFile: overrides.hashFile ?? vi.fn(async () => 'a'.repeat(64)),
    createRequestId:
      overrides.createRequestId ??
      (() => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`),
    maxActive: overrides.maxActive,
  });
  return { coordinator, lane, api, changes };
}

afterEach(() => vi.restoreAllMocks());

describe('NoteAttachmentCoordinator', () => {
  it('keeps entries retryable when policy is unavailable without creating an empty Note', async () => {
    const lane = saveLane();
    const api = transport({
      policy: vi.fn(async () => {
        throw new Error('offline');
      }),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: lane,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
    });
    const ids = coordinator.addFiles([makeFile('report.pdf'), makeFile('script.exe')]);
    await coordinator.waitForIdle();

    expect(coordinator.snapshot()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: ids[0], phase: 'failed', retryable: true }),
        expect.objectContaining({ id: ids[1], phase: 'failed', retryable: true }),
      ])
    );
    expect(lane.ensurePersistedForFile).not.toHaveBeenCalled();
    expect(api.prepare).not.toHaveBeenCalled();
    coordinator.dispose();
  });

  it('persists a file-first Note before prepare and attaches a valid file once', async () => {
    const calls: string[] = [];
    const lane = saveLane({
      ensurePersistedForFile: vi.fn(async () => {
        calls.push('persist');
        return { id: 9, version: 1 };
      }),
    });
    const api = transport({
      prepare: vi.fn(async () => {
        calls.push('prepare');
        return upload();
      }),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: lane,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: vi.fn(() => '00000000-0000-4000-8000-000000000001'),
    });
    const [id] = coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(calls).toEqual(['persist', 'prepare']);
    expect(api.prepare).toHaveBeenCalledWith(
      9,
      '00000000-0000-4000-8000-000000000001',
      expect.objectContaining({ expectedSize: 3, expectedSha256: 'a'.repeat(64) }),
      expect.any(AbortSignal)
    );
    expect(lane.ensurePersistedForFile).toHaveBeenCalledTimes(1);
    expect(coordinator.snapshot()).toEqual([expect.objectContaining({ id, phase: 'attached' })]);
    coordinator.dispose();
  });

  // @covers AC-78.6
  it('keeps a per-file failure independent while another selected file succeeds', async () => {
    const api = transport({
      prepare: vi.fn(async (_noteId, _key, descriptor) => {
        if (descriptor.originalFilename === 'blocked.pdf') {
          throw Object.assign(new Error('forbidden'), { response: { status: 403 } });
        }
        return { ...upload(), fileId: 'server-file-success' };
      }),
      transfer: vi.fn(async () => ({
        disposition: 'VERIFIED' as const,
        upload: upload('VERIFIED'),
      })),
    });
    const { coordinator } = makeCoordinator({ api });
    const ids = coordinator.addFiles([makeFile('blocked.pdf'), makeFile('working.pdf')]);
    await coordinator.waitForIdle();

    expect(coordinator.snapshot()).toEqual([
      expect.objectContaining({ id: ids[0], phase: 'failed', retryable: false }),
      expect.objectContaining({ id: ids[1], phase: 'attached' }),
    ]);
    expect(api.transfer).toHaveBeenCalledTimes(1);
    coordinator.dispose();
  });

  it('treats expiration as terminal and a reselected file as a new logical upload', async () => {
    let key = 0;
    const api = transport({
      prepare: vi
        .fn()
        .mockResolvedValueOnce({ ...upload('EXPIRED'), fileId: 'expired-server-file' })
        .mockResolvedValueOnce({ ...upload('PREPARED'), fileId: 'new-server-file' }),
    });
    const { coordinator } = makeCoordinator({
      api,
      createRequestId: () => `00000000-0000-4000-8000-${String(++key).padStart(12, '0')}`,
    });
    const [expiredId] = coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();
    expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'expired', retryable: false });
    coordinator.retry(expiredId!);
    expect(api.prepare).toHaveBeenCalledTimes(1);

    const [newId] = coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();
    expect(coordinator.snapshot()).toEqual([
      expect.objectContaining({ id: expiredId, phase: 'expired' }),
      expect.objectContaining({ id: newId, phase: 'attached', fileId: 'new-server-file' }),
    ]);
    expect(vi.mocked(api.prepare).mock.calls[0]?.[1]).not.toBe(
      vi.mocked(api.prepare).mock.calls[1]?.[1]
    );
    coordinator.dispose();
  });

  it('limits active pipelines to three and serializes hashing', async () => {
    const pendingTransfers: Array<
      ReturnType<typeof deferred<Awaited<ReturnType<NoteAttachmentTransport['transfer']>>>>
    > = [];
    let activeTransfers = 0;
    let maximumTransfers = 0;
    let activeHashes = 0;
    let maximumHashes = 0;
    const api = transport({
      transfer: vi.fn(async () => {
        activeTransfers += 1;
        maximumTransfers = Math.max(maximumTransfers, activeTransfers);
        const pending = deferred<Awaited<ReturnType<NoteAttachmentTransport['transfer']>>>();
        pendingTransfers.push(pending);
        try {
          return await pending.promise;
        } finally {
          activeTransfers -= 1;
        }
      }),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveLane(),
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => {
        activeHashes += 1;
        maximumHashes = Math.max(maximumHashes, activeHashes);
        await Promise.resolve();
        activeHashes -= 1;
        return 'a'.repeat(64);
      }),
    });
    coordinator.addFiles(Array.from({ length: 5 }, (_, index) => makeFile(`file-${index}.pdf`)));
    await vi.waitFor(() => expect(api.transfer).toHaveBeenCalledTimes(3));
    expect(maximumTransfers).toBe(3);
    expect(maximumHashes).toBe(1);

    for (const pending of pendingTransfers.slice(0, 3)) {
      pending.resolve({ disposition: 'VERIFIED', upload: upload('VERIFIED') });
    }
    await vi.waitFor(() => expect(api.transfer).toHaveBeenCalledTimes(5));
    for (const pending of pendingTransfers.slice(3)) {
      pending.resolve({ disposition: 'VERIFIED', upload: upload('VERIFIED') });
    }
    await coordinator.waitForIdle();
    expect(maximumTransfers).toBe(3);
    expect(maximumHashes).toBe(1);
    coordinator.dispose();
  });

  it('keeps 100 percent in verifying until transfer confirmation and finalization', async () => {
    const transferPending = deferred<Awaited<ReturnType<NoteAttachmentTransport['transfer']>>>();
    const finalizePending = deferred<NoteDetail>();
    const api = transport({
      transfer: vi.fn(async (_noteId, _fileId, _file, progress) => {
        progress(3, 3);
        return transferPending.promise;
      }),
      finalize: vi.fn(async () => finalizePending.promise),
    });
    const { coordinator } = makeCoordinator({ api });
    const [id] = coordinator.addFiles([makeFile()]);
    await vi.waitFor(() => expect(coordinator.snapshot()[0]?.phase).toBe('verifying'));
    expect(coordinator.snapshot()[0]).toMatchObject({ id, progress: 100 });

    transferPending.resolve({ disposition: 'VERIFIED', upload: upload('VERIFIED') });
    await vi.waitFor(() => expect(coordinator.snapshot()[0]?.phase).toBe('finalizing'));
    expect(coordinator.snapshot()[0]?.phase).not.toBe('attached');
    finalizePending.resolve(note());
    await coordinator.waitForIdle();
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    coordinator.dispose();
  });

  it('retries a lost prepare response with the same idempotency key', async () => {
    const api = transport({
      prepare: vi
        .fn()
        .mockRejectedValueOnce(new Error('response lost'))
        .mockResolvedValueOnce(upload()),
    });
    const { coordinator } = makeCoordinator({
      api,
      createRequestId: () => '00000000-0000-4000-8000-000000000006',
    });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.prepare).mock.calls[0]?.[1]).toBe(
      vi.mocked(api.prepare).mock.calls[1]?.[1]
    );
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    coordinator.dispose();
  });

  it('inspects a lost transfer and finalizes verified content without another PUT', async () => {
    const api = transport({
      transfer: vi.fn(async () => {
        throw new Error('connection lost');
      }),
      inspect: vi.fn(async () => upload('VERIFIED')),
    });
    const { coordinator } = makeCoordinator({ api });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.transfer).toHaveBeenCalledTimes(1);
    expect(api.inspect).toHaveBeenCalledTimes(1);
    expect(api.finalize).toHaveBeenCalledTimes(1);
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    coordinator.dispose();
  });

  // @covers AC-78.6
  it('retries an upload whose transfer and first status check both have unknown outcomes', async () => {
    const api = transport({
      transfer: vi
        .fn()
        .mockRejectedValueOnce(new Error('connection lost'))
        .mockResolvedValueOnce({ disposition: 'VERIFIED' as const, upload: upload('VERIFIED') }),
      inspect: vi
        .fn()
        .mockRejectedValueOnce(new Error('status unavailable'))
        .mockResolvedValueOnce(upload('PREPARED')),
    });
    const { coordinator } = makeCoordinator({ api });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(coordinator.snapshot()[0]?.phase).toBe('outcome-unknown');
    await expect(coordinator.retryUnknownMutations()).resolves.toBe(true);
    expect(api.inspect).toHaveBeenCalledTimes(2);
    expect(api.transfer).toHaveBeenCalledTimes(2);
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    coordinator.dispose();
  });

  it('inspects prepared content before explicit retry and keeps the same reservation', async () => {
    const api = transport({
      transfer: vi
        .fn()
        .mockRejectedValueOnce(new Error('connection lost'))
        .mockResolvedValueOnce({ disposition: 'VERIFIED', upload: upload('VERIFIED') }),
      inspect: vi.fn(async () => upload('PREPARED')),
    });
    const { coordinator } = makeCoordinator({ api });
    const [id] = coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'failed', retryable: true });
    expect(api.prepare).toHaveBeenCalledTimes(1);
    coordinator.retry(id!);
    await coordinator.waitForIdle();

    expect(api.prepare).toHaveBeenCalledTimes(1);
    expect(api.transfer).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.transfer).mock.calls[0]?.[1]).toBe(
      vi.mocked(api.transfer).mock.calls[1]?.[1]
    );
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    coordinator.dispose();
  });

  it('replays the frozen prepare identity when inspection finds a pruned reservation', async () => {
    const transferFailure = Object.assign(new Error('response lost'), {
      response: { status: 503 },
    });
    const missingReservation = Object.assign(new Error('reservation not found'), {
      response: { status: 404 },
    });
    const api = transport({
      prepare: vi
        .fn()
        .mockResolvedValueOnce(upload('PREPARED', 'server-file-1'))
        .mockResolvedValueOnce(upload('EXPIRED', 'server-file-1')),
      transfer: vi.fn(async () => Promise.reject(transferFailure)),
      inspect: vi.fn(async () => Promise.reject(missingReservation)),
    });
    const { coordinator } = makeCoordinator({
      api,
      createRequestId: () => '00000000-0000-4000-8000-000000000078',
    });

    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.prepare).mock.calls[1]).toEqual(vi.mocked(api.prepare).mock.calls[0]);
    expect(api.transfer).toHaveBeenCalledOnce();
    expect(api.inspect).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()[0]).toMatchObject({
      fileId: 'server-file-1',
      phase: 'expired',
      retryable: false,
    });
    coordinator.dispose();
  });

  it('confirms an already claimed reservation with exact finalize replay', async () => {
    const api = transport({
      prepare: vi.fn(async () => upload('CLAIMED')),
      inspect: vi.fn(async () => upload('CLAIMED')),
    });
    const lane = saveLane();
    const { coordinator } = makeCoordinator({ api, lane });

    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.finalize).toHaveBeenCalledOnce();
    expect(api.finalize).toHaveBeenCalledWith(9, 'server-file-1', 1, expect.any(AbortSignal));
    expect(api.getNote).not.toHaveBeenCalled();
    expect(api.transfer).not.toHaveBeenCalled();
    expect(lane.reconcileAttachmentMutation).toHaveBeenCalledOnce();
    expect(lane.completeAttachmentMutation).not.toHaveBeenCalled();
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    coordinator.dispose();
  });

  it('does not mark a claimed mutation unknown after its entry is retired during preparation', async () => {
    const target = deferred<{ id: number; version: number } | null>();
    const lane = saveLane({
      prepareAttachmentMutation: vi.fn(() => target.promise),
    });
    const api = transport({ prepare: vi.fn(async () => upload('CLAIMED')) });
    const { coordinator } = makeCoordinator({ api, lane });

    coordinator.addFiles([makeFile()]);
    await vi.waitFor(() => expect(lane.prepareAttachmentMutation).toHaveBeenCalledOnce());
    coordinator.handleSessionChange();
    target.resolve({ id: 9, version: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(lane.markAttachmentMutationUnknown).not.toHaveBeenCalled();
    expect(api.finalize).not.toHaveBeenCalled();
    expect(api.getNote).not.toHaveBeenCalled();
    expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'outcome-unknown', retryable: true });
    coordinator.dispose();
  });

  it('does not automatically retry forbidden prepare requests', async () => {
    const forbidden = Object.assign(new Error('forbidden'), { response: { status: 403 } });
    const api = transport({ prepare: vi.fn(async () => Promise.reject(forbidden)) });
    const { coordinator } = makeCoordinator({ api });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.prepare).toHaveBeenCalledTimes(1);
    expect(api.transfer).not.toHaveBeenCalled();
    expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'failed', retryable: false });
    coordinator.dispose();
  });

  it('does not offer retry when the automatic prepare replay is forbidden', async () => {
    const api = transport({
      prepare: vi
        .fn()
        .mockRejectedValueOnce(new Error('response lost'))
        .mockRejectedValueOnce(responseFailure(403)),
    });
    const { coordinator } = makeCoordinator({ api });

    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'failed', retryable: false });
    coordinator.dispose();
  });

  it.each([
    [makeFile('valid-first.pdf', [1, 2, 3]), makeFile('oversized-second.pdf', [1, 2, 3, 4])],
    [makeFile('oversized-first.pdf', [1, 2, 3, 4]), makeFile('valid-second.pdf', [1, 2, 3])],
  ])(
    'validates every selected file before starting the upload pump',
    async (validOrInvalid, other) => {
      const files = [validOrInvalid, other];
      const validFile = files.find((file) => file.size === 3)!;
      const invalidFile = files.find((file) => file.size === 4)!;
      const hashFile = vi.fn(async () => 'a'.repeat(64));
      const api = transport({
        policy: vi.fn(async () => ({ maxFileSizeBytes: 3, supportedFormats: ['PDF' as const] })),
      });
      const { coordinator } = makeCoordinator({ api, hashFile });

      coordinator.addFiles(files);
      await coordinator.waitForIdle();

      expect(hashFile).toHaveBeenCalledTimes(1);
      expect(hashFile).toHaveBeenCalledWith(validFile, expect.any(AbortSignal));
      expect(api.prepare).toHaveBeenCalledTimes(1);
      expect(api.prepare).toHaveBeenCalledWith(
        9,
        expect.any(String),
        expect.objectContaining({ originalFilename: validFile.name }),
        expect.any(AbortSignal)
      );
      expect(coordinator.snapshot()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filename: invalidFile.name,
            phase: 'failed',
            retryable: false,
          }),
        ])
      );
      coordinator.dispose();
    }
  );

  it('retries preflight when attachment policy was unavailable, then validates before dispatch', async () => {
    const api = transport({
      policy: vi
        .fn()
        .mockRejectedValueOnce(new Error('policy unavailable'))
        .mockResolvedValueOnce(policy),
    });
    const hashFile = vi.fn(async () => 'a'.repeat(64));
    const { coordinator } = makeCoordinator({ api, hashFile });
    const [id] = coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'failed', retryable: true });
    expect(hashFile).not.toHaveBeenCalled();
    expect(api.prepare).not.toHaveBeenCalled();

    coordinator.retry(id!);
    await coordinator.waitForIdle();

    expect(hashFile).toHaveBeenCalledOnce();
    expect(api.prepare).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    coordinator.dispose();
  });

  it('reconciles a lost finalize response by replaying the same versioned mutation', async () => {
    let attempts = 0;
    const api = transport({
      finalize: vi.fn(async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('response lost');
        return note(2);
      }),
    });
    const lane = saveLane();
    const { coordinator } = makeCoordinator({ api, lane });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.finalize).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.finalize).mock.calls[1]).toEqual(vi.mocked(api.finalize).mock.calls[0]);
    expect(api.inspect).not.toHaveBeenCalled();
    expect(api.list).not.toHaveBeenCalled();
    expect(api.getNote).not.toHaveBeenCalled();
    expect(api.remove).not.toHaveBeenCalled();
    expect(lane.reconcileAttachmentMutation).toHaveBeenCalledWith(
      expect.objectContaining({ id: 9 }),
      expect.objectContaining({ kind: 'finalize', noteId: 9, fileId: 'server-file-1' })
    );
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    coordinator.dispose();
  });

  it('uses scoped expired evidence before releasing a lost finalize mutation', async () => {
    const update = vi.fn(
      async (_noteId: number, request: { expectedVersion: number; title?: string | null }) =>
        note(request.expectedVersion + 1, request.title ?? 'Original')
    );
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });
    let requestId = 0;
    let finalizeCalls = 0;
    const api = transport({
      prepare: vi
        .fn()
        .mockResolvedValueOnce(upload('PREPARED', 'expired-file'))
        .mockResolvedValueOnce(upload('PREPARED', 'new-file')),
      transfer: vi.fn(async (_noteId, fileId) => ({
        disposition: 'VERIFIED' as const,
        upload: upload('VERIFIED', fileId),
      })),
      finalize: vi.fn(async (_noteId, fileId, expectedVersion) => {
        finalizeCalls += 1;
        if (finalizeCalls === 1) throw new Error('response lost');
        if (finalizeCalls === 2) throw responseFailure(409);
        return note(
          expectedVersion + 1,
          fileId === 'new-file' ? 'Edited after expiry' : 'Original'
        );
      }),
      inspect: vi.fn(async () => upload('EXPIRED', 'expired-file')),
      getNote: vi.fn(async () => note(1, 'Original')),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => `00000000-0000-4000-8000-${String(++requestId).padStart(12, '0')}`,
    });
    const [expiredId] = coordinator.addFiles([makeFile('expired.pdf')]);
    await coordinator.waitForIdle();

    expect(api.finalize).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.finalize).mock.calls[1]).toEqual(vi.mocked(api.finalize).mock.calls[0]);
    expect(api.inspect).toHaveBeenCalledOnce();
    expect(api.getNote).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()).toEqual([
      expect.objectContaining({
        id: expiredId,
        fileId: 'expired-file',
        phase: 'expired',
        retryable: false,
      }),
    ]);
    expect(saveCoordinator.snapshot()).toMatchObject({
      persisted: { id: 9, version: 1 },
      attachmentMutationBusy: false,
      attachmentOutcomeUnknown: false,
    });

    saveCoordinator.edit({ title: 'Edited after expiry', content: null });
    await saveCoordinator.flush();
    expect(update).toHaveBeenCalledWith(9, expect.objectContaining({ expectedVersion: 1 }));
    await expect(saveCoordinator.prepareLifecycleMutation()).resolves.toEqual({
      id: 9,
      version: 2,
    });
    saveCoordinator.cancelLifecycleMutation();

    coordinator.addFiles([makeFile('selected-again.pdf')]);
    await coordinator.waitForIdle();
    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.prepare).mock.calls[1]?.[1]).not.toBe(
      vi.mocked(api.prepare).mock.calls[0]?.[1]
    );
    await expect(vi.mocked(api.prepare).mock.results[1]?.value).resolves.toMatchObject({
      fileId: 'new-file',
    });
    expect(api.transfer).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.finalize).mock.calls[2]?.[1]).toBe('new-file');
    expect(vi.mocked(api.finalize).mock.calls[2]?.[2]).toBe(2);
    expect(coordinator.snapshot().at(-1)?.phase).toBe('attached');
    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it('replays the frozen prepare identity after a pruned reservation and requires the same terminal file', async () => {
    const stale = responseFailure(404);
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const key = '00000000-0000-4000-8000-000000000200';
    const api = transport({
      prepare: vi
        .fn()
        .mockResolvedValueOnce(upload('PREPARED', 'pruned-file'))
        .mockResolvedValueOnce(upload('CLEANUP_REQUESTED', 'pruned-file')),
      transfer: vi.fn(async () => ({
        disposition: 'VERIFIED' as const,
        upload: upload('VERIFIED'),
      })),
      finalize: vi
        .fn()
        .mockRejectedValueOnce(new Error('response lost'))
        .mockRejectedValueOnce(stale),
      inspect: vi.fn(async () => Promise.reject(responseFailure(404))),
      getNote: vi.fn(async () => note(1, 'Original')),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => key,
    });
    coordinator.addFiles([makeFile('pruned.pdf')]);
    await coordinator.waitForIdle();

    expect(api.finalize).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.finalize).mock.calls[1]).toEqual(vi.mocked(api.finalize).mock.calls[0]);
    expect(api.inspect).toHaveBeenCalledOnce();
    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.prepare).mock.calls[1]).toEqual(vi.mocked(api.prepare).mock.calls[0]);
    expect(api.getNote).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()[0]).toMatchObject({
      fileId: 'pruned-file',
      phase: 'expired',
      retryable: false,
    });
    expect(saveCoordinator.snapshot()).toMatchObject({
      persisted: { id: 9, version: 1 },
      attachmentMutationBusy: false,
      attachmentOutcomeUnknown: false,
    });
    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it('keeps a same-version verified finalize conflict held and actionable', async () => {
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const api = transport({
      finalize: vi
        .fn()
        .mockRejectedValueOnce(new Error('response lost'))
        .mockRejectedValueOnce(responseFailure(409)),
      inspect: vi.fn(async () => upload('VERIFIED')),
      getNote: vi.fn(async () => note(1, 'Original')),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => '00000000-0000-4000-8000-000000000201',
    });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.finalize).toHaveBeenCalledTimes(2);
    expect(api.inspect).toHaveBeenCalledOnce();
    expect(api.getNote).toHaveBeenCalledOnce();
    expect(saveCoordinator.snapshot()).toMatchObject({
      persisted: { id: 9, version: 1 },
      attachmentMutationBusy: true,
      attachmentOutcomeUnknown: true,
    });
    expect(coordinator.snapshot()[0]).toMatchObject({
      phase: 'outcome-unknown',
      retryable: true,
      fileId: 'server-file-1',
    });
    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it('does not adopt an authoritative Note read older than claimed attachment evidence', async () => {
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const api = transport({
      finalize: vi.fn(async () => {
        throw new Error('finalize response lost');
      }),
      inspect: vi.fn(async () => upload('CLAIMED')),
      getNote: vi.fn(async () => note(1, 'Original')),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
    });

    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.inspect).toHaveBeenCalledOnce();
    expect(api.getNote).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()[0]).toMatchObject({
      phase: 'outcome-unknown',
      retryable: true,
      fileId: 'server-file-1',
    });
    expect(saveCoordinator.snapshot()).toMatchObject({
      persisted: { id: 9, version: 1 },
      attachmentMutationBusy: true,
      attachmentOutcomeUnknown: true,
    });

    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it('keeps the mutation unknown when removed facts pair with only the attached Note version', async () => {
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: {
        create: vi.fn(),
        update: vi.fn(async (_noteId, request) => note(request.expectedVersion + 1, 'Original')),
        get: vi.fn(),
      },
      onChange: vi.fn(),
    });
    const api = transport({
      finalize: vi
        .fn()
        .mockRejectedValueOnce(new Error('response lost'))
        .mockRejectedValueOnce(responseFailure(409)),
      inspect: vi.fn(async () =>
        upload('CLEANUP_REQUESTED', 'server-file-1', {
          attachedAt: '2026-11-29T00:00:00Z',
          removedAt: '2026-11-29T00:01:00Z',
        })
      ),
      getNote: vi.fn(async () => note(2, 'Original')),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => '00000000-0000-4000-8000-000000000203',
    });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.inspect).toHaveBeenCalledOnce();
    expect(api.getNote).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()[0]).toMatchObject({
      phase: 'outcome-unknown',
      retryable: true,
      fileId: 'server-file-1',
    });
    expect(saveCoordinator.snapshot()).toMatchObject({
      persisted: { id: 9, version: 1 },
      attachmentMutationBusy: true,
      attachmentOutcomeUnknown: true,
    });

    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it('treats a confirmed removed association as terminal without reporting an attachment', async () => {
    const update = vi.fn(
      async (_noteId: number, request: { expectedVersion: number; title?: string | null }) =>
        note(request.expectedVersion + 1, request.title ?? 'Original')
    );
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });
    const api = transport({
      finalize: vi
        .fn()
        .mockRejectedValueOnce(new Error('response lost'))
        .mockRejectedValueOnce(responseFailure(409)),
      inspect: vi.fn(async () =>
        upload('CLEANUP_REQUESTED', 'server-file-1', {
          attachedAt: '2026-11-29T00:00:00Z',
          removedAt: '2026-11-29T00:01:00Z',
        })
      ),
      getNote: vi.fn(async () => note(3, 'Original')),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => '00000000-0000-4000-8000-000000000202',
    });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.inspect).toHaveBeenCalledOnce();
    expect(api.getNote).toHaveBeenCalledOnce();
    expect(api.prepare).toHaveBeenCalledOnce();
    expect(api.transfer).toHaveBeenCalledOnce();
    expect(api.finalize).toHaveBeenCalledTimes(2);
    expect(coordinator.snapshot()[0]).toMatchObject({
      phase: 'failed',
      retryable: false,
      fileId: 'server-file-1',
      error: expect.stringContaining('already removed'),
    });
    expect(saveCoordinator.snapshot()).toMatchObject({
      persisted: { id: 9, version: 3 },
      attachmentMutationBusy: false,
      attachmentOutcomeUnknown: false,
    });

    saveCoordinator.edit({ title: 'Changed after removal', content: null });
    await saveCoordinator.flush();
    expect(update).toHaveBeenCalledWith(9, expect.objectContaining({ expectedVersion: 3 }));
    await expect(saveCoordinator.prepareLifecycleMutation()).resolves.toEqual({
      id: 9,
      version: 4,
    });
    saveCoordinator.cancelLifecycleMutation();
    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it('keeps the matching mutation held when upload status remains inconclusive', async () => {
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const api = transport({
      finalize: vi
        .fn()
        .mockRejectedValueOnce(new Error('response lost'))
        .mockRejectedValueOnce(responseFailure(503)),
      inspect: vi.fn(async () => Promise.reject(responseFailure(503))),
      getNote: vi.fn(async () => note(2, 'Remote edit')),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => '00000000-0000-4000-8000-000000000203',
    });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.finalize).toHaveBeenCalledTimes(2);
    expect(api.inspect).toHaveBeenCalledOnce();
    expect(api.getNote).not.toHaveBeenCalled();
    expect(saveCoordinator.snapshot()).toMatchObject({
      attachmentMutationBusy: true,
      attachmentOutcomeUnknown: true,
    });
    expect(coordinator.snapshot()[0]).toMatchObject({
      phase: 'outcome-unknown',
      retryable: true,
      fileId: 'server-file-1',
    });
    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it('does not inspect or release a sent mutation after an authorization response', async () => {
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const api = transport({
      finalize: vi
        .fn()
        .mockRejectedValueOnce(new Error('response lost'))
        .mockRejectedValueOnce(responseFailure(403)),
      inspect: vi.fn(async () => upload('EXPIRED')),
      getNote: vi.fn(async () => note(1, 'Original')),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => '00000000-0000-4000-8000-000000000204',
    });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.finalize).toHaveBeenCalledTimes(2);
    expect(api.inspect).not.toHaveBeenCalled();
    expect(api.getNote).not.toHaveBeenCalled();
    expect(saveCoordinator.snapshot()).toMatchObject({
      attachmentMutationBusy: true,
      attachmentOutcomeUnknown: true,
    });
    expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'outcome-unknown', retryable: true });
    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it('does not release a held mutation when frozen-prepare replay returns another file id', async () => {
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const api = transport({
      prepare: vi
        .fn()
        .mockResolvedValueOnce(upload('PREPARED', 'original-file'))
        .mockResolvedValueOnce(upload('EXPIRED', 'different-file')),
      transfer: vi.fn(async (_noteId, fileId) => ({
        disposition: 'VERIFIED' as const,
        upload: upload('VERIFIED', fileId),
      })),
      finalize: vi
        .fn()
        .mockRejectedValueOnce(new Error('response lost'))
        .mockRejectedValueOnce(responseFailure(404)),
      inspect: vi.fn(async () => Promise.reject(responseFailure(404))),
      getNote: vi.fn(async () => note(1, 'Original')),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => '00000000-0000-4000-8000-000000000205',
    });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.inspect).toHaveBeenCalledOnce();
    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.prepare).mock.calls[1]).toEqual(vi.mocked(api.prepare).mock.calls[0]);
    expect(api.getNote).not.toHaveBeenCalled();
    expect(saveCoordinator.snapshot()).toMatchObject({
      attachmentMutationBusy: true,
      attachmentOutcomeUnknown: true,
    });
    expect(coordinator.snapshot()[0]).toMatchObject({
      fileId: 'original-file',
      phase: 'outcome-unknown',
      retryable: true,
    });
    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it('ignores scoped upload evidence read after a session change', async () => {
    const inspection = deferred<UploadSnapshot>();
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const api = transport({
      finalize: vi
        .fn()
        .mockRejectedValueOnce(new Error('response lost'))
        .mockRejectedValueOnce(responseFailure(409)),
      inspect: vi.fn(async () => inspection.promise),
      getNote: vi.fn(async () => note(1, 'Original')),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => '00000000-0000-4000-8000-000000000206',
    });
    coordinator.addFiles([makeFile()]);
    await vi.waitFor(() => expect(api.inspect).toHaveBeenCalledOnce());

    coordinator.handleSessionChange();
    inspection.resolve(upload('EXPIRED'));
    await coordinator.waitForIdle();

    expect(api.getNote).not.toHaveBeenCalled();
    expect(saveCoordinator.snapshot()).toMatchObject({
      attachmentMutationBusy: true,
      attachmentOutcomeUnknown: true,
    });
    expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'outcome-unknown', retryable: true });
    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it('preserves local edits when an accepted exact replay contains a remote text conflict', async () => {
    const replay = deferred<NoteDetail>();
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
      onChange: vi.fn(),
    });
    const api = transport({
      finalize: vi
        .fn()
        .mockRejectedValueOnce(new Error('response lost'))
        .mockImplementationOnce(async () => replay.promise),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => '00000000-0000-4000-8000-000000000207',
    });
    coordinator.addFiles([makeFile()]);
    await vi.waitFor(() => expect(api.finalize).toHaveBeenCalledTimes(2));
    saveCoordinator.edit({ title: 'Local unsaved text', content: null });
    replay.resolve(note(2, 'Remote edit'));
    await coordinator.waitForIdle();

    expect(vi.mocked(api.finalize).mock.calls[1]).toEqual(vi.mocked(api.finalize).mock.calls[0]);
    expect(api.inspect).not.toHaveBeenCalled();
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    expect(saveCoordinator.snapshot()).toMatchObject({
      persisted: { id: 9, version: 2 },
      draft: { title: 'Local unsaved text' },
      phase: 'conflict',
      attachmentMutationBusy: false,
    });
    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it.each(['keep-local', 'load-server'] as const)(
    'keeps the verified reservation retryable after a %s Note conflict resolution',
    async (resolution) => {
      const draft = { title: 'Original', content: null };
      const saveCoordinator = new NoteSaveCoordinator({
        initialDraft: draft,
        initialNote: note(1, 'Original'),
        transport: {
          create: vi.fn(),
          update: vi.fn(async (_noteId, request) =>
            note(request.expectedVersion + 1, request.title ?? 'Original')
          ),
          get: vi.fn(async () => note(2, 'Remote edit')),
        },
        onChange: vi.fn(),
      });
      const stale = () => Object.assign(new Error('stale'), { response: { status: 409 } });
      const api = transport({
        finalize: vi
          .fn()
          .mockRejectedValueOnce(stale())
          .mockRejectedValueOnce(stale())
          .mockImplementationOnce(async (_noteId, _fileId, expectedVersion) =>
            note(expectedVersion + 1, resolution === 'keep-local' ? 'Original' : 'Remote edit')
          ),
        inspect: vi.fn(async () => upload('VERIFIED')),
        getNote: vi.fn(async () => note(2, 'Remote edit')),
      });
      const coordinator = new NoteAttachmentCoordinator({
        saveLane: saveCoordinator,
        transport: api,
        onChange: vi.fn(),
        hashFile: vi.fn(async () => 'a'.repeat(64)),
        createRequestId: () => '00000000-0000-4000-8000-000000000099',
      });
      const [id] = coordinator.addFiles([makeFile()]);
      await coordinator.waitForIdle();

      expect(api.finalize).toHaveBeenCalledTimes(2);
      expect(vi.mocked(api.finalize).mock.calls[1]).toEqual(vi.mocked(api.finalize).mock.calls[0]);
      expect(api.inspect).toHaveBeenCalledOnce();
      expect(api.getNote).toHaveBeenCalledTimes(1);
      expect(api.transfer).toHaveBeenCalledOnce();
      expect(saveCoordinator.snapshot().phase).toBe('conflict');
      expect(coordinator.snapshot()[0]).toMatchObject({
        phase: 'failed',
        retryable: true,
        fileId: 'server-file-1',
      });

      await saveCoordinator.resolveConflict(resolution);
      coordinator.retry(id!);
      await coordinator.waitForIdle();

      expect(api.finalize).toHaveBeenCalledTimes(3);
      expect(vi.mocked(api.finalize).mock.calls[2]?.[2]).toBe(resolution === 'keep-local' ? 3 : 2);
      expect(api.transfer).toHaveBeenCalledOnce();
      expect(api.prepare).toHaveBeenCalledOnce();
      expect(coordinator.snapshot()[0]?.phase).toBe('attached');
      coordinator.dispose();
      saveCoordinator.dispose();
    }
  );

  it('does not let another reservation release an inconclusive finalize hold', async () => {
    let heldOwner: Parameters<NoteAttachmentSaveLane['prepareAttachmentMutation']>[0] | null = null;
    let outcomeUnknown = false;
    let version = 1;
    const lane = saveLane({
      prepareAttachmentMutation: vi.fn(async (owner) => {
        if (heldOwner) return null;
        heldOwner = owner;
        return { id: 9, version };
      }),
      isAttachmentMutationOwner: vi.fn((owner) => heldOwner === owner),
      completeAttachmentMutation: vi.fn((current, owner) => {
        if (heldOwner !== owner) return false;
        heldOwner = null;
        outcomeUnknown = false;
        version = current.version;
        return true;
      }),
      reconcileAttachmentMutation: vi.fn((current, owner) => {
        if (heldOwner !== owner) return false;
        heldOwner = null;
        outcomeUnknown = false;
        version = current.version;
        return true;
      }),
      cancelAttachmentMutation: vi.fn((owner) => {
        if (heldOwner === owner && !outcomeUnknown) heldOwner = null;
      }),
      markAttachmentMutationUnknown: vi.fn((owner) => {
        if (heldOwner === owner) outcomeUnknown = true;
      }),
      snapshot: vi.fn(
        () =>
          ({
            persisted: { id: 9, version },
            phase: 'saved',
            attachmentOutcomeUnknown: outcomeUnknown,
            attachmentMutationBusy: heldOwner !== null,
          }) as NoteSaveSnapshot
      ),
    });
    let finalizeCalls = 0;
    const api = transport({
      prepare: vi.fn(async (_noteId, _key, descriptor) =>
        upload('PREPARED', descriptor.originalFilename === 'first.pdf' ? 'file-a' : 'file-b')
      ),
      finalize: vi.fn(async (_noteId, _fileId, _expectedVersion) => {
        finalizeCalls += 1;
        if (finalizeCalls <= 2) throw new Error('response and replay unavailable');
        return note(finalizeCalls === 3 ? 2 : 3);
      }),
    });
    const { coordinator } = makeCoordinator({ api, lane });

    const [firstId, secondId] = coordinator.addFiles([
      makeFile('first.pdf'),
      makeFile('second.pdf'),
    ]);
    await coordinator.waitForIdle();

    expect(api.finalize).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.finalize).mock.calls.map((call) => call[1])).toEqual(['file-a', 'file-a']);
    expect(outcomeUnknown).toBe(true);
    expect(coordinator.snapshot()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ filename: 'first.pdf', phase: 'outcome-unknown' }),
        expect.objectContaining({ filename: 'second.pdf', phase: 'failed', retryable: true }),
      ])
    );

    await expect(coordinator.retryUnknownMutations()).resolves.toBe(true);
    expect(api.finalize).toHaveBeenCalledTimes(3);
    expect(vi.mocked(api.finalize).mock.calls[2]).toEqual(vi.mocked(api.finalize).mock.calls[0]);
    expect(outcomeUnknown).toBe(false);
    expect(coordinator.snapshot().find((entry) => entry.filename === 'first.pdf')?.phase).toBe(
      'attached'
    );
    expect(coordinator.snapshot().find((entry) => entry.filename === 'second.pdf')?.phase).toBe(
      'failed'
    );

    coordinator.retry(secondId!);
    await coordinator.waitForIdle();

    expect(api.inspect).toHaveBeenCalledTimes(2);
    expect(api.prepare).toHaveBeenCalledTimes(2);
    expect(api.transfer).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.finalize).mock.calls.map((call) => [call[1], call[2]])).toEqual([
      ['file-a', 1],
      ['file-a', 1],
      ['file-a', 1],
      ['file-b', 2],
    ]);
    expect(coordinator.snapshot()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: firstId, phase: 'attached', fileId: 'file-a' }),
        expect.objectContaining({ id: secondId, phase: 'attached', fileId: 'file-b' }),
      ])
    );
    expect(heldOwner).toBeNull();
    expect(outcomeUnknown).toBe(false);
    coordinator.dispose();
  });

  it('serializes finalization for multiple files', async () => {
    let activeFinalizes = 0;
    let maximumFinalizes = 0;
    const finalizeReleases: Array<() => void> = [];
    const api = transport({
      finalize: vi.fn(async () => {
        activeFinalizes += 1;
        maximumFinalizes = Math.max(maximumFinalizes, activeFinalizes);
        await new Promise<void>((resolve) => finalizeReleases.push(resolve));
        activeFinalizes -= 1;
        return note();
      }),
    });
    const { coordinator } = makeCoordinator({ api });
    coordinator.addFiles([makeFile('one.pdf'), makeFile('two.pdf')]);
    await vi.waitFor(() => expect(api.finalize).toHaveBeenCalledTimes(1));
    expect(maximumFinalizes).toBe(1);
    finalizeReleases.shift()?.();
    await vi.waitFor(() => expect(api.finalize).toHaveBeenCalledTimes(2));
    finalizeReleases.shift()?.();
    await coordinator.waitForIdle();
    expect(maximumFinalizes).toBe(1);
    coordinator.dispose();
  });

  it.each(['lifecycle', 'navigation'] as const)(
    'retries the same verified reservation after a %s hold denies lane acquisition',
    async (blocker) => {
      const transferPending = deferred<Awaited<ReturnType<NoteAttachmentTransport['transfer']>>>();
      const saveCoordinator = new NoteSaveCoordinator({
        initialDraft: { title: 'Original', content: null },
        initialNote: note(1, 'Original'),
        transport: { create: vi.fn(), update: vi.fn(), get: vi.fn() },
        onChange: vi.fn(),
      });
      const api = transport({
        transfer: vi.fn(async () => transferPending.promise),
        finalize: vi.fn(async (_noteId, _fileId, expectedVersion) =>
          note(expectedVersion + 1, 'Original')
        ),
      });
      const coordinator = new NoteAttachmentCoordinator({
        saveLane: saveCoordinator,
        transport: api,
        onChange: vi.fn(),
        hashFile: vi.fn(async () => 'a'.repeat(64)),
        createRequestId: () => '00000000-0000-4000-8000-000000000199',
      });
      const [id] = coordinator.addFiles([makeFile()]);
      await vi.waitFor(() => expect(api.transfer).toHaveBeenCalledOnce());

      if (blocker === 'lifecycle') {
        await expect(saveCoordinator.prepareLifecycleMutation()).resolves.toEqual({
          id: 9,
          version: 1,
        });
      } else {
        saveCoordinator.holdQueuedWritesForNavigation();
      }
      transferPending.resolve({ disposition: 'VERIFIED', upload: upload('VERIFIED') });
      await coordinator.waitForIdle();

      expect(api.finalize).not.toHaveBeenCalled();
      expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'failed', retryable: true });

      if (blocker === 'lifecycle') saveCoordinator.cancelLifecycleMutation();
      else saveCoordinator.releaseQueuedWritesForNavigation();
      coordinator.retry(id!);
      await coordinator.waitForIdle();

      expect(api.inspect).toHaveBeenCalledOnce();
      expect(api.prepare).toHaveBeenCalledOnce();
      expect(api.transfer).toHaveBeenCalledOnce();
      expect(api.finalize).toHaveBeenCalledOnce();
      expect(vi.mocked(api.finalize).mock.calls[0]?.[2]).toBe(1);
      expect(coordinator.snapshot()[0]?.phase).toBe('attached');
      expect(saveCoordinator.snapshot()).toMatchObject({
        persisted: { id: 9, version: 2 },
        attachmentMutationBusy: false,
        attachmentOutcomeUnknown: false,
      });
      coordinator.dispose();
      saveCoordinator.dispose();
    }
  );

  it.each(['keep-local', 'load-server'] as const)(
    'retries after a Note conflict denied attachment acquisition and resolution is %s',
    async (resolution) => {
      const transferPending = deferred<Awaited<ReturnType<NoteAttachmentTransport['transfer']>>>();
      const stale = () => Object.assign(new Error('stale'), { response: { status: 409 } });
      const update = vi
        .fn()
        .mockRejectedValueOnce(stale())
        .mockImplementation(async (_noteId, request) =>
          note(request.expectedVersion + 1, request.title ?? 'Remote edit')
        );
      const saveCoordinator = new NoteSaveCoordinator({
        initialDraft: { title: 'Original', content: null },
        initialNote: note(1, 'Original'),
        transport: {
          create: vi.fn(),
          update,
          get: vi.fn(async () => note(2, 'Remote edit')),
        },
        onChange: vi.fn(),
      });
      const api = transport({
        transfer: vi.fn(async () => transferPending.promise),
        finalize: vi.fn(async (_noteId, _fileId, expectedVersion) =>
          note(expectedVersion + 1, resolution === 'keep-local' ? 'Local edit' : 'Remote edit')
        ),
      });
      const coordinator = new NoteAttachmentCoordinator({
        saveLane: saveCoordinator,
        transport: api,
        onChange: vi.fn(),
        hashFile: vi.fn(async () => 'a'.repeat(64)),
        createRequestId: () => '00000000-0000-4000-8000-000000000198',
      });
      const [id] = coordinator.addFiles([makeFile()]);
      await vi.waitFor(() => expect(api.transfer).toHaveBeenCalledOnce());

      saveCoordinator.edit({ title: 'Local edit', content: null });
      await saveCoordinator.flush();
      expect(saveCoordinator.snapshot().phase).toBe('conflict');
      transferPending.resolve({ disposition: 'VERIFIED', upload: upload('VERIFIED') });
      await coordinator.waitForIdle();

      expect(api.finalize).not.toHaveBeenCalled();
      expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'failed', retryable: true });
      await saveCoordinator.resolveConflict(resolution);
      const safeVersion = saveCoordinator.snapshot().persisted?.version;
      coordinator.retry(id!);
      await coordinator.waitForIdle();

      expect(api.inspect).toHaveBeenCalledOnce();
      expect(api.prepare).toHaveBeenCalledOnce();
      expect(api.transfer).toHaveBeenCalledOnce();
      expect(api.finalize).toHaveBeenCalledOnce();
      expect(vi.mocked(api.finalize).mock.calls[0]?.[2]).toBe(safeVersion);
      expect(coordinator.snapshot()[0]?.phase).toBe('attached');
      expect(saveCoordinator.snapshot().phase).toBe('saved');
      coordinator.dispose();
      saveCoordinator.dispose();
    }
  );

  it('waits for an in-flight autosave before acquiring the attachment lane', async () => {
    const transferPending = deferred<Awaited<ReturnType<NoteAttachmentTransport['transfer']>>>();
    const updatePending = deferred<NoteDetail>();
    const update = vi.fn(async () => updatePending.promise);
    const saveCoordinator = new NoteSaveCoordinator({
      initialDraft: { title: 'Original', content: null },
      initialNote: note(1, 'Original'),
      transport: { create: vi.fn(), update, get: vi.fn() },
      onChange: vi.fn(),
    });
    const api = transport({
      transfer: vi.fn(async () => transferPending.promise),
      finalize: vi.fn(async (_noteId, _fileId, expectedVersion) =>
        note(expectedVersion + 1, 'Edited while uploading')
      ),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: saveCoordinator,
      transport: api,
      onChange: vi.fn(),
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => '00000000-0000-4000-8000-000000000197',
    });
    coordinator.addFiles([makeFile()]);
    await vi.waitFor(() => expect(api.transfer).toHaveBeenCalledOnce());

    saveCoordinator.edit({ title: 'Edited while uploading', content: null });
    const saving = saveCoordinator.flush();
    await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
    transferPending.resolve({ disposition: 'VERIFIED', upload: upload('VERIFIED') });
    await vi.waitFor(() => expect(saveCoordinator.snapshot().attachmentMutationBusy).toBe(true));
    expect(api.finalize).not.toHaveBeenCalled();

    updatePending.resolve(note(2, 'Edited while uploading'));
    await saving;
    await coordinator.waitForIdle();

    expect(vi.mocked(api.finalize).mock.calls[0]?.[2]).toBe(2);
    expect(api.finalize).toHaveBeenCalledOnce();
    expect(api.prepare).toHaveBeenCalledOnce();
    expect(api.transfer).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    coordinator.dispose();
    saveCoordinator.dispose();
  });

  it('does not mark a finalize response attached after its lane owner changes in flight', async () => {
    type Owner = Parameters<NoteAttachmentSaveLane['prepareAttachmentMutation']>[0];
    let heldOwner: Owner | null = null;
    const lane = saveLane({
      prepareAttachmentMutation: vi.fn(async (owner) => {
        heldOwner = owner;
        return { id: 9, version: 1 };
      }),
      isAttachmentMutationOwner: vi.fn((owner) => heldOwner === owner),
      completeAttachmentMutation: vi.fn(() => false),
      snapshot: vi.fn(
        () =>
          ({
            persisted: { id: 9, version: 1 },
            phase: 'conflict',
            attachmentMutationBusy: heldOwner !== null,
            attachmentOutcomeUnknown: heldOwner !== null,
          }) as NoteSaveSnapshot
      ),
    });
    const otherOwner: Owner = {
      id: 'finalize:other-entry',
      kind: 'finalize',
      noteId: 9,
      fileId: 'other-file',
      generation: 1,
    };
    const onNoteChanged = vi.fn();
    const api = transport({
      finalize: vi.fn(async () => {
        heldOwner = otherOwner;
        return note(2, 'Remote edit');
      }),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: lane,
      transport: api,
      onChange: vi.fn(),
      onNoteChanged,
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => '00000000-0000-4000-8000-000000000196',
    });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.finalize).toHaveBeenCalledOnce();
    expect(lane.completeAttachmentMutation).not.toHaveBeenCalled();
    expect(onNoteChanged).not.toHaveBeenCalled();
    expect(lane.snapshot()).toMatchObject({
      persisted: { id: 9, version: 1 },
      attachmentMutationBusy: true,
      attachmentOutcomeUnknown: true,
    });
    expect(coordinator.snapshot()[0]).toMatchObject({
      phase: 'outcome-unknown',
      retryable: true,
      fileId: 'server-file-1',
    });
    coordinator.dispose();
  });

  it('does not accept an exact finalize replay after its lane owner changes in flight', async () => {
    type Owner = Parameters<NoteAttachmentSaveLane['prepareAttachmentMutation']>[0];
    let heldOwner: Owner | null = null;
    let outcomeUnknown = false;
    const otherOwner: Owner = {
      id: 'finalize:other-entry',
      kind: 'finalize',
      noteId: 9,
      fileId: 'other-file',
      generation: 1,
    };
    const lane = saveLane({
      prepareAttachmentMutation: vi.fn(async (owner) => {
        heldOwner = owner;
        return { id: 9, version: 1 };
      }),
      isAttachmentMutationOwner: vi.fn((owner) => heldOwner === owner),
      completeAttachmentMutation: vi.fn((_, owner) => {
        if (heldOwner !== owner) return false;
        heldOwner = null;
        outcomeUnknown = false;
        return true;
      }),
      reconcileAttachmentMutation: vi.fn((_, owner) => {
        if (heldOwner !== owner) return false;
        heldOwner = null;
        outcomeUnknown = false;
        return true;
      }),
      markAttachmentMutationUnknown: vi.fn((owner) => {
        if (heldOwner === owner) outcomeUnknown = true;
      }),
      snapshot: vi.fn(
        () =>
          ({
            persisted: { id: 9, version: 1 },
            phase: 'saved',
            attachmentMutationBusy: heldOwner !== null,
            attachmentOutcomeUnknown: outcomeUnknown,
          }) as NoteSaveSnapshot
      ),
    });
    const onNoteChanged = vi.fn();
    let finalizeCalls = 0;
    const api = transport({
      finalize: vi.fn(async () => {
        finalizeCalls += 1;
        if (finalizeCalls === 1) throw new Error('response lost');
        heldOwner = otherOwner;
        outcomeUnknown = true;
        return note(2);
      }),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: lane,
      transport: api,
      onChange: vi.fn(),
      onNoteChanged,
      hashFile: vi.fn(async () => 'a'.repeat(64)),
      createRequestId: () => '00000000-0000-4000-8000-000000000195',
    });
    coordinator.addFiles([makeFile()]);
    await coordinator.waitForIdle();

    expect(api.finalize).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.finalize).mock.calls[1]).toEqual(vi.mocked(api.finalize).mock.calls[0]);
    expect(lane.reconcileAttachmentMutation).not.toHaveBeenCalled();
    expect(onNoteChanged).not.toHaveBeenCalled();
    expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'outcome-unknown', retryable: true });
    coordinator.dispose();
  });

  it('keeps a pending removal when its response belongs to a different lane owner', async () => {
    type Owner = Parameters<NoteAttachmentSaveLane['prepareAttachmentMutation']>[0];
    let heldOwner: Owner | null = null;
    const otherOwner: Owner = {
      id: 'remove:other-entry',
      kind: 'remove',
      noteId: 9,
      fileId: 'other-file',
      generation: 1,
    };
    const lane = saveLane({
      prepareAttachmentMutation: vi.fn(async (owner) => {
        heldOwner = owner;
        return { id: 9, version: 1 };
      }),
      isAttachmentMutationOwner: vi.fn((owner) => heldOwner === owner),
      completeAttachmentMutation: vi.fn(() => false),
      markAttachmentMutationUnknown: vi.fn(),
      snapshot: vi.fn(
        () =>
          ({
            persisted: { id: 9, version: 1 },
            phase: 'saved',
            attachmentMutationBusy: heldOwner !== null,
            attachmentOutcomeUnknown: heldOwner === otherOwner,
          }) as NoteSaveSnapshot
      ),
    });
    const onNoteChanged = vi.fn();
    const api = transport({
      remove: vi.fn(async () => {
        heldOwner = otherOwner;
        return note(2);
      }),
    });
    const coordinator = new NoteAttachmentCoordinator({
      saveLane: lane,
      transport: api,
      onChange: vi.fn(),
      onNoteChanged,
    });

    await expect(coordinator.remove(9, 'file-a')).resolves.toBe(false);
    await expect(coordinator.retryUnknownMutations()).resolves.toBe(false);

    expect(api.remove).toHaveBeenCalledTimes(2);
    expect(lane.completeAttachmentMutation).not.toHaveBeenCalled();
    expect(lane.reconcileAttachmentMutation).not.toHaveBeenCalled();
    expect(onNoteChanged).not.toHaveBeenCalled();
    coordinator.dispose();
  });

  it('continues with the requested removal after resolving an unrelated pending removal', async () => {
    let attachmentOutcomeUnknown = false;
    const targets = [
      { id: 9, version: 1 },
      { id: 9, version: 2 },
    ];
    const lane = saveLane({
      prepareAttachmentMutation: vi.fn(async () => targets.shift() ?? { id: 9, version: 3 }),
      markAttachmentMutationUnknown: vi.fn(() => {
        attachmentOutcomeUnknown = true;
      }),
      reconcileAttachmentMutation: vi.fn(() => {
        attachmentOutcomeUnknown = false;
        return true;
      }),
      snapshot: vi.fn(
        () =>
          ({
            persisted: { id: 9, version: 1 },
            phase: 'saved',
            attachmentOutcomeUnknown,
          }) as NoteSaveSnapshot
      ),
    });
    let calls = 0;
    const api = transport({
      remove: vi.fn(async (_noteId, fileId) => {
        calls += 1;
        if (calls <= 2) throw new Error('response lost');
        return note(fileId === 'file-b' ? 3 : 2);
      }),
    });
    const { coordinator } = makeCoordinator({ api, lane });

    await expect(coordinator.remove(9, 'file-a')).resolves.toBe(false);
    expect(attachmentOutcomeUnknown).toBe(true);
    await expect(coordinator.remove(9, 'file-b')).resolves.toBe(true);

    expect(vi.mocked(api.remove).mock.calls.map((call) => call[1])).toEqual([
      'file-a',
      'file-a',
      'file-a',
      'file-b',
    ]);
    expect(
      vi
        .mocked(api.remove)
        .mock.calls.slice(0, 3)
        .map((call) => call[2])
    ).toEqual([1, 1, 1]);
    expect(vi.mocked(api.remove).mock.calls[3]?.[2]).toBe(2);
    expect(lane.reconcileAttachmentMutation).toHaveBeenCalledTimes(1);
    coordinator.dispose();
  });

  it('fences an in-flight finalize across session change and reconciles it without file bytes', async () => {
    const finalizePending = deferred<NoteDetail>();
    let attachmentOutcomeUnknown = false;
    const lane = saveLane({
      markAttachmentMutationUnknown: vi.fn(() => {
        attachmentOutcomeUnknown = true;
      }),
      reconcileAttachmentMutation: vi.fn(() => {
        attachmentOutcomeUnknown = false;
        return true;
      }),
      snapshot: vi.fn(
        () =>
          ({
            persisted: { id: 9, version: 1 },
            phase: 'saved',
            attachmentOutcomeUnknown,
          }) as NoteSaveSnapshot
      ),
    });
    let finalizeCalls = 0;
    const api = transport({
      finalize: vi.fn(async () => {
        finalizeCalls += 1;
        return finalizeCalls === 1 ? finalizePending.promise : note();
      }),
    });
    const { coordinator } = makeCoordinator({ api, lane });
    const [id] = coordinator.addFiles([makeFile()]);
    await vi.waitFor(() => expect(coordinator.snapshot()[0]?.phase).toBe('finalizing'));
    coordinator.handleSessionChange();
    expect(coordinator.snapshot()[0]).toMatchObject({ phase: 'outcome-unknown', retryable: true });
    expect(lane.markAttachmentMutationUnknown).toHaveBeenCalledOnce();
    finalizePending.resolve(note());
    await Promise.resolve();
    expect(coordinator.snapshot()[0]?.phase).toBe('outcome-unknown');

    coordinator.retry(id!);
    await coordinator.waitForIdle();
    expect(api.finalize).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.finalize).mock.calls[1]).toEqual(vi.mocked(api.finalize).mock.calls[0]);
    expect(api.inspect).not.toHaveBeenCalled();
    expect(api.list).not.toHaveBeenCalled();
    expect(api.getNote).not.toHaveBeenCalled();
    expect(lane.reconcileAttachmentMutation).toHaveBeenCalledOnce();
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    coordinator.dispose();
  });

  it('cancels pre-dispatch lane acquisition on session change and reuses the verified reservation', async () => {
    const acquisition = deferred<{ id: number; version: number } | null>();
    const lane = saveLane({
      prepareAttachmentMutation: vi.fn(async () => acquisition.promise),
    });
    const api = transport();
    const { coordinator } = makeCoordinator({ api, lane });
    const [id] = coordinator.addFiles([makeFile()]);

    await vi.waitFor(() => expect(lane.prepareAttachmentMutation).toHaveBeenCalledOnce());
    const originalOwner = vi.mocked(lane.prepareAttachmentMutation).mock.calls[0]![0];
    coordinator.handleSessionChange();

    expect(lane.cancelAttachmentMutation).toHaveBeenCalledWith(originalOwner);
    expect(lane.markAttachmentMutationUnknown).not.toHaveBeenCalled();
    acquisition.resolve({ id: 9, version: 1 });
    await coordinator.waitForIdle();
    expect(api.finalize).not.toHaveBeenCalled();
    expect(coordinator.snapshot()[0]).toMatchObject({
      id,
      phase: 'outcome-unknown',
      retryable: true,
      fileId: 'server-file-1',
    });

    coordinator.retry(id!);
    await coordinator.waitForIdle();

    const owners = vi.mocked(lane.prepareAttachmentMutation).mock.calls.map(([owner]) => owner);
    expect(owners).toHaveLength(2);
    expect(owners[1]).not.toBe(originalOwner);
    expect(api.inspect).toHaveBeenCalledOnce();
    expect(api.prepare).toHaveBeenCalledOnce();
    expect(api.transfer).toHaveBeenCalledOnce();
    expect(api.finalize).toHaveBeenCalledOnce();
    expect(vi.mocked(api.finalize).mock.calls[0]).toEqual([
      9,
      'server-file-1',
      1,
      expect.any(AbortSignal),
    ]);
    expect(coordinator.snapshot()[0]?.phase).toBe('attached');
    coordinator.dispose();
  });

  it('ignores in-flight results after reset and clears selected file entries', async () => {
    const transferPending = deferred<Awaited<ReturnType<NoteAttachmentTransport['transfer']>>>();
    const api = transport({ transfer: vi.fn(async () => transferPending.promise) });
    const { coordinator } = makeCoordinator({ api });
    coordinator.addFiles([makeFile()]);
    await vi.waitFor(() => expect(api.transfer).toHaveBeenCalledTimes(1));
    coordinator.reset();
    const transferResult = { disposition: 'VERIFIED' as const, upload: upload('VERIFIED') };
    transferPending.resolve(transferResult);
    await transferPending.promise;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await coordinator.waitForIdle();

    expect(coordinator.snapshot()).toEqual([]);
    expect(api.finalize).not.toHaveBeenCalled();
    coordinator.dispose();
  });
});
