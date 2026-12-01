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
    version,
    inbox: false,
    archivedAt: null,
    createdAt: '2026-11-29T00:00:00Z',
    updatedAt: '2026-11-29T00:00:00Z',
  };
}

function upload(
  lifecycle: UploadSnapshot['lifecycle'] = 'PREPARED',
  fileId = 'server-file-1'
): UploadSnapshot {
  return {
    fileId,
    lifecycle,
    expiresAt: null,
    attachedAt: lifecycle === 'CLAIMED' ? '2026-11-29T00:00:00Z' : null,
    removedAt: null,
  };
}

const policy: NoteUploadPolicy = { maxFileSizeBytes: 100_000, supportedFormats: ['PDF'] };

function saveLane(overrides: Partial<NoteAttachmentSaveLane> = {}): NoteAttachmentSaveLane {
  return {
    ensurePersistedForFile: vi.fn(async () => ({ id: 9, version: 1 })),
    prepareAttachmentMutation: vi.fn(async () => ({ id: 9, version: 1 })),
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
      finalize: vi.fn(async (_noteId, _fileId) => {
        finalizeCalls += 1;
        if (finalizeCalls <= 2) throw new Error('response and replay unavailable');
        return note(finalizeCalls + 1);
      }),
    });
    const { coordinator } = makeCoordinator({ api, lane });

    coordinator.addFiles([makeFile('first.pdf'), makeFile('second.pdf')]);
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

  it('ignores in-flight results after reset and clears selected file entries', async () => {
    const transferPending = deferred<Awaited<ReturnType<NoteAttachmentTransport['transfer']>>>();
    const api = transport({ transfer: vi.fn(async () => transferPending.promise) });
    const { coordinator } = makeCoordinator({ api });
    coordinator.addFiles([makeFile()]);
    await vi.waitFor(() => expect(api.transfer).toHaveBeenCalledTimes(1));
    coordinator.reset();
    transferPending.resolve({ disposition: 'VERIFIED', upload: upload('VERIFIED') });
    await coordinator.waitForIdle();

    expect(coordinator.snapshot()).toEqual([]);
    expect(api.finalize).not.toHaveBeenCalled();
    coordinator.dispose();
  });
});
